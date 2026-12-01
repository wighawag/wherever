import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChannelDispatcher, type ChannelContext, type ChannelPoolPort, type ChannelUserMessage } from '../src/assistant-channels.ts';
import {
  CHANNEL_PAUSED_ERROR,
  NOTIFICATIONS_MUTED_ERROR,
  PAUSED_REPLY,
  PAUSED_TAP_TEXT,
  TELEGRAM_PAIRING_FILE,
  TELEGRAM_QUESTIONS_FILE,
  TELEGRAM_SETTINGS_FILE,
  TelegramChannel,
  MAX_REMEMBERED_QUESTIONS,
  closedQuestionText,
  type TelegramFetch,
} from '../src/telegram-channel.ts';
import { TELEGRAM_TEXT_LIMIT } from '../src/telegram-replies.ts';
import { FakeBotApi } from './fake-bot-api.ts';

/**
 * The web's Telegram toggles (`TelegramSettings`): muting `assistant_notify`
 * (the conversation is untouched), pausing the whole channel (nothing sent,
 * every message answered `PAUSED_REPLY` and not kept, the pairing kept), and
 * both persisted in the state dir across a restart.
 */

const TOKEN = '123456:secret-token';
const USER = 7;
const quiet = { log: () => {}, warn: () => {}, error: () => {} };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(pred: () => boolean, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function pairedDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-tg-settings-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, TELEGRAM_PAIRING_FILE), JSON.stringify({ userId: String(USER), chatId: String(USER) }));
  return dir;
}

function setup(dir = pairedDir(), wrap?: (f: TelegramFetch) => TelegramFetch) {
  const api = new FakeBotApi(30);
  const received: ChannelUserMessage[] = [];
  const replies: string[] = [];
  const ctx: ChannelContext = {
    onUserMessage: async (m) => {
      received.push(m);
      return { accepted: true };
    },
    resetSession: async () => ({ ok: true }),
    abortTurn: async () => ({ aborted: false }),
    onNotificationReply: async (r) => {
      replies.push(r.text);
      return { handled: true, reply: 'answered' };
    },
  };
  let changes = 0;
  const channel = new TelegramChannel({
    token: TOKEN,
    stateDir: dir,
    configuredUserId: null,
    fetch: wrap ? wrap(api.fetch) : api.fetch,
    retryDelayMs: () => 10,
    replyThrottleMs: 0,
    mediaGroupDelayMs: 20,
    onChange: () => changes++,
    log: quiet,
  });
  cleanups.push(() => channel.stop());
  channel.start(ctx);
  return { api, channel, received, replies, dir, changes: () => changes };
}

const sentTexts = (api: FakeBotApi) => api.of('sendMessage').map((c) => c.params.text as string);
const note = { title: 'CI', body: 'red', source: 'app', navigate: 's' };

class NoEvents implements ChannelPoolPort {
  subscribeEvents() {
    return () => {};
  }
}

