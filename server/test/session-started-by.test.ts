import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdoptedStore, assistantJobsDir, getAdoptedPath, isAgentStarted } from '../src/session-started-by.js';
import { getHumanTouchedPath } from '../src/session-your-turn.js';

/** Who started a session (session-started-by.ts). The spawn path end to end is in shipmates-inbox-server.test.ts. */

const prev = process.env.WHEREVER_STATE_DIR;
afterEach(() => {
  if (prev === undefined) delete process.env.WHEREVER_STATE_DIR;
  else process.env.WHEREVER_STATE_DIR = prev;
});

describe('isAgentStarted', () => {
  const jobsDir = assistantJobsDir('/home/me/assistant');
  it('is an agent for a spawned session or an isolated job, the human otherwise', () => {
    expect(jobsDir).toBe(path.resolve('/home/me/assistant/jobs'));
    // Through a symlink, like the assistant's own cwd checks.
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-assistant-')));
    fs.mkdirSync(path.join(real, 'jobs'));
    const link = path.join(os.tmpdir(), `wherever-assistant-link-${process.pid}`);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(real, link);
    try {
      expect(isAgentStarted({ owner: null, cwd: path.join(real, 'jobs'), jobsDir: assistantJobsDir(link) })).toBe(true);
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
    expect(isAgentStarted({ owner: '/s/owner.jsonl', cwd: '/w', jobsDir })).toBe(true);
    expect(isAgentStarted({ owner: null, cwd: '/home/me/assistant/jobs/', jobsDir })).toBe(true);
    expect(isAgentStarted({ owner: null, cwd: '/home/me/assistant', jobsDir })).toBe(false);
    expect(isAgentStarted({ owner: undefined, cwd: undefined, jobsDir: null })).toBe(false);
    expect(assistantJobsDir(null)).toBeNull();
  });
});

describe('AdoptedStore', () => {
  it('records an adoption once, persists it, and forgets it', () => {
    process.env.WHEREVER_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-adopted-'));
    const store = new AdoptedStore();
    expect(store.has('/s/a.jsonl')).toBe(false);
    expect(store.adopt('/s/a.jsonl', 5)).toBe(true);
    expect(store.adopt('/s/a.jsonl', 6)).toBe(false);
    expect(new AdoptedStore().has('/s/a.jsonl')).toBe(true);
    store.forget('/s/a.jsonl');
    expect(new AdoptedStore().has('/s/a.jsonl')).toBe(false);
    fs.writeFileSync(getAdoptedPath(), 'nope');
    expect(new AdoptedStore().has('/s/a.jsonl')).toBe(false);
  });

  it('keeps another set in another file (the human-touched sessions)', () => {
    process.env.WHEREVER_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-adopted-'));
    const touched = new AdoptedStore(getHumanTouchedPath);
    expect(touched.adopt('/s/t.jsonl')).toBe(true);
    expect(new AdoptedStore(getHumanTouchedPath).has('/s/t.jsonl')).toBe(true);
    expect(new AdoptedStore().has('/s/t.jsonl')).toBe(false);
    expect(fs.existsSync(getHumanTouchedPath())).toBe(true);
  });
});
