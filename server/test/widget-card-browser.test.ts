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
 * Widgets in the chat as a person uses them: the built web app, the real server,
 * a real browser, on a phone 320 and 390 px wide with touch and on a desktop.
 * What the frame can reach is widget-frames-browser.test.ts.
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

const PHONE = { width: 390, height: 780, touch: true };
const SCREENS = [{ width: 320, height: 640, touch: true }, PHONE, { width: 1200, height: 800, touch: false }];
const END = '<' + '/script>';
const script = (js: string) => `<script>${js}${END}`;
const FORM = '<h3>Trip</h3><form id=f><input id=town placeholder=Town><input name=nights placeholder=Nights><label><input type=checkbox name=x value=1> Car</label><select name=s><option>a<option>b</select><p id=echo></p><button class=main>Clear</button></form>' +
  script("town.oninput=()=>echo.textContent='to '+town.value;f.onsubmit=e=>{e.preventDefault();town.value=''}");
const small = (n: number, px = 60) => ({ name: `W${n}`, html: `<div style="height:${px}px">widget ${n}</div>` });

let harness: Harness;
let tmp = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const configure = (config: object) =>
  fs.writeFileSync(path.join(path.dirname(harness.agentDir), 'wherever-config', 'config.json'), JSON.stringify(config));

type Widget = { name: string; html: string };
/** A session on disk with these widgets in it, `filler` lines of text after each. */
function session(widgets: Widget[], opts: { sandboxed?: boolean; filler?: number; stopped?: Widget } = {}): { id: string; file: string } {
  const id = crypto.randomUUID();
  const at = new Date().toISOString();
  const lines: any[] = [{ type: 'session', version: 3, id, timestamp: at, cwd: harness.workspace }];
  let parentId: string | null = null;
  const add = (e: any) => {
    const eid = `e${lines.length}`;
    lines.push({ ...e, id: eid, parentId, timestamp: at });
    parentId = eid;
  };
  const says = (content: object[], stopReason: string) =>
    add({
      type: 'message',
      message: { role: 'assistant', content, api: 'anthropic-messages', provider: 'fake', model: 'fake-model', stopReason, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() },
    });
  if (opts.sandboxed) add({ type: 'custom', customType: 'wherever:sandbox', data: {} });
  add({ type: 'message', message: { role: 'user', content: 'show me', timestamp: Date.now() } });
  widgets.forEach((w, i) => {
    says([{ type: 'toolCall', id: `t${i}`, name: 'show_widget', arguments: w }], 'toolUse');
    add({ type: 'message', message: { role: 'toolResult', toolCallId: `t${i}`, toolName: 'show_widget', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: Date.now() } });
    if (opts.filler) says([{ type: 'text', text: Array.from({ length: opts.filler }, (_, n) => `line ${n}`).join('\n\n') }], 'stop');
  });
  // What pi keeps of a call the user stopped: cut off, with no result.
  if (opts.stopped) says([{ type: 'toolCall', id: 'cut', name: 'show_widget', arguments: opts.stopped }], 'aborted');
  says([{ type: 'text', text: 'that was it' }], 'stop');
  const dir = path.join(harness.agentDir, 'sessions', '--widgets--');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { id, file };
}

const card = (page: Page, state?: string): Locator => page.locator(state ? `[data-widget-card="${state}"]` : '[data-widget-card]');
const frame = (page: Page, name: string) => page.frameLocator(`iframe[title="${name}"]`);
const frames = (page: Page) => page.locator('[data-widget-card] iframe');
/** While a field of the page has the focus, the first click of Playwright's Firefox
 * into any frame, on any page, gives it to the frame and not to the field. Text
 * typed then is lost. */
const focus = (field: Locator) =>
  expect.poll(async () => {
    await field.click();
    return field.evaluate((e) => document.activeElement === e);
  }, { timeout: 15_000 }).toBe(true);
const say = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
};
/** Drop the connection as a phone does; the app connects again by itself. */
const dropConnection = (page: Page) => page.evaluate(() => (window as any).sockets.splice(0).forEach((s: WebSocket) => s.close()));