describe('Telegram toggles', () => {
  it('defaults to notifications on, not paused, and writes no settings file until one changes', async () => {
    const { api, channel, dir } = setup();
    await until(() => api.of('getUpdates').length > 0);
    expect(channel.status()).toMatchObject({ state: 'paired', notifications: true, paused: false });
    expect(channel.notifies()).toBe(true);
    expect(fs.existsSync(path.join(dir, TELEGRAM_SETTINGS_FILE))).toBe(false);
  });

  it('muting skips Telegram in assistant_notify; the conversation still works', async () => {
    const { api, channel, received, changes } = setup();
    await until(() => api.of('getUpdates').length > 0);
    const before = changes();
    expect(channel.updateSettings({ notifications: false })).toEqual({ notifications: false, paused: false });
    expect(changes()).toBe(before + 1);
    expect(channel.status()).toMatchObject({ notifications: false, paused: false });
    expect(channel.notifies()).toBe(false);
    expect(await channel.notify(note)).toEqual({ ok: false, error: NOTIFICATIONS_MUTED_ERROR });
    expect(sentTexts(api)).toEqual([]);

    api.message(USER, 'still talking');
    await until(() => received.length === 1);
    expect(received[0]!.text).toBe('still talking');

    // The dispatcher skips a muted channel, and says so when it was the only one.
    const alone = new ChannelDispatcher({ controller: { send: async () => {} }, pool: new NoEvents(), channels: [channel] });
    (alone as unknown as { started: Set<unknown> }).started.add(channel);
    expect(alone.notifyChannels()).toEqual([]);
    const r = await alone.notify(note);
    expect(r).toMatchObject({ ok: false, deliveries: [] });
    expect((r as { error: string }).error).toMatch(/muted on every channel that could deliver them \(telegram\)/);

    // With another channel that fails (Web Push with no device, the default setup), the error still names the muted one.
    const webpush = { name: 'webpush', start() {}, stop() {}, notify: async () => ({ ok: false as const, error: 'no device is subscribed' }) };
    const both = new ChannelDispatcher({ controller: { send: async () => {} }, pool: new NoEvents(), channels: [webpush, channel] });
    for (const c of [webpush, channel]) (both as unknown as { started: Set<unknown> }).started.add(c);
    expect(((await both.notify(note)) as { error: string }).error).toBe(
      'the notification reached no device (webpush: no device is subscribed; muted in the wherever settings: telegram)',
    );

    channel.updateSettings({ notifications: true });
    expect(alone.notifyChannels()).toEqual(['telegram']);
    expect(await alone.notify(note)).toMatchObject({ ok: true });
    expect(sentTexts(api)).toEqual(['🔔 app: CI\n\nred']);
  });

  it('paused: messages are answered PAUSED_REPLY and not kept; nothing else is sent; resuming restores it', async () => {
    const { api, channel, received, replies } = setup();
    await until(() => api.of('getUpdates').length > 0);
    channel.updateSettings({ paused: true });
    expect(channel.status()).toMatchObject({ state: 'paired', paused: true });
    expect(channel.notifies()).toBe(false);
    expect(await channel.notify(note)).toEqual({ ok: false, error: CHANNEL_PAUSED_ERROR });

    api.message(USER, 'hello?');
    api.message(USER, 'a reply to a question', { replyTo: 1 });
    // A stranger is still ignored, unanswered.
    api.message(99, 'let me in');
    await until(() => sentTexts(api).length === 2);
    // An album is answered once.
    api.media(USER, { photo: [{ file_id: api.addFile('a') }], media_group_id: 'g1' });
    api.media(USER, { photo: [{ file_id: api.addFile('b') }], media_group_id: 'g1' });
    await until(() => sentTexts(api).length === 3);
    await until(() => api.pendingIds().length === 0);
    await channel.inboundIdle();
    expect(sentTexts(api)).toEqual([PAUSED_REPLY, PAUSED_REPLY, PAUSED_REPLY]);
    expect(api.of('sendMessage').every((c) => c.params.chat_id === USER)).toBe(true);
    expect(received).toEqual([]);
    expect(replies).toEqual([]);
    expect(api.of('getFile')).toEqual([]);

    // A button tap is answered with a toast; the question is not answered.
    api.tap(USER, 1, 0);
    await until(() => api.of('answerCallbackQuery').length === 1);
    expect(api.of('answerCallbackQuery')[0]!.params.text).toBe(PAUSED_TAP_TEXT);
    expect(replies).toEqual([]);

    // Replies and dropped reports are not sent.
    channel.deliverReply({
      sessionFile: '/s.jsonl',
      destination: 'telegram',
      event: { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'late reply' }], stopReason: 'stop' } },
    });
    await channel.reportDropped({ sessionFile: '/s.jsonl', reason: 'reset', messages: ['lost'], at: 'now' });
    await channel.replyIdle();
    // Closing a question removes its buttons silently, with no note.
    expect(await channel.closeNotification([`telegram:${USER}:1`], 'Answered elsewhere')).toBe(true);
    expect(sentTexts(api)).toEqual([PAUSED_REPLY, PAUSED_REPLY, PAUSED_REPLY]);
    expect(api.of('editMessageReplyMarkup').length).toBe(1);

    // Resumed: messages reach the assistant again (the paused ones were not kept).
    channel.updateSettings({ paused: false });
    api.message(USER, 'back');
    await until(() => received.length === 1);
    expect(received.map((m) => m.text)).toEqual(['back']);
    expect(channel.status()).toMatchObject({ state: 'paired', paused: false });
  });

  it('the toggles persist in the state dir (0600) and are loaded at start', async () => {
    const a = setup();
    await until(() => a.api.of('getUpdates').length > 0);
    a.channel.updateSettings({ paused: true, notifications: false });
    const file = path.join(a.dir, TELEGRAM_SETTINGS_FILE);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ notifications: false, paused: true });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    await a.channel.stop();

    const b = setup(a.dir);
    await until(() => b.api.of('getUpdates').length > 0);
    expect(b.channel.status()).toMatchObject({ state: 'paired', notifications: false, paused: true });
    // A partial update keeps the other toggle.
    expect(b.channel.updateSettings({ paused: false })).toEqual({ notifications: false, paused: false });
  });
});

