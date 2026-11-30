import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandRunLogPath, jobRunDirName, pruneRunLogs, runCommand } from '../src/command-job-runner.ts';

/**
 * The command-job runner (ADR 0028): a real `/bin/sh -c` in its own process
 * group, exit code and capped output tail, the per-run log file, timeout
 * killing the WHOLE tree, and pruning of old run logs. Temp dirs only.
 */

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-cmdrun-'));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('runCommand', () => {
  it('runs in the given cwd with the given env, and reports exit 0 with the output tail', async () => {
    const dir = tmp();
    const r = await runCommand({ command: 'pwd; echo "v=$FOO"', cwd: dir, env: { ...process.env, FOO: 'bar' }, timeoutMs: 10_000 }).done;
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.outputTail).toContain(fs.realpathSync(dir));
    expect(r.outputTail).toContain('v=bar');
  });

  it('reports a non-zero exit code and keeps stderr in the tail', async () => {
    const r = await runCommand({ command: 'echo oops >&2; exit 3', cwd: tmp(), env: process.env, timeoutMs: 10_000 }).done;
    expect(r.exitCode).toBe(3);
    expect(r.outputTail).toContain('oops');
  });

  it('keeps only the TAIL of a large output, and caps the log file', async () => {
    const dir = tmp();
    const logFile = path.join(dir, 'logs', 'run.log');
    const r = await runCommand({
      command: 'i=0; while [ $i -lt 5000 ]; do echo "line $i"; i=$((i+1)); done',
      cwd: dir,
      env: process.env,
      timeoutMs: 20_000,
      tailBytes: 200,
      logFile,
      maxOutputBytes: 1000,
    }).done;
    expect(r.exitCode).toBe(0);
    expect(r.outputTail.length).toBeLessThanOrEqual(200);
    expect(r.outputTail).toContain('line 4999');
    const log = fs.readFileSync(logFile, 'utf8');
    expect(log).toContain('line 0');
    expect(log).toContain('[output truncated');
    expect(Buffer.byteLength(log)).toBeLessThan(1200);
    expect(r.logFile).toBe(logFile);
  });

  it('a timeout kills the whole process group, grandchildren included', async () => {
    const dir = tmp();
    const pidFile = path.join(dir, 'child.pid');
    const r = await runCommand({
      command: `sleep 30 & echo $! > ${pidFile}; wait`,
      cwd: dir,
      env: process.env,
      timeoutMs: 300,
      killGraceMs: 500,
    }).done;
    expect(r.timedOut).toBe(true);
    expect(r.exitCode).toBe(null);
    const child = Number(fs.readFileSync(pidFile, 'utf8').trim());
    await new Promise((res) => setTimeout(res, 100));
    expect(alive(child)).toBe(false);
  });

  it('a command that ignores SIGTERM is SIGKILLed after the grace', async () => {
    const t0 = Date.now();
    const r = await runCommand({ command: 'trap "" TERM; sleep 30', cwd: tmp(), env: process.env, timeoutMs: 200, killGraceMs: 300 }).done;
    expect(r.timedOut).toBe(true);
    expect(r.signal).toBe('SIGKILL');
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('kill() interrupts a run (shutdown)', async () => {
    const h = runCommand({ command: 'sleep 30', cwd: tmp(), env: process.env, timeoutMs: 60_000, killGraceMs: 300 });
    h.kill();
    const r = await h.done;
    expect(r.interrupted).toBe(true);
    expect(r.exitCode).toBe(null);
  });

  it('a missing cwd is a failed run with an error, not a throw', async () => {
    const r = await runCommand({ command: 'true', cwd: path.join(tmp(), 'nope'), env: process.env, timeoutMs: 1000 }).done;
    expect(r.exitCode).toBe(null);
    expect(r.error).toMatch(/nope/);
  });
});

describe('run logs', () => {
  it('commandRunLogPath is under command-runs/<safe job id>/', () => {
    const p = commandRunLogPath('/state', '../evil id', '2026-11-30T12:00:00.000Z');
    expect(p.startsWith('/state/command-runs/')).toBe(true);
    expect(path.relative('/state/command-runs', p).split(path.sep)).toHaveLength(2);
    expect(p).not.toContain('..');
  });

  it('ids that sanitize alike get distinct folders', () => {
    expect(jobRunDirName('tick')).toBe('tick');
    expect(jobRunDirName('a/b')).not.toBe(jobRunDirName('a_b'));
    expect(jobRunDirName('a/b')).toMatch(/^a_b-[0-9a-f]{8}$/);
  });

  it('pruneRunLogs keeps only the newest N', () => {
    const dir = tmp();
    for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `2026-11-30T12-0${i}-00.000Z.log`), String(i));
    pruneRunLogs(dir, 2);
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-11-30T12-03-00.000Z.log', '2026-11-30T12-04-00.000Z.log']);
  });
});
