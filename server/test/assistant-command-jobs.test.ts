import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateJob } from '../src/assistant-schedule.ts';
import {
  AssistantScheduler,
  COMMAND_JOBS_DISABLED_ERROR,
  parseCommandJobsConfig,
  type SchedulerClock,
  type SchedulerControllerPort,
  type SchedulerPoolPort,
} from '../src/assistant-scheduler.ts';
import type { ChannelNotification, NotifyOutcome } from '../src/assistant-channels.ts';
import { RUNNING_MARKER, commandRunDir, type CommandRunHandle, type CommandRunOptions } from '../src/command-job-runner.ts';
import { spawn } from 'node:child_process';
import { readBootId, readProcessStartTime } from '../src/assistant-folder.ts';

/**
 * Scheduled COMMAND jobs (ADR 0028): validation of `type: "command"` entries,
 * and the scheduler running them with no session and no model (the pool and
 * controller fakes throw if touched), recording `fired` then `succeeded` /
 * `failed`, one run per job at a time, the `notify.on` mapping, the config
 * kill switch, and shutdown killing running commands. Real short shell
 * commands, injected clock, temp dirs; the real ~/.wherever is untouched.
 */

const REAL_WHEREVER_DIR = path.join(os.homedir(), '.wherever');
const snapshot = (d: string) => {
  try {
    return fs.readdirSync(d).sort().join(',');
  } catch {
    return 'ABSENT';
  }
};
const realBefore = snapshot(REAL_WHEREVER_DIR);
afterAll(() => expect(snapshot(REAL_WHEREVER_DIR)).toBe(realBefore));

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

class FakeClock implements SchedulerClock {
  constructor(public t: number) {}
  now() {
    return this.t;
  }
  setTimeout() {
    return () => {};
  }
}

const untouchable = new Proxy(
  {},
  {
    get(_t, prop) {
      if (prop === 'subscribeEvents') return () => () => {};
      if (prop === 'then') return undefined;
      return () => {
        throw new Error(`a command job must not touch the pool/controller (${String(prop)})`);
      };
    },
  },
);

const T0 = Date.parse('2026-06-01T10:00:00Z');

function setup(opts: { jobs: unknown[]; enabled?: boolean; runCommand?: (o: CommandRunOptions) => CommandRunHandle } ) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-cmdjobs-'));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'assistant');
  const stateDir = path.join(root, 'state');
  const work = path.join(root, 'work');
  for (const d of [folder, stateDir, work]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(folder, 'schedule.json'), JSON.stringify({ jobs: opts.jobs }));
  const notified: ChannelNotification[] = [];
  const clock = new FakeClock(T0);
  const scheduler = new AssistantScheduler({
    folder,
    stateDir,
    pool: untouchable as SchedulerPoolPort,
    controller: untouchable as SchedulerControllerPort,
    clock,
    systemTimezone: 'UTC',
    commandJobs: { enabled: opts.enabled },
    notify: async (n): Promise<NotifyOutcome> => {
      notified.push(n);
      return { ok: true, deliveries: [] };
    },
    commandEnv: () => ({ WHEREVER_NOTIFY_SOCKET: '/tmp/x.sock' }),
    ...(opts.runCommand ? { runCommand: opts.runCommand } : {}),
  });
  cleanups.push(() => scheduler.stop());
  return { root, folder, stateDir, work, scheduler, notified, clock };
}

