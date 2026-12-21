import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InlineExtension } from '@earendil-works/pi-coding-agent';
import {
  assistantSessionParts,
  createAssistantTools,
  createNotifyTool,
  notifyOp,
  notifySource,
  resolveNotifyTarget,
  type AssistantNotifyBackend,
  type AssistantSessionHooks,
  type JobOrigin,
} from '../src/assistant-tools.ts';
import { ASSISTANT_NOTIFY_TEXT, ASSISTANT_SCHEDULE_TOOL_TEXTS, ASSISTANT_TOOL_TEXTS } from '../src/assistant-tool-text.ts';
import { NO_CHANNEL_ERROR, type ChannelNotification, type NotifyOutcome } from '../src/assistant-channels.ts';
import { composeServerAgentParts } from '../src/session-pool.ts';

/**
 * `assistant_notify` (assistant-tools.ts): the tap-target precedence as a pure
 * function, the op against a fake backend (dispatcher + job mapping), and its
 * registration ONLY while the assistant is active (`hooks.notify`).
 */

const jobs: Record<string, JobOrigin> = {
  'job-ci': { originSessionId: 'coding-session', originCwd: '/home/u/code/my-app' },
  'job-handwritten': { originCwd: '/home/u/notes' },
};
const jobOrigin = (id: string) => jobs[id] ?? null;

describe('resolveNotifyTarget (tap-target precedence)', () => {
  const base = { callerSessionId: 'caller', callerJobId: null, jobOrigin };

  it('navigateSessionId wins over everything', () => {
    expect(resolveNotifyTarget({ ...base, navigateSessionId: 'explicit', jobId: 'job-ci', callerJobId: 'job-ci' })).toMatchObject({
      sessionId: 'explicit',
      via: 'navigateSessionId',
    });
  });

  it('a given jobId is context only: the tap opens the calling session (it holds the content)', () => {
    expect(resolveNotifyTarget({ ...base, jobId: 'job-ci' })).toEqual({
      sessionId: 'caller',
      via: 'caller',
      jobId: 'job-ci',
      job: jobs['job-ci'],
    });
  });

  it('an isolated job session (the job mapping) opens ITSELF, not the job origin, keeping the job as context', () => {
    expect(resolveNotifyTarget({ ...base, callerSessionId: 'job-session', callerJobId: 'job-ci' })).toEqual({
      sessionId: 'job-session',
      via: 'caller',
      jobId: 'job-ci',
      job: jobs['job-ci'],
    });
  });

  it('otherwise the calling session, also for an unknown job or one without an origin session', () => {
    expect(resolveNotifyTarget(base)).toMatchObject({ sessionId: 'caller', via: 'caller', jobId: null });
    expect(resolveNotifyTarget({ ...base, jobId: 'removed' })).toMatchObject({ sessionId: 'caller', via: 'caller', job: null });
    expect(resolveNotifyTarget({ ...base, jobId: 'job-handwritten' })).toMatchObject({ sessionId: 'caller', via: 'caller' });
  });

  it('a caller without a session id and no navigateSessionId has no tap target', () => {
    expect(resolveNotifyTarget({ ...base, callerSessionId: null, jobId: 'job-ci' })).toMatchObject({ sessionId: null, via: 'caller', jobId: 'job-ci' });
  });

  it('source: the job origin folder, else the calling session folder', () => {
    expect(notifySource('/home/u/assistant/jobs', jobs['job-ci']!)).toBe('my-app');
    expect(notifySource('/home/u/code/other/', null)).toBe('other');
  });
});

function fakeBackend(outcome: NotifyOutcome = { ok: true, deliveries: [{ channel: 'webpush', result: { ok: true, detail: '1 device' } }] }) {
  const sent: ChannelNotification[] = [];
  const backend: AssistantNotifyBackend = {
    notify: async (n) => {
      sent.push(n);
      return outcome;
    },
    jobOrigin,
    jobForSession: (file) => (file === '/s/job-1.jsonl' ? 'job-ci' : null),
  };
  return { backend, sent };
}

