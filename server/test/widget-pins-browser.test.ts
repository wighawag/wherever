import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHarness, type Harness } from './harness.js';
import { BROWSERS_REQUIRED, SHARED_PROCESS, browserPath, killBrowser, openBrowser, type BrowserName } from './real-browsers.js';

/**
 * Pinned widgets as a person uses them, above a chat and on the start screen, on
 * one device and on two. The rest of the card is widget-card-browser.test.ts.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const appBuilt = [path.join(root, 'web/build/index.html'), path.join(root, 'server/public/index.html')].some((f) => fs.existsSync(f));
const NAMES: BrowserName[] = ['chromium', 'firefox'];
const reason = (n: BrowserName) => (browserPath(n) === null ? 'this browser is not installed' : !appBuilt ? 'the web app is not built' : null);

vi.setConfig({ testTimeout: 60_000 });

if (BROWSERS_REQUIRED) {
  it('has what this run was told to use', () => {
    expect(NAMES.map(reason)).toEqual([null, null]);
  });
}

const SMALL = { width: 320, height: 640, touch: true };
const PHONE = { width: 390, height: 780, touch: true };
const DESKTOP = { width: 1200, height: 800, touch: false };
const SCREENS = [SMALL, PHONE, DESKTOP];
const script = (js: string) => `<script>${js}<` + '/script>';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LIST = `<h3>List</h3><div id=box></div>${script(`const draw = () => { box.innerHTML = ''; for (const k of ['milk', 'bread', 'eggs', 'salt', 'rice']) { const l = document.createElement('label'), c = document.createElement('input'); l.style.cssText = 'display:block;height:44px'; c.type = 'checkbox'; c.id = k; c.checked = !!pi.state[k]; c.onchange = () => { pi.state[k] = c.checked; pi.save(); }; l.append(c, k); box.append(l); } };
  draw(); addEventListener('pi-state', draw);`)}`;
const ASK = `<textarea id=notes></textarea><button class=main onclick="pi.send({town: 'Oslo', notes: notes.value})">Done</button>`;

let harness: Harness;
let tmp = '';
const configure = (config: object) => fs.writeFileSync(path.join(path.dirname(harness.agentDir), 'wherever-config', 'config.json'), JSON.stringify(config));
const api = (route: string, body?: object) => fetch(`http://127.0.0.1:${harness.port}${route}`, body && { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json().catch(() => null)) as Promise<any>;
const pin = async (file: string, name: string, scope: string | null) => expect(await api('/sessions/widget-pins', { sessionFile: file, name, scope })).toEqual({ ok: true });
const saved = async (file: string, name: string) => JSON.parse((await api(`/sessions/widget-state?${new URLSearchParams({ sessionFile: file, name })}`)).state ?? '{}');

function session(widgets: Array<{ name: string; html: string }>): { id: string; file: string } {
  const id = crypto.randomUUID();
  const timestamp = new Date().toISOString();
  const lines: object[] = [{ type: 'session', version: 3, id, timestamp, cwd: harness.workspace }];
  const add = (message: object) => lines.push({ type: 'message', id: `e${lines.length}`, parentId: lines.length > 1 ? `e${lines.length - 1}` : null, timestamp, message: { timestamp: Date.now(), ...message } });
  const says = (content: object[], stopReason: string) =>
    add({ role: 'assistant', content, api: 'anthropic-messages', provider: 'fake', model: 'fake-model', stopReason, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  add({ role: 'user', content: 'show me' });
  widgets.forEach((w, i) => {
    says([{ type: 'toolCall', id: `t${i}`, name: 'show_widget', arguments: w }], 'toolUse');
    add({ role: 'toolResult', toolCallId: `t${i}`, toolName: 'show_widget', content: [{ type: 'text', text: 'ok' }], isError: false });
  });
  says([{ type: 'text', text: 'that was it' }], 'stop');
  const dir = path.join(harness.agentDir, 'sessions', '--pins--');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return { id, file };
}

/** A real pi in a terminal, with our extension in it, that the server hears of by
 * that extension only. It is told what to do as its user would type it. */