function runLog(stateDir: string): any[] {
  try {
    return fs.readFileSync(path.join(stateDir, 'assistant-runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

const cmd = (id: string, command: string, extra: Record<string, unknown> = {}) => ({ id, name: id.toUpperCase(), type: 'command', command, at: 'now', enabled: true, ...extra });

describe('validateJob: command entries', () => {
  it('accepts a command job with no prompt and no mode', () => {
    const v = validateJob({ id: 'a', name: 'A', type: 'command', command: 'echo hi', cron: '*/30 * * * *', enabled: true, cwd: '/tmp', timeoutSeconds: 5, notify: { on: 'failure' } });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.job).toMatchObject({ type: 'command', command: 'echo hi', cwd: '/tmp', timeoutSeconds: 5, notify: { on: 'failure' } });
    if (v.ok) expect(v.job).not.toHaveProperty('mode');
  });

  it('refuses a missing command, a relative cwd, a bad timeout, a bad notify, an unknown type', () => {
    const errs = (raw: Record<string, unknown>) => {
      const v = validateJob({ id: 'a', name: 'A', at: 'now', enabled: true, ...raw });
      return v.ok ? [] : v.errors;
    };
    expect(errs({ type: 'command' })).toEqual([expect.stringMatching(/"command"/)]);
    expect(errs({ type: 'command', command: 'x', cwd: 'rel' })).toEqual([expect.stringMatching(/"cwd"/)]);
    expect(errs({ type: 'command', command: 'x', timeoutSeconds: 0 })).toEqual([expect.stringMatching(/timeoutSeconds/)]);
    // Above 2^31-1 ms a timer fires at once: refused, not silently instant.
    expect(errs({ type: 'command', command: 'x', timeoutSeconds: 3_000_000 })).toEqual([expect.stringMatching(/timeoutSeconds/)]);
    expect(errs({ type: 'command', command: 'x', timeoutSeconds: 2_147_483 })).toEqual([]);
    expect(errs({ type: 'command', command: 'x', notify: { on: 'sometimes' } })).toEqual([expect.stringMatching(/notify\.on/)]);
    expect(errs({ type: 'shell', mode: 'inline', prompt: 'p' })).toEqual([expect.stringMatching(/"type"/)]);
  });

  it('a prompt job is unchanged: mode and prompt still required', () => {
    const v = validateJob({ id: 'a', name: 'A', at: 'now', enabled: true });
    expect(v.ok ? [] : v.errors).toEqual([expect.stringMatching(/mode/), expect.stringMatching(/prompt/)]);
    const p = validateJob({ id: 'a', name: 'A', at: 'now', enabled: true, type: 'prompt', mode: 'inline', prompt: 'x' });
    expect(p.ok && p.job).toEqual({ id: 'a', name: 'A', at: 'now', enabled: true, mode: 'inline', prompt: 'x' });
  });
});

describe('parseCommandJobsConfig', () => {
  it('defaults, the kill switch, and bad values ignored with a warning', () => {
    const warnings: string[] = [];
    const w = (m: string) => warnings.push(m);
    expect(parseCommandJobsConfig(undefined, w)).toEqual({});
    expect(parseCommandJobsConfig({ enabled: false, defaultTimeoutSeconds: 30, maxOutputBytes: 5000 }, w)).toEqual({ enabled: false, defaultTimeoutSeconds: 30, maxOutputBytes: 5000 });
    expect(warnings).toEqual([]);
    expect(parseCommandJobsConfig({ enabled: 'no', defaultTimeoutSeconds: 9e9, maxOutputBytes: -1 }, w)).toEqual({});
    expect(warnings).toHaveLength(3);
    expect(parseCommandJobsConfig('yes', w)).toEqual({});
  });
});

describe('AssistantScheduler: command jobs', () => {
  it('runs the command with no session, in cwd, with the job env, and records fired then succeeded', async () => {
    const { scheduler, stateDir, work, notified } = setup({ jobs: [] });
    fs.writeFileSync(path.join(path.dirname(stateDir), 'assistant', 'schedule.json'), JSON.stringify({ jobs: [] }));
    await scheduler.start();
    const out = path.join(work, 'out.txt');
    await scheduler.addJob({ name: 'Tick', type: 'command', command: `pwd > ${out}; echo "$WHEREVER_JOB_ID $WHEREVER_NOTIFY_SOCKET" >> ${out}; echo done`, cwd: work, at: 'now', enabled: true, id: 'tick' });
    await scheduler.idle();
    const lines = fs.readFileSync(out, 'utf8').trim().split('\n');
    expect(lines[0]).toBe(fs.realpathSync(work));
    expect(lines[1]).toBe('tick /tmp/x.sock');
    const log = runLog(stateDir);
    expect(log.map((e) => [e.jobId, e.mode, e.outcome])).toEqual([
      ['tick', 'command', 'fired'],
      ['tick', 'command', 'succeeded'],
    ]);
    expect(log[1]).toMatchObject({ exitCode: 0, outputTail: 'done\n' });
    expect(fs.readFileSync(log[1].logFile, 'utf8')).toBe('done\n');
    expect(log[1].logFile.startsWith(path.join(stateDir, 'command-runs', 'tick'))).toBe(true);
    expect(notified).toEqual([]); // notify.on defaults to never
    expect(scheduler.list().jobs[0]).toMatchObject({ state: 'done', last: { outcome: 'succeeded', exitCode: 0 } });
  });

  it('defaults cwd to the origin folder, else the assistant folder', async () => {
    const { scheduler, folder, work, stateDir } = setup({
      jobs: [cmd('a', 'pwd', { originCwd: '/definitely/not/here' }), cmd('b', 'pwd')],
    });
    void work;
    await scheduler.start();
    await scheduler.idle();
    const tails = runLog(stateDir).filter((e) => e.outcome === 'succeeded').map((e) => [e.jobId, e.outputTail.trim()]);
    expect(tails.sort()).toEqual([
      ['a', fs.realpathSync(folder)],
      ['b', fs.realpathSync(folder)],
    ]);
  });

  it('a non-zero exit is failed, and notify.on "failure" notifies with the exit and the output tail', async () => {
    const { scheduler, stateDir, notified } = setup({
      jobs: [cmd('bad', 'echo boom; exit 4', { notify: { on: 'failure' }, originSessionId: 'sess-1', originCwd: '/x/quota-harvest' })],
    });
    await scheduler.start();
    await scheduler.idle();
    expect(runLog(stateDir).at(-1)).toMatchObject({ outcome: 'failed', exitCode: 4, error: 'exited with code 4' });
    expect(notified).toEqual([{ title: 'BAD', body: 'Failed: exited with code 4.\nboom', source: 'quota-harvest', navigate: 'sess-1' }]);
  });

  it('notify.on "failure" stays silent on success; "always" notifies with the custom title', async () => {
    const { scheduler, notified } = setup({
      jobs: [cmd('quiet', 'true', { notify: { on: 'failure' } }), cmd('loud', 'echo ok', { notify: { on: 'always', title: 'Loud ran' } })],
    });
    await scheduler.start();
    await scheduler.idle();
    expect(notified).toEqual([{ title: 'Loud ran', body: 'Succeeded.\nok', source: 'assistant', navigate: '' }]);
  });

  it('a timeout is a failure', async () => {
    const { scheduler, stateDir } = setup({ jobs: [cmd('slow', 'sleep 5', { timeoutSeconds: 0.2 })] });
    await scheduler.start();
    await scheduler.idle();
    expect(runLog(stateDir).at(-1)).toMatchObject({ outcome: 'failed', timedOut: true, error: 'timed out after 0.2 s' });
  });

  it('one run per job at a time: a due occurrence waits while the previous run is going', async () => {
    let release!: () => void;
    const runs: CommandRunOptions[] = [];
    const runCommand = (o: CommandRunOptions): CommandRunHandle => {
      runs.push(o);
      return {
        pid: 1,
        kill() {},
        done: new Promise((resolve) => {
          release = () => resolve({ exitCode: 0, signal: null, timedOut: false, interrupted: false, outputTail: '', logFile: null, durationMs: 1 });
        }),
      };
    };
    const { scheduler, clock } = setup({ jobs: [cmd('c', 'x', { at: undefined, cron: '* * * * *' })], runCommand });
    clock.t = Date.parse('2026-06-01T10:00:30Z');
    await scheduler.start();
    // Seen at 10:00:30, so the first occurrence is 10:01.
    clock.t = Date.parse('2026-06-01T10:01:05Z');
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    expect(scheduler.runningCommandJobs()).toEqual(['c']);
    clock.t = Date.parse('2026-06-01T10:02:05Z');
    await scheduler.tick();
    expect(runs).toHaveLength(1);
    release();
    // Completion re-ticks: the 10:02 occurrence (inside the grace window) runs now.
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    release();
    await scheduler.idle();
  });

  it('with command jobs disabled, an occurrence is recorded refused and nothing runs', async () => {
    const { scheduler, stateDir, work } = setup({ jobs: [] , enabled: false });
    await scheduler.start();
    const marker = path.join(work, 'ran');
    await scheduler.addJob({ id: 'off', name: 'Off', type: 'command', command: `touch ${marker}`, at: 'now', enabled: true });
    await scheduler.idle();
    expect(fs.existsSync(marker)).toBe(false);
    expect(runLog(stateDir)).toEqual([expect.objectContaining({ jobId: 'off', outcome: 'refused', error: COMMAND_JOBS_DISABLED_ERROR })]);
  });

  it('a run left by a crashed server is killed at start and recorded failed (never two at once)', async () => {
    const { scheduler, stateDir } = setup({ jobs: [] });
    // A "previous server" left this group running, detached, with its marker.
    const orphan = spawn('/bin/sh', ['-c', 'sleep 30'], { detached: true, stdio: 'ignore' });
    cleanups.push(() => {
      try {
        process.kill(-orphan.pid!, 'SIGKILL');
      } catch {}
    });
    const dir = commandRunDir(stateDir, 'qh/tick');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, RUNNING_MARKER),
      JSON.stringify({ jobId: 'qh/tick', pid: orphan.pid, scheduledFor: '2026-06-01T09:30:00.000Z', bootId: readBootId(), startTime: readProcessStartTime(orphan.pid!) }),
    );
    const exited = new Promise((r) => orphan.once('exit', r));
    await scheduler.start();
    await exited;
    expect(fs.existsSync(path.join(dir, RUNNING_MARKER))).toBe(false);
    expect(runLog(stateDir)).toEqual([
      expect.objectContaining({ jobId: 'qh/tick', outcome: 'failed', mode: 'command', scheduledFor: '2026-06-01T09:30:00.000Z', error: 'the server stopped while it ran; killed at restart' }),
    ]);
  });

  it('a marker whose pid cannot be proven to be that run (other start time, pid 1, another boot) is never signalled', async () => {
    const { scheduler, stateDir } = setup({ jobs: [] });
    const bystander = spawn('/bin/sh', ['-c', 'sleep 30'], { detached: true, stdio: 'ignore' });
    cleanups.push(() => {
      try {
        process.kill(-bystander.pid!, 'SIGKILL');
      } catch {}
    });
    const markers = [
      { jobId: 'reused', pid: bystander.pid, bootId: readBootId(), startTime: 'not-its-start-time' },
      { jobId: 'otherboot', pid: bystander.pid, bootId: 'another-boot', startTime: readProcessStartTime(bystander.pid!) },
      { jobId: 'pid1', pid: 1, bootId: readBootId(), startTime: readProcessStartTime(1) },
    ];
    for (const m of markers) {
      const dir = commandRunDir(stateDir, m.jobId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, RUNNING_MARKER), JSON.stringify({ ...m, scheduledFor: '2026-06-01T09:30:00.000Z' }));
    }
    await scheduler.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(bystander.exitCode).toBe(null);
    expect(bystander.signalCode).toBe(null);
    expect(runLog(stateDir).map((e) => [e.jobId, e.outcome, e.error]).sort()).toEqual([
      ['otherboot', 'failed', 'the server stopped while it ran'],
      ['pid1', 'failed', 'the server stopped while it ran'],
      ['reused', 'failed', 'the server stopped while it ran'],
    ]);
  });

  it('a completed run leaves no marker', async () => {
    const { scheduler, stateDir } = setup({ jobs: [cmd('m', 'true')] });
    await scheduler.start();
    await scheduler.idle();
    expect(fs.readdirSync(commandRunDir(stateDir, 'm')).filter((n) => n === RUNNING_MARKER)).toEqual([]);
  });

  it('shutdown kills a running command and records it failed (interrupted), without notifying', async () => {
    const { scheduler, stateDir, notified } = setup({ jobs: [cmd('long', 'sleep 30', { notify: { on: 'always' } })] });
    await scheduler.start();
    await new Promise((r) => setTimeout(r, 100));
    expect(scheduler.runningCommandJobs()).toEqual(['long']);
    const t0 = Date.now();
    await scheduler.shutdown();
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(runLog(stateDir).at(-1)).toMatchObject({ jobId: 'long', outcome: 'failed', error: 'interrupted by shutdown' });
    expect(notified).toEqual([]);
  });
});