describe('a question closed elsewhere', () => {
  const question = { title: 'Question for you', body: 'Publish 0.3.0?', source: 'release', navigate: 's' };

  it('is edited silently: the hint becomes the outcome and the buttons go; no message is sent', async () => {
    const { api, channel, dir } = setup();
    await until(() => api.of('getUpdates').length > 0);
    const r = await channel.notify({ ...question, question: { options: ['yes', 'no'] } });
    const refs = r.ok ? r.refs! : [];
    expect(JSON.parse(fs.readFileSync(path.join(dir, TELEGRAM_QUESTIONS_FILE), 'utf8'))).toHaveProperty(refs[0]!);

    expect(await channel.closeNotification(refs, '✅ Answered in the wherever inbox: yes')).toBe(true);
    expect(api.of('sendMessage').length).toBe(1);
    expect(api.of('editMessageText').map((c) => c.params)).toEqual([
      {
        chat_id: String(USER),
        message_id: 1,
        text: '🔔 release: Question for you\n\nPublish 0.3.0?\n\n✅ Answered in the wherever inbox: yes',
        reply_markup: { inline_keyboard: [] },
      },
    ]);
    expect(api.withKeyboard()).toEqual([]);
    // Forgotten once closed.
    expect(JSON.parse(fs.readFileSync(path.join(dir, TELEGRAM_QUESTIONS_FILE), 'utf8'))).toEqual({});
  });

  it('a free-text question is marked too, and the text survives a restart', async () => {
    const a = setup();
    await until(() => a.api.of('getUpdates').length > 0);
    const r = await a.channel.notify({ ...question, question: { options: [] } });
    await a.channel.stop();
    const b = setup(a.dir);
    await until(() => b.api.of('getUpdates').length > 0);
    expect(await b.channel.closeNotification(r.ok ? r.refs! : [], '↩️ Withdrawn: the session no longer needs an answer.')).toBe(true);
    expect(b.api.of('editMessageText')[0]!.params.text).toBe('🔔 release: Question for you\n\nPublish 0.3.0?\n\n↩️ Withdrawn: the session no longer needs an answer.');
  });

  it('without the remembered text (an older question) only the buttons go; a failed edit is retried later', async () => {
    const { api, channel } = setup();
    await until(() => api.of('getUpdates').length > 0);
    expect(await channel.closeNotification([`telegram:${USER}:42`], '✅ done')).toBe(true);
    expect(api.of('editMessageText')).toEqual([]);
    expect(api.of('editMessageReplyMarkup').map((c) => c.params.message_id)).toEqual([42]);

    const r = await channel.notify({ ...question, question: { options: ['yes'] } });
    api.failMethods.add('editMessageText');
    expect(await channel.closeNotification(r.ok ? r.refs! : [], '✅ done')).toBe(false);
    api.failMethods.delete('editMessageText');
    expect(await channel.closeNotification(r.ok ? r.refs! : [], '✅ done')).toBe(true);
  });

  it('closedQuestionText replaces the hint, else appends; a long note is shortened; null only when nothing fits', () => {
    expect(closedQuestionText('Q?\n\nTo answer here: swipe this message (or long-press, Reply) and write your answer.\n\nhttps://x/#s', '✅ ok')).toBe('Q?\n\n✅ ok\n\nhttps://x/#s');
    expect(closedQuestionText('Q?', '✅ ok')).toBe('Q?\n\n✅ ok');
    const long = closedQuestionText('x'.repeat(3900), `✅ Answered in the session: ${'y'.repeat(300)}`)!;
    expect(long.length).toBe(TELEGRAM_TEXT_LIMIT);
    expect(long.startsWith(`${'x'.repeat(3900)}\n\n✅ Answered in the session: y`)).toBe(true);
    expect(long.endsWith('y...')).toBe(true);
    expect(closedQuestionText('x'.repeat(3990), '✅ ok, answered elsewhere at length')).toBeNull();
  });

  it('"message is not modified" counts as done', async () => {
    const notModified = (f: TelegramFetch): TelegramFetch => async (url, init) =>
      url.endsWith('/editMessageText') ? { status: 400, json: async () => ({ ok: false, description: 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same' }) } : f(url, init);
    const { api, channel } = setup(pairedDir(), notModified);
    await until(() => api.of('getUpdates').length > 0);
    const r = await channel.notify({ ...question, question: { options: ['yes'] } });
    expect(await channel.closeNotification(r.ok ? r.refs! : [], '✅ done')).toBe(true);
  });

  it(`remembers at most ${MAX_REMEMBERED_QUESTIONS} questions, the oldest going first`, async () => {
    const { api, channel, dir } = setup();
    await until(() => api.of('getUpdates').length > 0);
    const refs: string[] = [];
    for (let i = 0; i <= MAX_REMEMBERED_QUESTIONS; i++) {
      const r = await channel.notify({ ...question, question: { options: [] } });
      refs.push(r.ok ? r.refs![0]! : '');
    }
    const stored = JSON.parse(fs.readFileSync(path.join(dir, TELEGRAM_QUESTIONS_FILE), 'utf8'));
    expect(Object.keys(stored).length).toBe(MAX_REMEMBERED_QUESTIONS);
    expect(stored).not.toHaveProperty(refs[0]!);
    expect(stored).toHaveProperty(refs.at(-1)!);
  });

  it('a question answered by a Telegram reply is forgotten', async () => {
    const { api, channel, dir } = setup();
    await until(() => api.of('getUpdates').length > 0);
    const r = await channel.notify({ ...question, question: { options: [] } });
    api.message(USER, 'yes', { replyTo: 1 });
    await until(() => sentTexts(api).includes('answered'));
    expect(JSON.parse(fs.readFileSync(path.join(dir, TELEGRAM_QUESTIONS_FILE), 'utf8'))).not.toHaveProperty((r.ok ? r.refs! : [])[0]!);
  });
});
