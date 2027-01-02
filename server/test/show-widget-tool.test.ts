import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.js';
import { composeServerAgentParts } from '../src/session-pool.js';
import { MAX_WIDGET_BYTES, WILL_NOT_WORK, createShowWidgetTool } from '../src/show-widget-tool.js';
import { WILL_NOT_WORK as THEIRS, ShowWidgetTwin } from '../../extension/src/show-widget-twin.ts';

const ours = createShowWidgetTool() as any;
const twins = new ShowWidgetTwin(async () => ({ ok: true, result: { enabled: true } }), () => {}).tool() as any;

// The terminal's copy is a package of its own and cannot import ours.
it('is the same tool in a terminal, where it waits for the server to say yes', () => {
  const { execute: _, ...a } = ours;
  const { execute: __, defaultActive, ...b } = twins;
  expect(b).toEqual(a);
  expect(defaultActive).toBe(false);
  expect(THEIRS.map(String)).toEqual(WILL_NOT_WORK.map(String));
});

describe.each([
  ['a server session', ours, 'is in the chat.'],
  ['a terminal', twins, 'is in the chat of this session in the wherever web app; the terminal shows only the call.'],
])('show_widget in %s', (_, tool, where) => {
  const call = async (params: unknown): Promise<string> => (await tool.execute('id', params)).content[0].text;

  it('accepts a widget, up to the limit in bytes', async () => {
    expect(await call({ name: ' Chart ', html: '<p>x</p>' })).toBe(`The widget "Chart" ${where}`);
    expect(await call({ name: 'x', html: 'é'.repeat(MAX_WIDGET_BYTES / 2) })).toContain('in the chat');
  });

  // Thrown, or pi would call the refusal a success and the card would run it.
  it.each([
    ['no name', { html: 'x' }, /name/],
    ['a blank name', { name: ' ', html: 'x' }, /name/],
    ['a long name', { name: 'x'.repeat(81), html: 'x' }, /80/],
    ['no html', { name: 'x' }, /empty/],
    ['blank html', { name: 'x', html: ' \n' }, /empty/],
    ['too much html', { name: 'x', html: 'é'.repeat(MAX_WIDGET_BYTES / 2 + 1) }, /limit/],
  ])('refuses %s', async (_, params, why) => {
    await expect(call(params)).rejects.toThrow(why);
  });

  it.each([
    '<script defer src="https://cdn.example/x.js"></script>',
    '<link rel="stylesheet" href="x.css">',
    '<iframe srcdoc="x"></iframe>',
    '<img alt="" src="https://example.com/a.png">',
    '<script>fetch("/x")</script>',
    '<script>new WebSocket("wss://x")</script>',
    '<script>document.write("x")</script>',
    '<script>localStorage.x=1</script>',
    '<script>if(confirm("Sure?"))x()</script>',
    '<a href="javascript:next()">next</a>',
    '<a class="x" href="https://example.com">more</a>',
  ])('tells the agent that this will not work: %s', async (html) => {
    expect(await call({ name: 'x', html })).toMatch(/will probably not work.*\n- /);
  });

  it('says nothing about a page that is fine', async () => {
    const html = '<style>a{}</style><img src="data:image/png;base64,AA"><svg></svg><script>const linked=1;prefetch(2);dialog.confirm();function prompt(){}</script><a href="#top">up</a><a href="javascript:void(0)" onclick="next()">next</a>';
    expect(await call({ name: 'x', html })).toBe(`The widget "x" ${where}`);
  });
});

describe('widgets.enabled', () => {
  let harness: Harness;
  let own = '';
  const dir = process.env.WHEREVER_CONFIG_DIR;
  const compose = () =>
    composeServerAgentParts({
      cwd: '/x',
      conversationExtension: { name: 'c', factory: () => {} },
      extraExtensionFactories: [],
      assistant: undefined,
      caller: () => ({ sessionId: 's', cwd: '/x' }),
    }).customTools.map((t) => t.name);

  beforeAll(async () => {
    harness = await startHarness();
    own = path.join(path.dirname(harness.agentDir), 'wherever-config');
  }, 40_000);
  afterEach(() => {
    if (dir === undefined) delete process.env.WHEREVER_CONFIG_DIR;
    else process.env.WHEREVER_CONFIG_DIR = dir;
  });
  afterAll(() => harness?.cleanup());

  it.each([
    ['{}', false],
    ['{"widgets":{"enabled":"true"}}', false],
    ['{"widgets":{"enabled":false}}', false],
    ['{"widgets":{"enabled":true}}', true],
  ])('%s: tool, GET /config and what the model is offered agree', async (config, on) => {
    fs.writeFileSync(path.join(own, 'config.json'), config);
    process.env.WHEREVER_CONFIG_DIR = own;
    expect(compose()).toEqual(on ? ['attach_file', 'say', 'show_widget'] : ['attach_file', 'say']);

    const answer = (await (await fetch(`http://127.0.0.1:${harness.port}/config`)).json()) as object;
    expect('widgets' in answer).toBe(on);

    const before = harness.fake.requests().length;
    const client = await harness.connect();
    await client.waitForType('connected');
    client.send({ type: 'session_new', cwd: fs.mkdtempSync(path.join(harness.workspace, 'w-')) });
    const session: any = await client.waitForType('session_created');
    client.send({ type: 'message', message: 'hi', sessionId: session.sessionId });
    await client.waitForType('agent_end');
    const request = harness.fake.requests()[before]!;
    expect(JSON.stringify(request).includes('show_widget')).toBe(on);
  }, 30_000);
});
