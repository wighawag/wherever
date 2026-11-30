import { describe, it, expect, afterEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHarness, type Harness } from './harness.js';
import { runNotifyCommand } from '../src/commands/notify.ts';

/**
 * Command jobs and `wherever notify` against the REAL server (ADR 0028):
 *  - active: the notify socket is bound 0600 in the state dir, the CLI reaches
 *    the channel dispatcher through it (here: no subscribed device, so the
 *    dispatcher's own error comes back, exit 1), `POST /assistant/notify` is refused on a
 *    server without a token, a hand-written command job runs with no session
 *    and sees `WHEREVER_NOTIFY_SOCKET` / `WHEREVER_JOB_ID`, and stopping the
 *    server kills a running command;
 *  - `assistantFolder` unset: no socket, and the route answers "not configured".
 * Temp config/state/assistant dirs; the real ~/.wherever is untouched.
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

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tmp(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wh-cmdjob-srv-')));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

async function boot(root: string, config: Record<string, unknown>, jobs?: unknown[], env: Record<string, string> = {}): Promise<{ h: Harness; stateDir: string; folder: string }> {
  const configDir = path.join(root, 'config');
  const stateDir = path.join(root, 'state');
  const folder = path.join(root, 'assistant');
  for (const d of [configDir, stateDir, folder]) fs.mkdirSync(d, { recursive: true });
  if (jobs) fs.writeFileSync(path.join(folder, 'schedule.json'), JSON.stringify({ jobs }));
  fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(config));
  const h = await startHarness({ env: { WHEREVER_CONFIG_DIR: configDir, WHEREVER_STATE_DIR: stateDir, TZ: 'UTC', ...env } });
  cleanups.push(() => h.cleanup());
  return { h, stateDir, folder };
}

async function until(pred: () => boolean, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const runLog = (stateDir: string): any[] => {
  try {
    return fs.readFileSync(path.join(stateDir, 'assistant-runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('command jobs and wherever notify on a real server', () => {
  it('active: socket, CLI, refused HTTP route without a token, a command job with its env, killed on stop', async () => {
    const root = tmp();
    const work = path.join(root, 'work');
    fs.mkdirSync(work);
    const envOut = path.join(work, 'env.txt');
    const pidOut = path.join(work, 'sleep.pid');
    const { h, stateDir } = await boot(root, { assistantFolder: path.join(root, 'assistant') }, [
      { id: 'envjob', name: 'Env', type: 'command', at: 'now', enabled: true, cwd: work, command: `echo "$WHEREVER_JOB_ID|$WHEREVER_NOTIFY_SOCKET" > ${envOut}` },
      { id: 'longjob', name: 'Long', type: 'command', at: 'now', enabled: true, cwd: work, command: `sleep 60 & echo $! > ${pidOut}; wait` },
    ]);
    const sock = path.join(stateDir, 'notify.sock');
    await until(() => fs.existsSync(sock));
    expect(fs.statSync(sock).mode & 0o777).toBe(0o600);

    // The command job ran with no session, saw the socket and its id, and succeeded.
    await until(() => runLog(stateDir).some((e) => e.jobId === 'envjob' && e.outcome === 'succeeded'));
    expect(fs.readFileSync(envOut, 'utf8').trim()).toBe(`envjob|${sock}`);

    // The CLI reaches the dispatcher through the socket (no channel here: its error, exit 1).
    const err: string[] = [];
    const code = await runNotifyCommand(['--title', 'Hello'], {
      env: {},
      cwd: work,
      stateDir,
      stdout: () => {},
      stderr: (s) => err.push(s),
    });
    expect(code).toBe(1);
    // Web Push is on but no device subscribed: the dispatcher's own answer.
    expect(err.join('')).toContain('not delivered: the notification reached no device (webpush: no device is subscribed');

    // Over HTTP it is refused: this server runs without a token.
    const r = await fetch(`http://127.0.0.1:${h.port}/assistant/notify`, { method: 'POST', body: JSON.stringify({ title: 'x' }) });
    expect(r.status).toBe(403);

    // Stopping the server kills the running command's whole tree and unlinks the socket.
    await until(() => fs.existsSync(pidOut) && fs.readFileSync(pidOut, 'utf8').trim() !== '');
    const sleepPid = Number(fs.readFileSync(pidOut, 'utf8').trim());
    expect(alive(sleepPid)).toBe(true);
    await h.stop();
    await until(() => !alive(sleepPid), 5000);
    expect(fs.existsSync(sock)).toBe(false);
    expect(runLog(stateDir).find((e) => e.jobId === 'longjob' && e.outcome === 'failed')).toMatchObject({ error: 'interrupted by shutdown' });
  }, 60_000);

  it('active with a token: POST /assistant/notify needs the token, then reaches the dispatcher', async () => {
    const root = tmp();
    const { h } = await boot(root, { assistantFolder: path.join(root, 'assistant') }, undefined, { WHEREVER_TOKEN: 'sekret' });
    const url = `http://127.0.0.1:${h.port}/assistant/notify`;
    const body = JSON.stringify({ title: 'Hi', body: 'there' });
    expect((await fetch(url, { method: 'POST', body, headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    const r = await fetch(url, { method: 'POST', body, headers: { Authorization: 'Bearer sekret' } });
    // No device subscribed: the dispatcher's own answer.
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toMatch(/no device is subscribed/);
  }, 60_000);

  it('assistantFolder unset, with a token: no socket; the route needs the token, then says not configured', async () => {
    const root = tmp();
    const { h, stateDir } = await boot(root, {}, undefined, { WHEREVER_TOKEN: 'sekret' });
    expect(fs.existsSync(path.join(stateDir, 'notify.sock'))).toBe(false);
    const url = `http://127.0.0.1:${h.port}/assistant/notify`;
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(401);
    const r = await fetch(url, { method: 'POST', body: JSON.stringify({ title: 'x' }), headers: { Authorization: 'Bearer sekret' } });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toMatch(/not configured/);
  }, 60_000);
});