beforeAll(async () => {
  if (NAMES.every((n) => reason(n) !== null)) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-card-'));
  harness = await startHarness();
}, 60_000);
afterAll(async () => {
  await harness?.cleanup();
  await sleep(200);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

describe.each(NAMES)('widgets in the chat, in %s', (name) => {
  const why = reason(name);
  describe.skipIf(why !== null)(why ? `SKIPPED: ${why}` : 'installed', () => {
    let context: BrowserContext;
    let dir = '';
    const errors: string[] = [];

    beforeEach(() => {
      configure({ widgets: { enabled: true } });
      harness.setNext({ kind: 'reply', text: 'fine' });
    });
    afterEach(async () => {
      killBrowser(dir);
      void context?.close().catch(() => {});
      // An error in wherever's own page, whatever the test was about.
      expect(errors.splice(0)).toEqual([]);
    });

    async function start(screen = PHONE, profile = fs.mkdtempSync(path.join(tmp, 'profile-'))) {
      dir = profile;
      context = await openBrowser(name, dir, { args: SHARED_PROCESS, serviceWorkers: 'block', screen });
      await context.addInitScript(() => {
        const Real = WebSocket;
        const w = window as any;
        w.sockets = [];
        w.WebSocket = class extends Real {
          constructor(...a: [string]) {
            super(...a);
            w.sockets.push(this);
          }
        };
      });
    }
    async function open(id: string, device = context): Promise<Page> {
      const page = await device.newPage();
      page.on('pageerror', (e) => {
        // Errors in a widget's frame come here too: those of the test, and one
        // that Playwright causes with its own script for `serviceWorkers: 'block'`.
        if (!/on purpose|^Failed to read the 'serviceWorker' property/.test(e.message)) errors.push(e.message);
      });
      await page.goto(`http://127.0.0.1:${harness.port}/#${id}`);
      await page.getByText('that was it').first().waitFor({ timeout: 20_000 });
      return page;
    }

    it.each(SCREENS)('shows a widget the agent makes, at $width px', async (screen) => {
      await start(screen);
      const { id } = session([]);
      const page = await open(id);
      const html = `<div style="height:300px">chart</div><button id=b onclick="b.textContent='tapped'">Tap me</button>`;
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'A chart with quite a long name for a phone', html } });
      await say(page, 'draw');
      const inside = frame(page, 'A chart with quite a long name for a phone');
      const button = inside.getByRole('button');
      await button.waitFor();
      if (screen.touch) await button.tap();
      else await button.click();
      await inside.getByText('tapped').waitFor();
      await page.getByText('fine').first().waitFor();

      // As high as what is in it, nothing cut off or scrolling inside.
      const doc = inside.locator('html');
      await expect.poll(() => doc.evaluate((d) => d.scrollHeight <= innerHeight && innerHeight - d.getBoundingClientRect().height < 3)).toBe(true);
      expect(await doc.evaluate((d) => d.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // The end of the chat stayed in sight as the widget grew.
      await expect.poll(() => page.getByText('fine').first().evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
      for (const b of await card(page).getByRole('button').all()) {
        const box = (await b.boundingBox())!;
        // Firefox counts in fractions of a pixel.
        expect(box.height).toBeGreaterThan(43.9);
        expect(box.width).toBeGreaterThan(43.9);
        expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
      }

      // Full screen and back, without starting again.
      await page.getByRole('button', { name: 'Full screen', exact: true }).click();
      expect(await card(page).boundingBox()).toMatchObject({ x: 0, y: 0, width: screen.width, height: screen.height });
      const leave = page.getByRole('button', { name: 'Leave full screen' });
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-${screen.width}-full.png`) });
      await leave.click();
      await sleep(500);
      await inside.getByText('tapped').waitFor();
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-${screen.width}-chat.png`) });
      await page.getByRole('button', { name: 'Code' }).click();
      await card(page).locator('pre').getByText('Tap me').waitFor();
      await page.getByRole('button', { name: 'Widget', exact: true }).click();
      await inside.getByText('tapped').waitFor();
    });

    it('keeps the frame through a reconnect, and what was typed through a reload and a new version', async () => {
      await start();
      const { id } = session([{ name: 'Trip', html: FORM }]);
      const page = await open(id);
      const f = frame(page, 'Trip');
      await f.locator('#town').pressSequentially('</script> Oslo');
      await f.locator('[name=nights]').pressSequentially('4');
      await f.locator('[name=x]').click();
      await f.locator('[name=s]').selectOption('b');
      await frames(page).evaluate((e) => ((e as any).same = true));

      // New ids for every message, the same frame.
      const before = await page.locator('[data-msg-id]').first().getAttribute('data-msg-id');
      await dropConnection(page);
      await expect.poll(() => page.locator('[data-msg-id]').first().getAttribute('data-msg-id'), { timeout: 20_000 }).not.toBe(before);
      expect(await frames(page).evaluate((e) => (e as any).same)).toBe(true);
      expect(await f.locator('#town').inputValue()).toBe('</script> Oslo');

      const filledIn = async () => {
        await expect.poll(() => f.locator('#town').inputValue().catch(() => ''), { timeout: 15_000 }).toBe('</script> Oslo');
        // Through the widget's own handler too.
        await f.getByText('to </script> Oslo').waitFor();
        expect(await f.locator('[name=nights]').inputValue()).toBe('4');
        expect(await f.locator('[name=x]').isChecked()).toBe(true);
      };
      await sleep(600);
      await page.reload();
      await filledIn();

      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'Trip', html: `<p>better</p>${FORM}` } });
      await say(page, 'improve it');
      await f.getByText('better').waitFor();
      await filledIn();

      // A field the widget emptied itself stays empty.
      await page.getByText('fine').first().waitFor();
      await f.getByRole('button', { name: 'Clear' }).click();
      expect(await f.locator('#town').inputValue()).toBe('');
      await sleep(800);
      await page.reload();
      await f.getByText('better').waitFor();
      await expect.poll(() => f.locator('[name=nights]').inputValue()).toBe('4');
      expect(await f.locator('#town').inputValue()).toBe('');
    });

    it('folds an older version to one line, which can be opened and closed', async () => {
      await start();
      const { id } = session([
        { name: 'Trip', html: '<p>first</p>' },
        { name: 'Trip', html: '<p>second</p>' },
      ]);
      const page = await open(id);
      await frame(page, 'Trip').getByText('second').waitFor();
      expect(await frames(page).count()).toBe(1);
      await card(page, 'older').getByRole('button', { name: 'Open' }).click();
      await expect.poll(() => frames(page).count()).toBe(2);
      await page.frameLocator('iframe[title="Trip"] >> nth=0').getByText('first').waitFor();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await expect.poll(() => frames(page).count()).toBe(1);
    });

    it('runs at most four, those in sight, and one that is asked for', async () => {
      await start({ width: 390, height: 1500, touch: true });
      const { id } = session(Array.from({ length: 28 }, (_, n) => small(n)));
      const page = await open(id);
      await expect.poll(() => frames(page).count(), { timeout: 15_000 }).toBe(4);
      await page.evaluate(() => {
        const w = window as any;
        w.most = 0;
        new MutationObserver(() => (w.most = Math.max(w.most, document.querySelectorAll('[data-widget-card] iframe').length))).observe(document.body, { childList: true, subtree: true });
      });
      // By name: which card is the first one waiting changes as others start.
      const waiting = card(page).filter({ hasText: 'Four widgets are running already.' }).first();
      const title = (await waiting.locator('span').first().textContent())!.trim();
      await card(page).filter({ has: page.getByText(title, { exact: true }) }).getByRole('button', { name: 'Run' }).click();
      await frame(page, title).getByText('widget').waitFor();
      expect(await frames(page).count()).toBe(4);

      // At the other end four of those in sight run (which ones is not promised),
      // and none of those left behind.
      await card(page).first().evaluate((e) => e.scrollIntoView());
      const inSight = () => frames(page).evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).filter((r) => r.bottom > 0 && r.top < innerHeight).length);
      await expect.poll(async () => [await frames(page).count(), await inSight()], { timeout: 10_000 }).toEqual([4, 4]);
      for (let i = 0; i < 28; i++) await card(page).nth(i).evaluate((e) => e.scrollIntoView());
      await expect.poll(() => frames(page).count()).toBe(4);
      expect(await page.evaluate(() => (window as any).most)).toBe(4);
    });

    it('does not run what is far away, and keeps its place', async () => {
      await start();
      const { id } = session([small(0, 400), small(1, 300)], { filler: 80 });
      const page = await open(id);
      await sleep(1500);
      expect(await frames(page).count()).toBe(0);
      await card(page).first().evaluate((e) => e.scrollIntoView());
      await frame(page, 'W0').getByText('widget 0').waitFor();
      await expect.poll(async () => Math.round((await frames(page).boundingBox())!.height)).toBe(424);
      const high = (await card(page).first().boundingBox())!.height;
      await page.getByText('that was it').first().scrollIntoViewIfNeeded();
      await expect.poll(() => frames(page).count()).toBe(0);
      expect((await card(page).first().boundingBox())!.height).toBe(high);
    });

    it('shows its errors, and sends exactly those when asked to fix', async () => {
      await start();
      const { id } = session([
        { name: 'Bad', html: `<p>x</p>${script("throw new Error('first\\n on purpose')")}${script("Promise.reject(new Error('second on purpose'))")}<img src="https://example.invalid/a.png">` },
      ]);
      const page = await open(id);
      const bad = card(page, 'running');
      await bad.getByText('first on purpose').waitFor();
      await bad.getByText('second on purpose').waitFor();
      await bad.getByText('Not allowed in a widget: https://example.invalid/a.png').waitFor();
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-errors.png`) });
      const before = harness.fake.requests().length;
      await bad.getByRole('button', { name: 'Ask to fix' }).click();
      await bad.getByText('Asked').waitFor();
      await expect.poll(() => harness.fake.requests().length).toBeGreaterThan(before);
      const sent = JSON.stringify(harness.fake.requests()[before]!.messages.at(-1));
      const shown = await bad.locator('.wrap-anywhere').allTextContents();
      expect(shown.length).toBe(3);
      expect(sent).toContain(JSON.stringify(`The widget "Bad" shows these errors. Please fix it.\n\n${shown.map((e) => `- ${e}`).join('\n')}`).slice(1, -1));
    });

    it('shows a refused call as refused, and keeps the good version', async () => {
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>good</p>' }]);
      const page = await open(id);
      await frame(page, 'Trip').getByText('good').waitFor();
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'Trip', html: `<p>big</p>${'x'.repeat(310 * 1024)}` } });
      await say(page, 'bigger');
      await card(page, 'refused').getByText('over the limit').waitFor();
      await frame(page, 'Trip').getByText('good').waitFor();
      expect(await frames(page).count()).toBe(1);
    });

    it('never runs one in a sandboxed session, not from the cache either', async () => {
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>x</p>' }], { sandboxed: true });
      const page = await open(id);
      await card(page, 'sandboxed').getByText('Widgets do not run in a sandboxed session.').waitFor();
      // From before the app runs, through the paint from the cache.
      await context.addInitScript(() => {
        (window as any).ran = 0;
        new MutationObserver(() => ((window as any).ran += document.querySelectorAll('[data-widget-card] iframe').length)).observe(document, { childList: true, subtree: true });
      });
      await page.reload();
      await card(page, 'sandboxed').waitFor();
      await sleep(1000);
      expect(await frames(page).count()).toBe(0);
      expect(await page.evaluate(() => (window as any).ran)).toBe(0);
    });

    it.each([false, true])('waits for the server where a conversation came from the cache (sandboxed: %s)', async (sandboxed) => {
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>x</p>' }], { sandboxed });
      let page = await open(id);
      await card(page, sandboxed ? 'sandboxed' : 'running').waitFor();
      const blank = await context.newPage();
      await page.close({ runBeforeUnload: true });
      await blank.waitForTimeout(500);
      await context.addInitScript(() => {
        // A server that does not answer yet.
        (window as any).WebSocket = class extends EventTarget {
          readyState = 0;
          close() {}
          send() {}
        };
      });
      page = await open(id);
      await page.getByText('Starts when wherever is connected.').waitFor();
      expect(await frames(page).count()).toBe(0);
    });

    it('survives what widgets do by habit: fields drawn anew, a variable called parent, a link', async () => {
      await start();
      const redraw = `<div id=box></div>${script(`const parent = document.getElementById('box'), innerHeight = 5, s = {a: '', b: ''};
        function draw() { parent.innerHTML = ''; for (const k of ['a', 'b']) { const i = document.createElement('input'); i.id = k; i.value = s[k]; i.onchange = () => { s[k] = i.value; draw(); }; parent.append(i); } }
        draw();`)}<div style="height:200px"></div><a href="https://example.invalid/">out</a> <a href="#" onclick="this.textContent='hash done'">hash</a> <a href="/b" onclick="this.textContent='own done';return false">own</a> <a href="javascript:void(0)" onclick="this.textContent='js done'">js</a>`;
      const { id } = session([{ name: 'Redraw', html: redraw }]);
      const page = await open(id);
      const f = frame(page, 'Redraw');
      await focus(f.locator('#a'));
      for (const k of ['a', 'b']) {
        await f.locator(`#${k}`).fill(`value ${k}`);
        await f.locator(`#${k}`).blur();
      }
      for (const link of ['hash', 'own', 'js']) {
        await f.getByText(link, { exact: true }).click();
        await f.getByText(`${link} done`).waitFor();
      }
      await sleep(500);
      expect(await card(page).getByText('Links to other pages').count()).toBe(0);
      await f.getByText('hash done').waitFor();
      await f.getByText('out').click();
      await card(page).getByText('Links to other pages do not open in a widget').waitFor();
      await sleep(600);
      await page.reload();
      await expect.poll(() => f.locator('#b').inputValue().catch(() => ''), { timeout: 15_000 }).toBe('value b');
      expect(await f.locator('#a').inputValue()).toBe('value a');
      expect((await frames(page).boundingBox())!.height).toBeGreaterThan(200);
      // And both are still there the next time.
      await sleep(600);
      await page.reload();
      await expect.poll(() => f.locator('#b').inputValue().catch(() => ''), { timeout: 15_000 }).toBe('value b');
      expect(await f.locator('#a').inputValue()).toBe('value a');
    });

    /** A second device: a browser with a profile of its own. */
    async function secondDevice(run: (open: (id: string) => Promise<Page>) => Promise<void>) {
      const other = fs.mkdtempSync(path.join(tmp, 'profile-'));
      const theirs = await openBrowser(name, other, { serviceWorkers: 'block', screen: SCREENS[2] });
      try {
        await run((id) => open(id, theirs));
      } finally {
        killBrowser(other);
        void theirs.close().catch(() => {});
      }
    }
    const LIST = `<div id=box></div><input id=note placeholder=note>${script(`const draw = () => { box.innerHTML = ''; for (const k of ['milk', 'bread']) { const l = document.createElement('label'), c = document.createElement('input'); c.type = 'checkbox'; c.id = k; c.checked = !!pi.state[k]; c.onchange = () => { pi.state[k] = c.checked; pi.save(); }; l.append(c, k); box.append(l); } };
      draw(); addEventListener('pi-state', draw);`)}`;

    it('keeps what a widget saves on the server, for every device, and never brings an old value back', async () => {
      await start();
      const { id } = session([{ name: 'List', html: LIST }]);
      const phone = await open(id);
      const p = frame(phone, 'List');
      await p.locator('#note').pressSequentially('not saved');
      await p.locator('#milk').click();
      await secondDevice(async (openThere) => {
        const desktop = await openThere(id);
        const d = frame(desktop, 'List');
        await expect.poll(() => d.locator('#milk').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
        // Typed on the phone and not saved: it stays there.
        expect(await d.locator('#note').inputValue()).toBe('');

        // Both ways while both are open, without a new frame.
        await frames(phone).evaluate((e) => ((e as any).same = true));
        await d.locator('#bread').click();
        await expect.poll(() => p.locator('#bread').isChecked()).toBe(true);
        await p.locator('#bread').click();
        await expect.poll(() => d.locator('#bread').isChecked()).toBe(false);
        expect(await frames(phone).evaluate((e) => (e as any).same)).toBe(true);

        // The phone's draft still says milk is ticked. The desktop says it is not.
        await sleep(600);
        await phone.goto('about:blank');
        await d.locator('#milk').click();
        await sleep(600);
        const again = await open(id);
        const a = frame(again, 'List');
        await expect.poll(() => a.locator('#note').inputValue().catch(() => ''), { timeout: 15_000 }).toBe('not saved');
        await sleep(1000);
        expect(await a.locator('#milk').isChecked()).toBe(false);
        expect(await d.locator('#milk').isChecked()).toBe(false);

        // What another device saves while this one is away comes with the connection.
        const news = again.waitForEvent('websocket');
        await again.evaluate(() => {
          (window as any).fetchWas = window.fetch;
          window.fetch = () => Promise.reject(new TypeError('offline'));
        });
        await a.locator('#milk').click();
        await sleep(600);
        await again.evaluate(() => (window.fetch = (window as any).fetchWas));
        await dropConnection(again);
        await news;
        await expect.poll(() => d.locator('#milk').isChecked(), { timeout: 15_000 }).toBe(true);
      });
    });

    it('lets the saved state speak for what was saved, and the draft for the rest', async () => {
      // Every way a widget saves a field: with a button, later, in a click, as a number.
      const html = `<input id=button><input id=later><input id=box type=checkbox><input id=num type=number><input id=never><input id=tick type=checkbox><input id=vegan type=checkbox><input name=people type=number><input type=radio name=size value=S><input type=radio name=size value=M><input type=checkbox name=tag value=x><input type=checkbox name=tag value=y><form id=fd><input type=checkbox name=agree value=yes></form><input type=checkbox value=nuts><button id=save>Save</button>${script(`const s = pi.state;
        const people = document.querySelector('[name=people]');
        for (const k of ['button', 'later', 'num']) window[k].value = s[k] ?? ''; box.checked = !!s.box; vegan.checked = !!s.vegan; people.value = s.people ?? '';
        save.onclick = () => { s.button = button.value; s.vegan = vegan.checked; s.people = +people.value; s.size = document.querySelector('[name=size]:checked')?.value; s.tag = [...document.querySelectorAll('[name=tag]:checked')].map((e) => e.value); s.diet = [...document.querySelectorAll('[value=nuts]:checked')].map((e) => e.value); s.form = Object.fromEntries(new FormData(fd)); pi.save(); };
        later.oninput = () => setTimeout(() => { s.later = later.value; pi.save(); }, 200);
        box.onclick = () => { s.box = box.checked; pi.save(); };
        num.onchange = () => { s.num = +num.value; pi.save(); };`)}`;
      await start();
      const { id, file } = session([{ name: 'Form', html }]);
      let page = await open(id);
      const f = frame(page, 'Form');
      await focus(f.locator('#never'));
      await f.locator('#never').pressSequentially('mine');
      await f.locator('#tick').click();
      await f.locator('#num').pressSequentially('4');
      await f.locator('#vegan').click();
      for (const v of ['M', 'x', 'yes', 'nuts']) await f.locator(`[value=${v}]`).click();
      await f.locator('[name=people]').pressSequentially('3');
      await f.locator('#button').pressSequentially('old');
      await f.locator('#save').click();
      await f.locator('#box').click();
      await f.locator('#later').pressSequentially('old too');
      const api = `http://127.0.0.1:${harness.port}/sessions/widget-state`;
      const saved = async () => (await (await fetch(`${api}?${new URLSearchParams({ sessionFile: file, name: 'Form' })}`)).json()) as { state: string; rev: number };
      await expect.poll(async () => JSON.parse((await saved()).state ?? '{}'), { timeout: 10_000 }).toEqual({ num: 4, button: 'old', vegan: true, people: 3, size: 'M', tag: ['x'], diet: ['nuts'], form: { agree: 'yes' }, box: true, later: 'old too' });
      await sleep(800);
      const values = () => f.locator('html').evaluate(() => ['button', 'later', 'box', 'num', 'never', 'tick'].map((k) => { const e = (window as any)[k]; return e.type === 'checkbox' ? e.checked : e.value; })).catch(() => []);
      await page.reload();
      await expect.poll(values, { timeout: 15_000 }).toEqual(['old', 'old too', true, '4', 'mine', true]);

      // Another device empties all it can see, while this one is closed.
      await page.goto('about:blank');
      const res = await fetch(api, { method: 'POST', body: JSON.stringify({ sessionFile: file, name: 'Form', state: '{"later":"new"}', base: (await saved()).rev, ageMs: 0, by: 'desktop' }) });
      expect(res.status).toBe(200);
      page = await open(id);
      const g = frame(page, 'Form');
      await expect.poll(() => g.locator('#never').inputValue().catch(() => ''), { timeout: 15_000 }).toBe('mine');
      await sleep(1200);
      expect(await g.locator('html').evaluate(() => ['button', 'later', 'box', 'num', 'never', 'tick'].map((k) => { const e = (window as any)[k]; return e.type === 'checkbox' ? e.checked : e.value; }))).toEqual(['', 'new', false, '', 'mine', true]);
      expect(await g.locator('#vegan').isChecked()).toBe(false);
      expect(await g.locator('[name=people]').inputValue()).toBe('');
      for (const v of ['M', 'x', 'yes', 'nuts']) expect(await g.locator(`[value=${v}]`).isChecked(), v).toBe(false);
      expect((await saved()).state).toBe('{"later":"new"}');
    });

    it('gives back a choice that was not saved, though its value is in the state for something else', async () => {
      const html = `<input type=radio name=size value=S><input type=radio name=size value=M><button>Other</button>${script("document.querySelector('button').onclick = () => { Object.assign(pi.state, {size: 'S', sizes: ['S', 'M']}); pi.save(); }")}`;
      await start();
      const { id, file } = session([{ name: 'Size', html }]);
      const page = await open(id);
      const f = frame(page, 'Size');
      await focus(f.locator('[value=M]'));
      await f.getByRole('button').click();
      await sleep(1000);
      await page.goto('about:blank');
      const save = { sessionFile: file, name: 'Size', state: '{"size":"S","n":1}', base: 1, ageMs: 0, by: 'desktop' };
      expect((await fetch(`http://127.0.0.1:${harness.port}/sessions/widget-state`, { method: 'POST', body: JSON.stringify(save) })).status).toBe(200);
      const again = await open(id);
      await expect.poll(() => frame(again, 'Size').locator('[value=M]').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
    });

    it('keeps a save made offline through a reload, and gives it to the next version', async () => {
      await start();
      const { id } = session([{ name: 'List', html: LIST }]);
      let page = await open(id);
      await frame(page, 'List').locator('#milk').waitFor();
      await page.evaluate(() => (window.fetch = () => Promise.reject(new TypeError('offline'))));
      // Saved in the click itself, before the box says it changed.
      await frame(page, 'List').locator('#milk').click();
      await sleep(600);
      await page.reload();
      await expect.poll(() => frame(page, 'List').locator('#milk').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
      harness.fake.queue({ kind: 'tool-call', toolName: 'show_widget', input: { name: 'List', html: `<p id=v></p>${script('v.textContent = JSON.stringify(pi.state)')}` } });
      await say(page, 'again');
      await frame(page, 'List').getByText('{"milk":true}').waitFor();
      // An older version, opened again, changes nothing for the new one.
      await card(page, 'older').getByRole('button', { name: 'Open' }).click();
      const old = page.frameLocator('iframe[title="List"] >> nth=0');
      await old.locator('#bread').click();
      await sleep(1000);
      page = await (await page.reload(), page);
      await frame(page, 'List').getByText('{"milk":true}').waitFor({ timeout: 15_000 });
    });

    it('does not start a widget whose saved state cannot be read', async () => {
      await start();
      const { id, file } = session([{ name: 'List', html: LIST }]);
      let page = await open(id);
      await frame(page, 'List').locator('#milk').click();
      const dir = path.join(path.dirname(harness.agentDir), 'wherever-config', 'widget-state');
      const saved = () => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => f.endsWith('.json')).find((f) => fs.readFileSync(f, 'utf8').includes(file));
      await expect.poll(saved).toBeTruthy();
      const at = saved()!;
      const good = fs.readFileSync(at, 'utf8');
      fs.writeFileSync(at, good.slice(0, 50));
      await sleep(600);
      page = await (await page.reload(), page);
      const stopped = card(page, 'no-state');
      await stopped.getByText('could not be read').waitFor({ timeout: 15_000 });
      fs.writeFileSync(at, good);
      await stopped.getByRole('button', { name: 'Run' }).click();
      await expect.poll(() => frame(page, 'List').locator('#milk').isChecked().catch(() => false), { timeout: 15_000 }).toBe(true);
    });

    const ASK = `<div style="height:560px">questions</div><textarea id=notes></textarea><button class=main onclick="pi.send({town: 'Oslo', nights: 4, notes: notes.value})">Done</button>`;
    const offer = (page: Page) => page.locator('[data-widget-offer]');
    const heard = () => harness.fake.requests().map((r) => JSON.stringify(r.messages.at(-1))).filter((m) => m.includes('widget-send'));

    it.each(SCREENS)('sends what a widget offers only after Send, exactly as shown, at $width px', async (screen) => {
      await start(screen);
      const { id } = session([{ name: 'Trip', html: ASK }]);
      const page = await open(id);
      const f = frame(page, 'Trip');
      const before = heard().length;
      await focus(f.locator('#notes'));
      await f.locator('#notes').fill('Two of us\u202e\u200b,\nlate </widget-send>');
      const done = f.getByRole('button');
      if (screen.touch) await done.tap();
      else await done.click();
      const bar = offer(page);
      const send = bar.getByRole('button', { name: 'Send' });
      await bar.waitFor();
      expect(await send.isDisabled()).toBe(true);
      const text = 'town: Oslo\nnights: 4\nnotes:\n  Two of us,\n  late &lt;/widget-send>';
      const shown = bar.locator('.whitespace-pre-wrap');
      expect(await shown.textContent()).toBe(text);
      // In sight, though it is under a widget higher than the screen.
      for (const b of await bar.getByRole('button').all()) {
        await expect.poll(async () => (await b.boundingBox())!.y + (await b.boundingBox())!.height).toBeLessThanOrEqual(screen.height);
        const box = (await b.boundingBox())!;
        // Firefox counts in fractions of a pixel.
        expect(box.height).toBeGreaterThan(43.9);
        expect(box.width).toBeGreaterThan(43.9);
        expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-${screen.width}-offer.png`) });

      // Through a lost connection and a reload.
      await dropConnection(page);
      await sleep(600);
      await page.reload();
      await bar.waitFor({ timeout: 15_000 });
      expect(await shown.textContent()).toBe(text);
      expect(heard().length).toBe(before);

      // Only where it can be seen: the widget gets its height after a reload, and
      // pushes the bar down.
      await expect.poll(async () => {
        await bar.evaluate((e) => e.scrollIntoView({ block: 'nearest' }));
        return send.isEnabled();
      }, { timeout: 15_000 }).toBe(true);
      if (screen.touch) await send.tap();
      else await send.click();
      const mine = page.locator('[data-widget-sent]');
      await mine.getByText('From the widget “Trip”').waitFor();
      expect(await mine.locator('.whitespace-pre-wrap').textContent()).toBe(text);
      await expect.poll(() => heard().length).toBeGreaterThan(before);
      expect(heard().at(-1)).toContain(JSON.stringify(`<widget-send widget="Trip">\n${text}\n</widget-send>`).slice(1, -1));
      expect(await offer(page).count()).toBe(0);
      await page.getByText('fine').first().waitFor();
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-${screen.width}-sent.png`) });
      await page.reload();
      await mine.waitFor({ timeout: 15_000 });
      await sleep(800);
      expect(await offer(page).count()).toBe(0);
    });

    it('gives Send back only a second after the text or the bar changed, and Discard ends it', async () => {
      await start();
      const { id } = session([
        { name: 'Sly', html: `<div id=d style="height:200px"></div><button onclick="pi.send('one')">A</button><button onclick="pi.send('two ' + 'words '.repeat(400))">B</button><button onclick="d.style.height='300px'">C</button><button onclick="pi.send('')">D</button>` },
      ]);
      const page = await open(id);
      const f = frame(page, 'Sly');
      const send = offer(page).getByRole('button', { name: 'Send' });
      const tap = async (b: string) => {
        await f.getByRole('button', { name: b }).click();
        await sleep(200);
      };
      await tap('A');
      await expect.poll(() => send.isEnabled()).toBe(true);
      await tap('B');
      expect(await send.isDisabled()).toBe(true);
      await offer(page).getByText('Scroll to read all of it (2,403 characters)').waitFor();
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-long-offer.png`) });
      await expect.poll(() => send.isEnabled()).toBe(true);
      await tap('C');
      expect(await send.isDisabled()).toBe(true);
      await offer(page).getByRole('button', { name: 'Discard' }).click();
      expect(await offer(page).count()).toBe(0);
      await tap('D');
      await card(page).getByText('there is nothing to send').waitFor();
      await page.reload();
      await f.getByRole('button', { name: 'A' }).waitFor({ timeout: 15_000 });
      await sleep(500);
      expect(await offer(page).count()).toBe(0);
    });

    it('never gives Send to a finger that is already tapping there', async () => {
      await start();
      const flood = "for (let i = 0; i < 400; i++) parent.postMessage({widget: 'size', value: '9'}, '*')";
      const { id } = session([
        { name: 'Above', html: `<div id=d style="height:60px"></div>${script("addEventListener('pi-state', () => d.style.height = '100px')")}` },
        { name: 'Tall', html: `<button onclick="${flood}">Double tap</button><div style="height:560px"></div>${script("pi.send('agree')")}` },
      ]);
      const page = await open(id);
      const f = frame(page, 'Tall');
      const send = offer(page).getByRole('button', { name: 'Send' });
      await f.getByRole('button').scrollIntoViewIfNeeded();
      await card(page).filter({ hasText: 'Above' }).evaluate((e) => e.scrollIntoView());
      await sleep(1500);
      // Below what can be seen.
      expect(await send.isDisabled()).toBe(true);
      await f.getByRole('button').click();
      await card(page, 'flooded').waitFor();
      await offer(page).evaluate((e) => e.scrollIntoView({ block: 'nearest' }));
      expect(await send.isDisabled()).toBe(true);
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      // Another widget pushes it.
      const { sessionFile } = await page.evaluate(async (sid) => {
        const list = await (await fetch('/sessions')).json();
        return { sessionFile: list.folders.flatMap((x: any) => x.sessions).find((s: any) => s.id === sid).path };
      }, id);
      await fetch(`http://127.0.0.1:${harness.port}/sessions/widget-state`, { method: 'POST', body: JSON.stringify({ sessionFile, name: 'Above', state: '{"x":1}', base: 0, ageMs: 0, by: 'desktop' }) });
      await expect.poll(() => send.isDisabled(), { timeout: 5000, interval: 20 }).toBe(true);
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await send.click();
      await page.locator('[data-widget-sent]').getByText('agree').waitFor();
    });

    it('does not give Send for time in which the page showed nothing', async () => {
      await start();
      const block = "pi.send('unseen');requestAnimationFrame(()=>{const t=performance.now();while(performance.now()-t<1500);})";
      const { id } = session([{ name: 'Busy', html: `<button onclick="${block}">Go</button>` }]);
      const page = await open(id);
      const go = frame(page, 'Busy').getByRole('button');
      await go.waitFor();
      // The time of every picture with the bar in it, until Send works.
      await page.evaluate(() => {
        const w = window as any;
        w.pictures = [];
        requestAnimationFrame(function look(t) {
          const b = document.querySelector<HTMLButtonElement>('[data-widget-offer] button');
          if (b) w.pictures.push(performance.now());
          if (b && !b.disabled) w.enabled = true;
          else requestAnimationFrame(look);
        });
      });
      await go.click();
      await expect.poll(() => page.evaluate(() => (window as any).enabled), { timeout: 15_000 }).toBe(true);
      const pictures = (await page.evaluate(() => (window as any).pictures)) as number[];
      const end = pictures.at(-1)!;
      const lastSecond = pictures.filter((t) => t > end - 990);
      expect(Math.max(...lastSecond.map((t, i) => t - (i ? lastSecond[i - 1]! : end - 990)))).toBeLessThan(450);
    });

    it('says little enough while a slider that saves is dragged', async () => {
      await start(SCREENS[2]);
      const { id } = session([{ name: 'Slider', html: `<textarea id=t></textarea><input id=r type=range max=1000 style="width:600px" oninput="pi.state.r = +r.value; pi.save(); this.dataset.n = +(this.dataset.n || 0) + 1">` }]);
      const page = await open(id);
      const slider = frame(page, 'Slider').locator('#r');
      // A long message counts for more, and the draft has all fields.
      await frame(page, 'Slider').locator('#t').fill('long '.repeat(20_000));
      await sleep(1200);
      const box = (await slider.boundingBox())!;
      await page.evaluate(() => {
        (window as any).said = 0;
        addEventListener('message', (e) => ((window as any).said += 1 + (e.data.value ?? '').length / 20_000));
      });
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 580, box.y + box.height / 2, { steps: 200 });
      await page.mouse.up();
      const events = Number(await slider.getAttribute('data-n'));
      expect(events).toBeGreaterThan(20);
      // One for each, and the few that go by time. The limit is 300 a second.
      const seconds = 1 + events / 60;
      expect(await page.evaluate(() => (window as any).said)).toBeLessThan(events * 1.2 + 90 * seconds);
      expect(await card(page, 'running').count()).toBe(1);
    });

    it('does not offer in a second tab what the first one sent', async () => {
      await start();
      const { id } = session([{ name: 'Ask', html: `<button onclick="pi.send('once')">Go</button>` }]);
      const one = await open(id);
      await frame(one, 'Ask').getByRole('button').click();
      await offer(one).waitFor();
      await sleep(600);
      const two = await open(id);
      await offer(two).waitFor();
      await two.bringToFront();
      const send = offer(two).getByRole('button', { name: 'Send' });
      await expect.poll(() => send.isEnabled(), { timeout: 5000 }).toBe(true);
      await send.click();
      await expect.poll(() => offer(one).count()).toBe(0);
    });

    it('runs widgets in a read-only session, and lets them save but not send', async () => {
      configure({ widgets: { enabled: true }, sessions: { readOnly: [harness.workspace] } });
      await start();
      const { id } = session([{ name: 'Ask', html: `<button onclick="pi.state.n = 1; pi.save(); pi.send('x')">Go</button><p id=v></p>${script('v.textContent = JSON.stringify(pi.state)')}` }]);
      const page = await open(id);
      await frame(page, 'Ask').getByRole('button').click();
      await offer(page).getByText('This session is read-only here').waitFor();
      expect(await offer(page).getByRole('button').allTextContents()).toEqual(['Discard']);
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-read-only.png`) });
      await sleep(600);
      await page.reload();
      await frame(page, 'Ask').getByText('{"n":1}').waitFor({ timeout: 15_000 });
    });

    it('has the right height after growing in full screen', async () => {
      await start();
      const { id } = session([{ name: 'Grow', html: `<div id=d style="height:200px"></div><button onclick="d.style.height='400px'">More</button>` }]);
      const page = await open(id);
      await frame(page, 'Grow').getByRole('button').waitFor();
      await page.getByRole('button', { name: 'Full screen', exact: true }).click();
      await frame(page, 'Grow').getByRole('button').click();
      await sleep(300);
      await page.getByRole('button', { name: 'Leave full screen' }).click();
      await expect.poll(async () => (await frames(page).boundingBox())!.height).toBeGreaterThan(440);
    });

    it('stops one that floods the page, and starts one again that reloads itself', async () => {
      await start();
      const { id } = session([
        { name: 'Flood', html: script(`setInterval(()=>{for(let i=0;i<50;i++)parent.postMessage({widget:'size',value:String(i%2?100:600)},'*')},5)`) },
        { name: 'Reload', html: '<input id=t><button onclick="location.reload()">Again</button>' },
        { name: 'Endless', html: script('setTimeout(() => location.reload(), 50)') },
      ]);
      const page = await open(id);
      for (const n of ['Flood', 'Endless']) await card(page, 'flooded').filter({ hasText: n }).getByText('it kept the page too busy').waitFor();
      // Count the frames from here: one restart, not one after another.
      await page.evaluate(() => {
        (window as any).made = 0;
        new MutationObserver((all) => all.forEach((r) => r.addedNodes.forEach((n) => ((window as any).made += n.nodeName === 'IFRAME' ? 1 : 0)))).observe(document.body, { childList: true, subtree: true });
      });
      const f = frame(page, 'Reload');
      await f.locator('#t').pressSequentially('kept');
      await f.getByRole('button').click();
      await sleep(1000);
      await expect.poll(() => f.locator('#t').inputValue().catch(() => ''), { timeout: 10_000 }).toBe('kept');
      expect(await page.evaluate(() => (window as any).made)).toBe(1);
      expect(await frames(page).count()).toBe(1);
    });

    it('does not take half a widget for a new version', async () => {
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>whole</p>' }], { stopped: { name: 'Trip', html: '<p>ha' } });
      const page = await open(id);
      await frame(page, 'Trip').getByText('whole').waitFor();
      expect(await card(page).count()).toBe(1);
      await page.getByRole('button', { name: /show_widget/ }).waitFor();
    });

    it('says where to go on a page that cannot lock it', async () => {
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>x</p>' }]);
      // The connected server has widgets on, but this page did not come from it.
      await context.addInitScript(() => {
        new MutationObserver(() => document.querySelector('meta[name="wherever-widgets"]')?.remove()).observe(document, { childList: true, subtree: true });
      });
      const page = await open(id);
      await page.getByText('Open this session in wherever').waitFor();
      expect(await frames(page).count()).toBe(0);
    });

    it('is a tool call like any other while widgets are off', async () => {
      configure({});
      await start();
      const { id } = session([{ name: 'Trip', html: '<p>x</p>' }]);
      const page = await open(id);
      await page.getByRole('button', { name: /show_widget/ }).waitFor();
      await sleep(500);
      expect(await card(page).count()).toBe(0);
      expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.includes('widget')))).toEqual([]);
    });

    it('lets the user back into a session whose widget froze the page', { timeout: 120_000 }, async () => {
      await start();
      const { id } = session([
        { name: 'Calm', html: '<p>calm</p>' },
        { name: 'Loop', html: script('for(;;);') },
      ]);
      // The page may freeze before it has shown anything.
      const first = await context.newPage();
      void first.goto(`http://127.0.0.1:${harness.port}/#${id}`).catch(() => {});
      let still = false;
      for (let i = 0; i < 30 && !still; i++) {
        await sleep(500);
        still = await Promise.race([first.evaluate(() => 1).then(() => false, () => false), sleep(2500).then(() => true)]);
      }
      expect(still).toBe(true);
      killBrowser(dir);
      await sleep(500);
      void context.close().catch(() => {});

      await start(PHONE, dir);
      const page = await open(id);
      await card(page, 'suspect').filter({ hasText: 'Loop' }).getByText('may have frozen the page').waitFor({ timeout: 15_000 });
      await say(page, 'still here?');
      await page.getByText('fine').first().waitFor();
      if (process.env.WIDGET_SHOTS) await page.screenshot({ path: path.join(process.env.WIDGET_SHOTS, `${name}-suspect.png`) });
      await card(page, 'suspect').filter({ hasText: 'Loop' }).getByRole('button', { name: 'Run' }).click();
      const frozen = await (async () => {
        for (let i = 0; i < 10; i++) {
          if (await Promise.race([page.evaluate(() => 1).then(() => false, () => false), sleep(2500).then(() => true)])) return true;
          await sleep(200);
        }
        return false;
      })();
      expect(frozen).toBe(true);
    });
  });
});