describe('notifyOp', () => {
  it('delivers with the source and target of the caller', async () => {
    const { backend, sent } = fakeBackend();
    const r = await notifyOp(backend, { sessionId: 'coding-session', cwd: '/home/u/code/my-app', sessionFile: '/s/c.jsonl' }, { title: ' Deploy ', body: 'done' });
    expect(r.ok).toBe(true);
    expect(sent).toEqual([{ title: 'Deploy', body: 'done', source: 'my-app', navigate: 'coding-session', inNeedsYou: true }]);
    expect((r as { text: string }).text).toContain('webpush (1 device)');
  });

  it('omits inNeedsYou when markYourTurn is false or there is no target session', async () => {
    const { backend, sent } = fakeBackend();
    await notifyOp(backend, { sessionId: 'coding-session', cwd: '/home/u/code/my-app', sessionFile: '/s/c.jsonl' }, { title: 'FYI', body: 'done', markYourTurn: false });
    await notifyOp(backend, { sessionId: null, cwd: '/home/u/code/my-app' }, { title: 'FYI', body: 'done' });
    expect(sent[0].inNeedsYou).toBeUndefined();
    expect(sent[1].inNeedsYou).toBeUndefined();
  });

  it('from an isolated job session, opens that job session (it holds the result) and names the job origin folder', async () => {
    const { backend, sent } = fakeBackend();
    await notifyOp(backend, { sessionId: 'job-session', cwd: '/home/u/assistant/jobs', sessionFile: '/s/job-1.jsonl' }, { title: 'CI', body: 'red' });
    expect(sent[0]).toMatchObject({ navigate: 'job-session', source: 'my-app' });
  });

  it('a caller without a session id: still delivered, opening the main screen', async () => {
    const { backend, sent } = fakeBackend();
    const r = await notifyOp(backend, { sessionId: null, cwd: '/home/u/code/my-app' }, { title: 't', body: 'b' });
    expect(r.ok).toBe(true);
    expect(sent[0]).toMatchObject({ navigate: '' });
    expect((r as { text: string }).text).toContain('opens the main screen');
  });

  it('a missing title is refused without notifying; a channel failure is the error', async () => {
    const { backend, sent } = fakeBackend();
    expect(await notifyOp(backend, { sessionId: 's', cwd: '/x' }, { body: 'b' })).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
    const none = fakeBackend({ ok: false, error: NO_CHANNEL_ERROR, deliveries: [] });
    expect(await notifyOp(none.backend, { sessionId: 's', cwd: '/x' }, { title: 't', body: 'b' })).toEqual({ ok: false, error: NO_CHANNEL_ERROR });
  });

  describe('markYourTurn', () => {
    const known: Record<string, string> = { presenter: '/s/presenter.jsonl', 'job-session': '/s/job-1.jsonl' };
    function marking(outcome?: NotifyOutcome) {
      const f = fakeBackend(outcome);
      const marks: Array<{ sessionId: string; preview: string }> = [];
      f.backend.markYourTurn = async (sessionId, preview) => {
        if (sessionId === 'boom') throw new Error('disk full');
        const file = known[sessionId];
        if (!file) return { ok: false, error: `no session with id "${sessionId}"` };
        marks.push({ sessionId, preview });
        return { ok: true, sessionFile: file };
      };
      return { ...f, marks };
    }
    const caller = { sessionId: 'job-session', cwd: '/home/u/assistant/jobs', sessionFile: '/s/job-1.jsonl' };

    it('defaults to true with navigateSessionId: marks that session with the body as the preview', async () => {
      const { backend, sent, marks } = marking();
      const r = await notifyOp(backend, caller, { title: 'Harvest', body: 'Results are ready.', navigateSessionId: 'presenter' });
      expect(r.ok).toBe(true);
      expect(sent[0]).toMatchObject({ navigate: 'presenter' });
      expect(marks).toEqual([{ sessionId: 'presenter', preview: 'Results are ready.' }]);
      expect((r as { text: string }).text).toContain('marked "your turn"');
      expect((r as { details: any }).details.yourTurn).toEqual({ marked: true, sessionFile: '/s/presenter.jsonl' });
    });

    it('an empty body uses the title', async () => {
      const { backend, marks } = marking();
      await notifyOp(backend, caller, { title: 'Harvest done', body: '', navigateSessionId: 'presenter' });
      expect(marks).toEqual([{ sessionId: 'presenter', preview: 'Harvest done' }]);
    });

    it('markYourTurn: false does not mark', async () => {
      const { backend, sent, marks } = marking();
      const r = await notifyOp(backend, caller, { title: 't', body: 'b', navigateSessionId: 'presenter', markYourTurn: false });
      expect(r.ok).toBe(true);
      expect(sent).toHaveLength(1);
      expect(marks).toEqual([]);
      expect((r as { details: any }).details.yourTurn).toBeUndefined();
    });

    it('defaults to true without navigateSessionId too: marks the CALLING session (a job session marks itself)', async () => {
      const { backend, sent, marks } = marking();
      const r = await notifyOp(backend, caller, { title: 'Price check', body: 'The flight is now 120 EUR.' });
      expect(r.ok).toBe(true);
      expect(sent[0]).toMatchObject({ navigate: 'job-session' });
      expect(marks).toEqual([{ sessionId: 'job-session', preview: 'The flight is now 120 EUR.' }]);
      expect((r as { details: any }).details.yourTurn).toEqual({ marked: true, sessionFile: '/s/job-1.jsonl' });
    });

    it('markYourTurn: false opts out without navigateSessionId too', async () => {
      const { backend, marks } = marking();
      const r = await notifyOp(backend, caller, { title: 't', body: 'b', markYourTurn: false });
      expect(r.ok).toBe(true);
      expect(marks).toEqual([]);
    });

    it('a caller without a session id marks nothing (and the result says so)', async () => {
      const { backend, sent, marks } = marking();
      const r = await notifyOp(backend, { sessionId: null, cwd: '/x' }, { title: 't', body: 'b' });
      expect(r.ok).toBe(true);
      expect(sent).toHaveLength(1);
      expect(marks).toEqual([]);
      expect((r as { text: string }).text).toContain('not marked "your turn"');
      expect((r as { details: any }).details.yourTurn).toMatchObject({ marked: false });
    });

    it('an unknown session, a failing mark or a backend that cannot mark: still notified, nothing marked, said in the result', async () => {
      const { backend, sent, marks } = marking();
      const unknown = await notifyOp(backend, caller, { title: 't', body: 'b', navigateSessionId: 'nope' });
      expect(unknown.ok).toBe(true);
      expect((unknown as { text: string }).text).toContain('not marked "your turn": no session with id "nope"');
      const boom = await notifyOp(backend, caller, { title: 't', body: 'b', navigateSessionId: 'boom' });
      expect(boom.ok).toBe(true);
      expect((boom as { text: string }).text).toContain('not marked "your turn": disk full');
      expect(sent).toHaveLength(2);
      expect(marks).toEqual([]);
      const plain = fakeBackend();
      const r = await notifyOp(plain.backend, caller, { title: 't', body: 'b', navigateSessionId: 'presenter' });
      expect(r.ok).toBe(true);
      expect((r as { text: string }).text).toContain('not marked "your turn"');
    });

    it('a notification that reached no channel is an error, but still marks its tap target (nothing is lost)', async () => {
      const { backend, marks } = marking({ ok: false, error: NO_CHANNEL_ERROR, deliveries: [] });
      const r = await notifyOp(backend, caller, { title: 't', body: 'b', navigateSessionId: 'presenter' });
      expect(r.ok).toBe(false);
      expect((r as { error: string }).error).toContain(NO_CHANNEL_ERROR);
      expect((r as { error: string }).error).toContain('marked "your turn"');
      expect(marks).toEqual([{ sessionId: 'presenter', preview: 'b' }]);
      // From a job session without navigateSessionId: the job session itself.
      expect((await notifyOp(backend, caller, { title: 't', body: 'result' })).ok).toBe(false);
      expect(marks.at(-1)).toEqual({ sessionId: 'job-session', preview: 'result' });
      // markYourTurn: false, or no session to mark: the plain error.
      expect(await notifyOp(backend, caller, { title: 't', body: 'b', markYourTurn: false })).toEqual({ ok: false, error: NO_CHANNEL_ERROR });
      expect(await notifyOp(backend, { sessionId: null, cwd: '/x' }, { title: 't', body: 'b' })).toEqual({ ok: false, error: NO_CHANNEL_ERROR });
      expect(marks).toHaveLength(2);
    });

    it('an inline job in the assistant session (jobId given) marks the assistant session', async () => {
      const { backend, sent, marks } = marking();
      known['assistant'] = '/s/assistant.jsonl';
      await notifyOp(backend, { sessionId: 'assistant', cwd: '/home/u/assistant', sessionFile: '/s/assistant.jsonl' }, { title: 'CI', body: 'red', jobId: 'job-ci' });
      expect(sent[0]).toMatchObject({ navigate: 'assistant', source: 'my-app' });
      expect(marks).toEqual([{ sessionId: 'assistant', preview: 'red' }]);
    });
  });

  describe('attachments', () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-notify-')));
      fs.writeFileSync(path.join(dir, 'report.md'), '# r');
      fs.mkdirSync(path.join(dir, 'sub'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const caller = () => ({ sessionId: 's', cwd: dir, sessionFile: null });

    it('resolves paths like attach_file (relative to the cwd, or absolute) and passes them to the channels', async () => {
      const { backend, sent } = fakeBackend();
      const r = await notifyOp(backend, caller(), { title: 't', body: 'b', attachments: ['report.md', path.join(dir, 'report.md')] });
      expect(r.ok).toBe(true);
      const f = { path: path.join(dir, 'report.md'), name: 'report.md' };
      expect(sent[0]!.files).toEqual([f, f]);
    });

    it('a typo, a directory or a non-list is an error for the agent, and nothing is sent', async () => {
      const { backend, sent } = fakeBackend();
      const typo = await notifyOp(backend, caller(), { title: 't', body: 'b', attachments: ['reprot.md'] });
      expect(typo).toEqual({ ok: false, error: `attachments: file not found: ${path.join(dir, 'reprot.md')}` });
      expect(await notifyOp(backend, caller(), { title: 't', body: 'b', attachments: ['sub'] })).toEqual({
        ok: false,
        error: `attachments: not a regular file: ${path.join(dir, 'sub')}`,
      });
      expect(await notifyOp(backend, caller(), { title: 't', body: 'b', attachments: 'report.md' })).toMatchObject({ ok: false });
      expect(sent).toEqual([]);
    });

    it('reports the outcome per file, and says so when no channel that carries files delivered', async () => {
      const md = path.join(dir, 'report.md');
      const tg = fakeBackend({
        ok: true,
        deliveries: [
          { channel: 'webpush', result: { ok: true, detail: '1 device' } },
          { channel: 'telegram', result: { ok: true, detail: 'sent', files: [{ path: md, name: 'report.md', status: 'document' }] } },
        ],
      });
      const r = await notifyOp(tg.backend, caller(), { title: 't', body: 'b', attachments: ['report.md'] });
      expect((r as { text: string }).text).toContain('Files on telegram: report.md sent as a document.');
      const push = fakeBackend();
      const p = await notifyOp(push.backend, caller(), { title: 't', body: 'b', attachments: ['report.md'] });
      expect((p as { text: string }).text).toContain('No channel that carries files (Telegram) delivered');
    });
  });
});

type AnyTool = { name: string; execute: (id: string, p: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> };

describe('registration', () => {
  const caller = () => ({ sessionId: 's', cwd: '/home/u/code', sessionFile: null });

  it('only while active (hooks.notify): absent when configured but refused', () => {
    const refused: AssistantSessionHooks = { folder: '/home/u/assistant', access: () => ({ ok: false, error: 'off' }) };
    expect(assistantSessionParts(refused, '/home/u/code', caller).customTools.map((t) => t.name)).toEqual(
      ASSISTANT_SCHEDULE_TOOL_TEXTS.map((t) => t.name),
    );
    const { backend } = fakeBackend();
    const active: AssistantSessionHooks = { ...refused, notify: () => ({ ok: true, backend }) };
    expect(assistantSessionParts(active, '/home/u/code', caller).customTools.map((t) => t.name)).toEqual(ASSISTANT_TOOL_TEXTS.map((t) => t.name));
    const conversationExtension: InlineExtension = { name: 'conv', factory: () => {} };
    expect(
      composeServerAgentParts({ cwd: '/home/u/code', conversationExtension, extraExtensionFactories: [], assistant: active, caller }).customTools.map(
        (t) => t.name,
      ),
    ).toEqual(['attach_file', 'say', ...ASSISTANT_TOOL_TEXTS.map((t) => t.name)]);
  });

  it('carries the shared text, and answers an isError while the channels are not ready', async () => {
    const hooks: AssistantSessionHooks = {
      folder: '/a',
      access: () => ({ ok: false, error: 'off' }),
      notify: () => ({ ok: false, error: 'the assistant channels are still starting' }),
    };
    const tool = (createAssistantTools(hooks, caller) as unknown as AnyTool[]).find((t) => t.name === 'assistant_notify')! as unknown as AnyTool &
      Record<string, unknown>;
    expect(tool.description).toBe(ASSISTANT_NOTIFY_TEXT.description);
    expect(tool.promptSnippet).toBe(ASSISTANT_NOTIFY_TEXT.promptSnippet);
    expect(tool.promptGuidelines).toEqual(ASSISTANT_NOTIFY_TEXT.promptGuidelines);
    const r = await tool.execute('t', { title: 't', body: 'b' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe('assistant_notify: the assistant channels are still starting');
  });
});

describe('assistant_notify execution mode', () => {
  it('is sequential, so attachments written in the same batch exist when it runs', () => {
    const tool = createNotifyTool(
      () => ({ ok: false, error: 'unused' }) as never,
      () => ({}) as never,
    ) as unknown as { executionMode?: string };
    expect(tool.executionMode).toBe('sequential');
  });
});