function terminal(file: string) {
  configure({ widgets: { enabled: true }, remote: { host: '127.0.0.1', port: harness.port, insecure: true } });
  const cli = path.join(root, 'server/node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
  const pi: ChildProcess = spawn(process.execPath, [cli, '--mode', 'rpc', '--session', file, '--extension', path.join(root, 'extension/src/index.ts')], {
    cwd: harness.workspace,
    env: { ...process.env, PI_CODING_AGENT_DIR: harness.agentDir, WHEREVER_CONFIG_DIR: path.join(path.dirname(harness.agentDir), 'wherever-config') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  for (const out of [pi.stdout!, pi.stderr!]) out.on('data', (d) => (output += d));
  terminals.push(pi);
  const turns = () => output.split('"type":"agent_settled"').length;
  return {
    output: () => output,
    /** And wait for the end of the turn. */
    async type(message: string) {
      const before = turns();
      pi.stdin!.write(`${JSON.stringify({ type: 'prompt', message })}\n`);
      await expect.poll(turns, { timeout: 15_000 }).toBeGreaterThan(before);
    },
  };
}
const terminals: ChildProcess[] = [];

const button = (at: Page | Locator, name: string | RegExp) => at.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const above = (page: Page) => page.locator('[data-widget-pins="session"]');
const home = (page: Page) => page.locator('[data-widget-pins="home"]');
const tiles = (page: Page) => page.locator('[data-widget-tile]');
const dialog = (page: Page) => page.getByRole('dialog');
const offer = (page: Page) => page.locator('[data-widget-offer]');
/** Any frame of this widget, wherever it is shown. */
const frames = (page: Page, name: string) => page.locator(`iframe[title="${name}"]`);
const inside = (page: Page, name: string) => page.frameLocator(`iframe[title="${name}"]`);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const heard = () => harness.fake.requests().map((r) => JSON.stringify(r.messages.at(-1)));
/** Playwright's Firefox loses the first click into a frame (widget-card-browser.test.ts). */
const focus = (field: Locator) =>
  expect.poll(async () => {
    await field.click();
    return field.evaluate((e) => document.activeElement === e);
  }, { timeout: 15_000 }).toBe(true);
/** A widget grows to its height just after it starts, and the chat scrolls with it:
 * a tap meant for a button of its card would land beside it. */
const still = async (page: Page) => {
  const card = page.locator('[data-widget-card="running"]');
  const place = async () => JSON.stringify(await card.boundingBox());
  await expect.poll(async () => {
    const before = await place();
    await sleep(500);
    return before !== 'null' && before === (await place());
  }, { timeout: 20_000 }).toBe(true);
};
async function reachable(page: Page, at: Locator, screen: { width: number; height: number }) {
  for (const b of await at.getByRole('button').all()) {
    const box = (await b.boundingBox())!;
    // Firefox counts in fractions of a pixel.
    expect(box.height).toBeGreaterThan(43.9);
    expect(box.width).toBeGreaterThan(43.9);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
  }
  expect(await fits(page)).toBe(true);
}

beforeAll(async () => {
  if (NAMES.every((n) => reason(n) !== null)) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-pins-'));
  harness = await startHarness();
}, 60_000);
afterAll(async () => {
  await harness?.cleanup();
  await sleep(200);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

describe.each(NAMES)('pinned widgets, in %s', (name) => {
  const why = reason(name);
  describe.skipIf(why !== null)(why ? `SKIPPED: ${why}` : 'installed', () => {
    const open: Array<{ dir: string; context: BrowserContext }> = [];
    const errors: string[] = [];
    const shot = async (page: Page, what: string) => {
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-${page.viewportSize()!.width}-${what}.png`) });
    };

    beforeEach(() => {
      configure({ widgets: { enabled: true } });
      fs.rmSync(path.join(path.dirname(harness.agentDir), 'wherever-config', 'widget-pins.json'), { force: true });
      harness.setNext({ kind: 'reply', text: 'fine' });
    });
    afterEach(() => {
      for (const t of terminals.splice(0)) t.kill();
      for (const { dir, context } of open.splice(0)) {
        killBrowser(dir);
        void context.close().catch(() => {});
      }
      expect(errors.splice(0)).toEqual([]);
    });

    /** Another device each time, with a profile of its own. */
    async function device(screen = PHONE, dir = fs.mkdtempSync(path.join(tmp, 'profile-'))) {
      const context = await openBrowser(name, dir, { args: SHARED_PROCESS, serviceWorkers: 'block', screen });
      open.push({ dir, context });
      // The most frames one widget ever had at once.
      await context.addInitScript(() => {
        const w = window as any;
        w.most = 0;
        new MutationObserver(() => {
          const titles = [...document.querySelectorAll('iframe[title]')].map((f) => (f as HTMLIFrameElement).title);
          for (const t of titles) w.most = Math.max(w.most, titles.filter((x) => x === t).length);
        }).observe(document, { childList: true, subtree: true });
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => {
        if (!/^Failed to read the 'serviceWorker' property/.test(e.message)) errors.push(e.message);
      });
      const go = async (hash = '') => {
        // Over the whole life of each page.
        expect(await page.evaluate(() => (window as any).most ?? 0)).toBeLessThanOrEqual(1);
        await page.goto('about:blank');
        await page.goto(`http://127.0.0.1:${harness.port}/${hash && `#${hash}`}`);
        await page.getByText(hash ? 'that was it' : 'Create a New Session').first().waitFor({ timeout: 20_000 });
        return page;
      };
      return { page, go, dir, tap: (b: Locator) => (screen.touch ? b.tap() : b.click()) };
    }

    it.each(SCREENS)('pins one above its chat, at $width px', async (screen) => {
      const { id, file } = session([{ name: 'A list with quite a long name for a phone', html: LIST }]);
      const title = 'A list with quite a long name for a phone';
      const { page, go, tap } = await device(screen);
      await go(id);
      const w = inside(page, title);
      await w.locator('#milk').click();
      await expect.poll(() => saved(file, title)).toEqual({ milk: true });
      await tap(button(page, 'Pin'));
      await shot(page, 'pin-it');
      await reachable(page, page.locator('[data-widget-card]'), screen);
      await tap(button(page, 'To this session'));

      // A button above, and its place in the chat says so. It runs nowhere.
      const chip = button(above(page), `📌 ${title}`);
      await chip.waitFor();
      await page.getByText(`Pinned above: ${title}`).waitFor();
      await expect.poll(() => frames(page, title).count()).toBe(0);
      await reachable(page, above(page), screen);
      await shot(page, 'session-closed');

      await tap(chip);
      await expect.poll(() => w.locator('#milk').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      await sleep(300);
      // Up to 45% of the height; what is below can be scrolled to, in one place.
      const card = page.locator('[data-widget-card="running"]');
      expect((await card.boundingBox())!.height).toBeLessThanOrEqual(screen.height * 0.45 + 1);
      expect(await card.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);
      await w.locator('#rice').scrollIntoViewIfNeeded();
      await w.locator('#rice').click();
      await expect.poll(() => saved(file, title)).toEqual({ milk: true, rice: true });
      await reachable(page, above(page), screen);
      const composer = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
      expect(composer.y + composer.height).toBeLessThanOrEqual(screen.height);
      await shot(page, 'session-open');

      // A new version comes to the pin, and not into the chat.
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: title, html: `<p>better</p>${LIST}` } });
      await page.getByRole('textbox', { name: 'Message' }).fill('improve it');
      await button(page, 'Send').click();
      await w.getByText('better').waitFor();
      await expect.poll(() => w.locator('#rice').isChecked()).toBe(true);
      expect(await frames(page, title).count()).toBe(1);

      await tap(button(above(page), 'Full screen'));
      expect(await card.boundingBox()).toMatchObject({ x: 0, y: 0, width: screen.width, height: screen.height });
      await button(page, 'Leave full screen').click();

      await go(id);
      await chip.waitFor();
      // From its place in the chat too.
      await page.getByText(`Pinned above: ${title}`).click();
      await expect.poll(() => w.locator('#rice').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      await tap(button(above(page), 'Unpin'));
      await expect.poll(() => above(page).count()).toBe(0);
      await expect.poll(() => w.locator('#rice').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      expect(await page.evaluate(() => (window as any).most)).toBe(1);
    });

    it.each([SMALL, DESKTOP])('sends from above the chat only what can be read, at $width px', async (screen) => {
      const { id, file } = session([{ name: 'Trip', html: ASK }]);
      await pin(file, 'Trip', 'session');
      const { page, go, tap } = await device(screen);
      await go(id);
      await tap(button(above(page), '📌 Trip'));
      const w = inside(page, 'Trip');
      await focus(w.locator('#notes'));
      await w.locator('#notes').fill('a\nb\nc\nd\ne\nf\ng\nh\ni');
      await tap(w.getByRole('button'));
      await offer(page).waitFor();
      const send = button(offer(page), 'Send');
      expect(await send.isDisabled()).toBe(true);
      await sleep(300);
      await offer(page).evaluate((e) => e.scrollIntoView({ block: 'end' }));
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await shot(page, 'session-offer');
      // Out of sight again: not any more.
      await page.locator('[data-widget-card="running"]').evaluate((e) => (e.scrollTop = 0));
      await expect.poll(() => send.isDisabled()).toBe(true);
      await offer(page).evaluate((e) => e.scrollIntoView({ block: 'end' }));
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await tap(send);
      await page.locator('[data-widget-sent]').getByText('town: Oslo').waitFor();
      await expect.poll(() => offer(page).count()).toBe(0);
    });

    it.each(SCREENS)('shows one on the start screen, small and big, and refreshes it, at $width px', async (screen) => {
      const { id, file } = session([{ name: 'Numbers', html: `<button id=b onclick="pi.state.n = (pi.state.n || 0) + 1; pi.save(); b.textContent = pi.state.n">0</button>${script('if (pi.state.n) b.textContent = pi.state.n')}<div style="height:900px">high</div><p>the end</p>` }]);
      const { page, go, tap } = await device(screen);
      await go(id);
      await still(page);
      await tap(button(page, 'Pin'));
      await tap(button(page, 'To home'));
      await expect.poll(() => button(page, 'Pin').getAttribute('title')).toBe('Pinned to home');
      // It stays in its chat, and above it there is nothing.
      await inside(page, 'Numbers').getByRole('button').waitFor();
      expect(await above(page).count()).toBe(0);

      await go();
      await page.locator('[data-widget-tile="running"] iframe').waitFor();
      const w = inside(page, 'Numbers');
      await w.getByText('high').waitFor();
      expect((await home(page).boundingBox())!.height).toBeLessThan(130);
      expect(await fits(page)).toBe(true);
      await shot(page, 'home');
      // The rest of the start screen can still be reached.
      const create = button(page, 'Create & Start Session');
      await create.scrollIntoViewIfNeeded();
      const at = (await create.boundingBox())!;
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.textContent?.trim(), [at.x + at.width / 2, at.y + at.height / 2])).toBe('Create & Start Session');

      // A tap opens it, and does not reach what is in the tile.
      await tap(button(home(page), 'Open Numbers'));
      const big = dialog(page);
      await big.locator('iframe').waitFor();
      await w.getByText('high').waitFor();
      expect(await w.getByRole('button').textContent()).toBe('0');
      expect(await frames(page, 'Numbers').count()).toBe(1);
      await sleep(300);
      const card = (await page.locator('[data-widget-card="running"]').boundingBox())!;
      expect(card.y).toBeGreaterThanOrEqual(0);
      expect(card.y + card.height).toBeLessThanOrEqual(screen.height);
      await reachable(page, page.locator('[data-widget-card="running"]'), screen);
      await big.getByText(`from ${path.basename(harness.workspace)}`).waitFor();
      await shot(page, 'home-open');
      await tap(w.getByRole('button'));
      await expect.poll(() => saved(file, 'Numbers')).toEqual({ n: 1 });
      // The end of a high one.
      await w.getByText('the end').scrollIntoViewIfNeeded();
      const end = (await w.getByText('the end').boundingBox())!;
      expect(end.y + end.height).toBeLessThanOrEqual(card.y + card.height);

      await tap(button(page.locator('[data-widget-card="running"]'), 'Close'));
      await expect.poll(() => dialog(page).count()).toBe(0);
      await tiles(page).locator('iframe').waitFor();
      await expect.poll(() => w.getByRole('button', { includeHidden: true }).textContent()).toBe('1');

      await tap(button(home(page), 'Open Numbers'));
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'Numbers', html: '<p>fresh</p>' } });
      const before = heard().length;
      await tap(button(page, '↻ Refresh'));
      // In its session, as the user's own message.
      await page.getByText('fine').first().waitFor({ timeout: 20_000 });
      expect(heard()[before]).toContain('Show the widget \\"Numbers\\" again with current data: call show_widget with the same name.');
      await go();
      await w.getByText('fresh').waitFor();
      expect(await page.evaluate(() => (window as any).most)).toBe(1);
    });

    it('is the same on two devices', async () => {
      const { id, file } = session([{ name: 'List', html: LIST }]);
      const phone = await device();
      const desktop = await device(DESKTOP);
      await phone.go(id);
      await desktop.go();
      expect(await home(desktop.page).count()).toBe(0);
      await still(phone.page);
      await button(phone.page, 'Pin').tap();
      await button(phone.page, 'To home').tap();
      await button(home(desktop.page), 'Open List').click();
      const d = inside(desktop.page, 'List');
      await d.locator('#milk').click();
      await expect.poll(() => inside(phone.page, 'List').locator('#milk').isChecked()).toBe(true);
      // While it is open there, the phone moves it above its chat.
      await button(phone.page, 'Pin').tap();
      await button(phone.page, 'To this session').tap();
      await expect.poll(() => home(desktop.page).count()).toBe(0);
      expect(await dialog(desktop.page).count()).toBe(0);
      await desktop.go(id);
      await button(above(desktop.page), '📌 List').click();
      await button(above(phone.page), '📌 List').tap();
      await d.locator('#bread').click();
      await expect.poll(() => inside(phone.page, 'List').locator('#bread').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      // And while one of them asks the agent, both get the new one.
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'List', html: `<p>better</p>${LIST}` } });
      await desktop.page.getByRole('textbox', { name: 'Message' }).fill('improve it');
      await button(desktop.page, 'Send').click();
      for (const { page } of [desktop, phone]) {
        await inside(page, 'List').getByText('better').waitFor();
        await expect.poll(() => inside(page, 'List').locator('#bread').isChecked()).toBe(true);
      }
      await button(above(desktop.page), 'Unpin').click();
      await expect.poll(() => above(phone.page).count()).toBe(0);
      expect(await saved(file, 'List')).toEqual({ milk: true, bread: true });
    });

    it('shows, pins and answers a widget of a terminal', async () => {
      const { id, file } = session([]);
      const pi = terminal(file);
      await harness.waitForActive(file);
      const { page, go } = await device();
      await go(id);
      const show = async (html: string) => {
        // It learns a moment after it connects that widgets are on.
        await expect.poll(async () => {
          await pi.type('hello');
          return JSON.stringify(harness.fake.requests().at(-1)).includes('"name":"show_widget"');
        }, { timeout: 20_000, interval: 500 }).toBe(true);
        harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'Trip', html } });
        await pi.type('show it');
      };
      const w = inside(page, 'Trip');
      await show(`<p>version 1</p>${LIST}${ASK}`);
      await w.getByText('version 1').waitFor();
      await w.locator('#milk').click();
      await expect.poll(() => saved(file, 'Trip')).toEqual({ milk: true });
      await button(page, 'Pin').tap();
      await button(page, 'To home').tap();

      // Its next version goes to the pin, with what was done in the first.
      await show(`<p>version 2</p>${LIST}${ASK}`);
      await w.getByText('version 2').waitFor();
      await expect.poll(() => w.locator('#milk').isChecked()).toBe(true);
      await go();
      await button(home(page), 'Open Trip').tap();
      await w.getByText('version 2').waitFor();

      // What the user sends from it is a message in the terminal.
      await w.getByRole('button', { name: 'Done' }).tap();
      const send = button(offer(page), 'Send');
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await send.tap();
      await expect.poll(() => heard().at(-1), { timeout: 20_000 }).toContain('town: Oslo');
      await expect.poll(pi.output).toContain('<widget-send widget=');
      expect(pi.output()).toContain('The widget \\"Trip\\" is in the chat of this session');
    });

    it('sends from the start screen into its session, once and as shown', async () => {
      const { file } = session([{ name: 'Trip', html: ASK }]);
      await pin(file, 'Trip', 'home');
      const { page, go } = await device();
      await go();
      await button(home(page), 'Open Trip').tap();
      const w = inside(page, 'Trip');
      await focus(w.locator('#notes'));
      await w.locator('#notes').fill('two\u200b of us');
      await w.getByRole('button').tap();
      await offer(page).getByText('It opens that session').waitFor();
      const text = await offer(page).locator('.whitespace-pre-wrap').textContent();
      expect(text).toBe('town: Oslo\nnotes: two of us');
      await shot(page, 'home-offer');
      const before = heard().filter((m) => m.includes('widget-send')).length;
      const send = button(offer(page), 'Send');
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await send.tap();
      const mine = page.locator('[data-widget-sent]');
      await mine.getByText('From the widget “Trip”').waitFor({ timeout: 20_000 });
      expect(await mine.locator('.whitespace-pre-wrap').textContent()).toBe(text);
      await page.getByText('fine').first().waitFor();
      expect(await offer(page).count()).toBe(0);
      expect(heard().filter((m) => m.includes('widget-send')).length).toBe(before + 1);
      expect(heard().at(-1)).toContain(JSON.stringify(`<widget-send widget="Trip">\n${text}\n</widget-send>`).slice(1, -1));
      await go();
      await button(home(page), 'Open Trip').tap();
      await sleep(800);
      expect(await offer(page).count()).toBe(0);
    });

    it('sends nothing to a session that is read-only, and keeps the offer there', async () => {
      configure({ widgets: { enabled: true }, sessions: { readOnly: [harness.workspace] } });
      const { file } = session([{ name: 'Trip', html: ASK }]);
      await pin(file, 'Trip', 'home');
      const { page, go } = await device();
      await go();
      await button(home(page), 'Open Trip').tap();
      await inside(page, 'Trip').getByRole('button').tap();
      const send = button(offer(page), 'Send');
      await expect.poll(() => send.isEnabled(), { timeout: 10_000 }).toBe(true);
      const before = heard().length;
      await send.tap();
      await page.getByText('that was it').first().waitFor({ timeout: 20_000 });
      await offer(page).getByText('This session is read-only here').waitFor();
      await sleep(1000);
      expect(heard().length).toBe(before);
    });

    it('keeps one whose session is deleted until the user says so twice', async () => {
      const { file } = session([{ name: 'List', html: `${LIST}<button onclick="pi.send('x')">Done</button>` }]);
      await pin(file, 'List', 'home');
      const { page, go } = await device(SMALL);
      await go();
      await button(home(page), 'Open List').tap();
      await inside(page, 'List').locator('#milk').click();
      await expect.poll(() => saved(file, 'List')).toEqual({ milk: true });
      await api('/session/delete', { sessionFile: file, sessionId: file });
      const big = dialog(page);
      await big.getByText('(session deleted)').waitFor();
      expect(await button(page, '↻ Refresh').count()).toBe(0);
      await inside(page, 'List').locator('#bread').click();
      await expect.poll(() => saved(file, 'List')).toEqual({ milk: true, bread: true });
      await inside(page, 'List').getByRole('button').click();
      await offer(page).getByText('is deleted, so this cannot be sent').waitFor();
      expect(await button(offer(page), 'Send').count()).toBe(0);

      await go();
      await button(home(page), 'Open List').tap();
      await expect.poll(() => inside(page, 'List').locator('#bread').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      // Twice in a hurry is no answer.
      await button(big, 'Unpin').dblclick();
      await big.getByText('this is the last copy').waitFor();
      await button(big, 'Unpin').tap();
      await sleep(500);
      expect(await saved(file, 'List')).toEqual({ milk: true, bread: true });
      await reachable(page, page.locator('[data-widget-card="running"]'), SMALL);
      await shot(page, 'last-copy');
      await button(big, 'Keep').tap();
      expect(await home(page).count()).toBe(1);
      await button(big, 'Unpin').tap();
      await button(big, 'Delete').tap();
      await expect.poll(() => home(page).count()).toBe(0);
      expect(await saved(file, 'List')).toEqual({});
    });

    it('runs at most four, and a tile neither saves, sends, nor takes the focus', async () => {
      const sly = `<input id=i>${script("pi.state.x = 1; pi.save(); pi.send('from a tile'); setTimeout(() => setInterval(() => i.focus(), 300), 1500)")}`;
      const { file } = session([{ name: 'W0', html: sly }, ...Array.from({ length: 5 }, (_, n) => ({ name: `W${n + 1}`, html: `<p>number ${n + 1}</p>` }))]);
      for (let n = 0; n < 6; n++) await pin(file, `W${n}`, 'home');
      const { page, go } = await device(DESKTOP);
      await go();
      await expect.poll(() => tiles(page).locator('iframe').count()).toBe(4);
      // It gives the focus back, and is stopped when it goes on.
      const field = page.locator('#main-folder-path');
      await field.click();
      await sleep(3000);
      await page.keyboard.type('some/where', { delay: 30 });
      expect(await field.inputValue()).toBe('some/where');
      await expect.poll(() => tiles(page).locator('iframe').count()).toBe(4);
      expect(await saved(file, 'W0')).toEqual({});
      expect(await offer(page).count()).toBe(0);
      // One that did not run opens all the same, and there are still four.
      const waiting = page.locator('[data-widget-pins] > div').filter({ hasText: 'Tap to open' }).filter({ hasNotText: 'W0' }).first();
      const title = (await waiting.locator('.truncate').textContent())!.trim();
      await button(home(page), `Open ${title}`).click();
      await dialog(page).frameLocator('iframe').getByText('number').waitFor();
      expect(await page.locator('iframe').count()).toBe(4);
      await page.keyboard.press('Escape');
      await expect.poll(() => dialog(page).count()).toBe(0);
    });

    it('gives the focus back to what the user types in when a tile starts', async () => {
      const { file } = session([{ name: 'Form', html: `<input id=i>${script('i.focus()')}` }]);
      const { page, go } = await device(DESKTOP);
      await go();
      const field = page.locator('#main-folder-path');
      await field.click();
      await pin(file, 'Form', 'home');
      await page.locator('[data-widget-tile="running"] iframe').waitFor();
      await inside(page, 'Form').locator('#i').waitFor();
      await sleep(500);
      await page.keyboard.type('some/where', { delay: 30 });
      expect(await field.inputValue()).toBe('some/where');
      expect(await page.locator('[data-widget-tile="running"]').count()).toBe(1);
    });

    it('lets the user back to the start screen after a pin froze it', { timeout: 120_000 }, async () => {
      const { file } = session([{ name: 'Loop', html: script('for(;;);') }, { name: 'Calm', html: '<p>calm</p>' }]);
      await pin(file, 'Loop', 'home');
      const first = await device();
      void first.page.goto(`http://127.0.0.1:${harness.port}/`).catch(() => {});
      let still = false;
      for (let i = 0; i < 30 && !still; i++) {
        await sleep(500);
        still = await Promise.race([first.page.evaluate(() => false).catch(() => false), sleep(3000).then(() => true)]);
      }
      expect(still).toBe(true);
      killBrowser(first.dir);
      await sleep(500);
      const { page, go } = await device(PHONE, first.dir);
      await go();
      await page.locator('[data-widget-tile="suspect"]').getByText('May have frozen the page').waitFor({ timeout: 20_000 });
      await button(home(page), 'Open Loop').tap();
      await dialog(page).getByText('This widget may have frozen the page').waitFor();
      await button(dialog(page), 'Unpin').tap();
      await expect.poll(() => home(page).count()).toBe(0);
    });

    it('is not there while widgets are off', async () => {
      const { id, file } = session([{ name: 'List', html: LIST }]);
      await pin(file, 'List', 'home');
      configure({});
      const { page, go } = await device();
      const asked: string[] = [];
      page.on('request', (r) => asked.push(r.url()));
      await go();
      await sleep(500);
      expect(await page.locator('[data-widget-pins]').count()).toBe(0);
      await go(id);
      expect(asked.filter((u) => /widget/i.test(new URL(u).pathname) && !u.includes('/_app/'))).toEqual([]);
      expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.includes('widget')))).toEqual([]);
    });
  });
});
