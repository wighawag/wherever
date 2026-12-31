import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness.js';
import { BROWSERS_REQUIRED, SHARED_PROCESS, browserPath, killBrowser, openBrowser, type BrowserName } from './real-browsers.js';
import { widgetBundle } from './widget-bundle.js';

/**
 * A widget that loops for ever freezes wherever's page (always in Firefox, and
 * in Chromium where frames share a process, as on small phones). That cannot be
 * prevented. What must hold: end the browser, open wherever again, and it works.
 *
 * All of it happens in the REAL built web app, served by the real server. The
 * app shows no widget yet, so the test starts them in its page.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const appBuilt = [path.join(root, 'web/build/index.html'), path.join(root, 'server/public/index.html')].some((f) => fs.existsSync(f));
const NAMES: BrowserName[] = ['chromium', 'firefox'];
const reason = (n: BrowserName) => (browserPath(n) === null ? 'this browser is not installed' : !appBuilt ? 'the web app is not built' : null);

if (BROWSERS_REQUIRED) {
  it('has what this run was told to use', () => {
    expect(NAMES.map(reason)).toEqual([null, null]);
  });
}

const LOOP = '<script>for(;;);<' + '/script>';
const LOOP_ON_TAP = '<button onclick="for(;;);">Go</button>';
const CALM = '<p>calm</p>';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let harness: Harness;
let bundle = '';
let tmp = '';
const started: { context: BrowserContext; profile: string }[] = [];

function setConfig(config: object): void {
  fs.writeFileSync(path.join(path.dirname(harness.agentDir), 'wherever-config', 'config.json'), JSON.stringify(config));
}

beforeAll(async () => {
  if (NAMES.every((n) => reason(n) !== null)) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wherever-freeze-'));
  bundle = await widgetBundle();
  harness = await startHarness();
  setConfig({ widgets: { enabled: true } });
}, 60_000);

afterAll(async () => {
  for (const b of started) killBrowser(b.profile);
  await harness?.cleanup();
  await sleep(200);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

const profile = () => fs.mkdtempSync(path.join(tmp, 'profile-'));

/** Without a service worker unless asked: on a browser's first visit the app
 *  reloads itself when its worker takes over, at a moment a test cannot know. */
async function start(name: BrowserName, dir: string, serviceWorkers: 'allow' | 'block' = 'block'): Promise<BrowserContext> {
  const context = await openBrowser(name, dir, { args: SHARED_PROCESS, serviceWorkers });
  started.push({ context, profile: dir });
  return context;
}

async function kill(context: BrowserContext, dir: string): Promise<void> {
  killBrowser(dir);
  await sleep(500);
  void context.close().catch(() => {});
}

async function openApp(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${harness.port}/`);
  await page.getByText('Connected').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await page.addScriptTag({ content: bundle });
  return page;
}

/** Start a widget. A page that froze never answers, so ask for the answer later. */
const show = (page: Page, key: string, html: string, askedByUser = false) =>
  page.evaluate(
    ([key, html, askedByUser]) => {
      const host = document.createElement('div');
      host.id = `w-${key}`;
      host.style.cssText = 'position:fixed;left:0;bottom:0;z-index:99';
      document.body.append(host);
      const w = window as any;
      w.opened ??= {};
      w.widgets.openWidget(host, { key, title: key, html, askedByUser }).then((o: any) => (w.opened[key] = o));
    },
    [key, html, askedByUser] as const,
  );

const status = async (page: Page, key: string, timeout = 10_000): Promise<string> =>
  (await (await page.waitForFunction((k) => (window as any).opened?.[k]?.status, key, { timeout })).jsonValue()) as string;

/** Does the page answer? */
const frozen = (page: Page): Promise<boolean> =>
  Promise.race([
    page.evaluate(() => 1).then(
      () => false,
      () => true,
    ),
    sleep(2500).then(() => true),
  ]);

const untilFrozen = async (page: Page) => {
  for (let i = 0; i < 20; i++) {
    if (await frozen(page)) return true;
    await sleep(100);
  }
  return false;
};

let turns = 0;
/** Use the app as a person would: start a session, send a message, read the reply. */
async function expectUsable(page: Page): Promise<void> {
  expect(await frozen(page)).toBe(false);
  const reply = `reply-${++turns}`;
  harness.setNext({ kind: 'reply', text: reply });
  await page.getByRole('button', { name: 'Wherever: show main screen / new session' }).click();
  await page.getByPlaceholder('e.g. ~/projects/my-new-app').fill(harness.workspace);
  await page.getByRole('button', { name: 'Create & Start Session' }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(reply).first().waitFor({ timeout: 15_000 });
}

describe.each(NAMES)('a widget that never stops, in %s', (name) => {
  const why = reason(name);
  describe.skipIf(why !== null)(why ? `SKIPPED: ${why}` : 'installed', () => {
    it('does not come back by itself after the page was killed, and the app works', { timeout: 90_000 }, async () => {
      const dir = profile();
      let context = await start(name, dir);
      let page = await openApp(context);
      await show(page, 'calm', CALM);
      expect(await status(page, 'calm')).toBe('running');
      await show(page, 'loop', LOOP);
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);

      context = await start(name, dir);
      page = await openApp(context);
      await expectUsable(page);
      await show(page, 'loop', LOOP);
      await show(page, 'other', CALM);
      expect(await status(page, 'loop')).toBe('suspect');
      expect(await page.locator('#w-loop iframe').count()).toBe(0);
      // A widget that was not running then is not held back.
      expect(await status(page, 'other')).toBe('running');
      await expectUsable(page);

      // Still held back after a plain reload, and it runs when the user asks:
      // it freezes again, so it really was the one, and is held back again.
      await page.close();
      page = await openApp(context);
      await show(page, 'loop', LOOP);
      expect(await status(page, 'loop')).toBe('suspect');
      await show(page, 'loop', LOOP, true);
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);
      context = await start(name, dir);
      page = await openApp(context);
      await show(page, 'loop', LOOP);
      expect(await status(page, 'loop')).toBe('suspect');
      await expectUsable(page);
      await kill(context, dir);
    });

    it('control: without the record the app freezes again as it opens', { timeout: 60_000 }, async () => {
      const dir = profile();
      let context = await start(name, dir);
      let page = await openApp(context);
      await show(page, 'loop', LOOP);
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);
      context = await start(name, dir);
      page = await openApp(context);
      await page.evaluate(
        () =>
          new Promise<void>((r) => {
            const q = indexedDB.deleteDatabase((window as any).widgets.RUNS_DB);
            q.onsuccess = () => r();
          }),
      );
      await show(page, 'loop', LOOP);
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);
    });

    it('is recognised when it loops only after a tap', { timeout: 60_000 }, async () => {
      const dir = profile();
      let context = await start(name, dir);
      let page = await openApp(context);
      await show(page, 'tap', LOOP_ON_TAP);
      expect(await status(page, 'tap')).toBe('running');
      void page.frameLocator('#w-tap iframe').getByText('Go').click({ timeout: 5000 }).catch(() => {});
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);
      context = await start(name, dir);
      page = await openApp(context);
      await show(page, 'tap', LOOP_ON_TAP);
      expect(await status(page, 'tap')).toBe('suspect');
      await expectUsable(page);
      await kill(context, dir);
    });

    it('says nothing against a widget whose page was closed, reloaded, left, hidden or is still open', { timeout: 90_000 }, async () => {
      const dir = profile();
      const context = await start(name, dir);
      const again = async (page: Page) => {
        await show(page, 'calm', CALM);
        expect(await status(page, 'calm')).toBe('running');
      };
      let page = await openApp(context);
      await again(page);
      await page.reload();
      await page.addScriptTag({ content: bundle });
      await again(page);
      await page.goto(`http://127.0.0.1:${harness.port}/health`);
      await page.goto(`http://127.0.0.1:${harness.port}/`);
      await page.addScriptTag({ content: bundle });
      await again(page);
      // Closed by the widget's own card.
      await page.evaluate(() => (window as any).opened.calm.close());
      expect(await page.locator('#w-calm iframe').count()).toBe(0);
      await again(page);
      // Another tab, while this one lives on.
      const second = await openApp(context);
      await again(second);
      await second.close({ runBeforeUnload: true });
      // Hidden, then killed: phones do that all day.
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await sleep(1500);
      await kill(context, dir);
      const next = await start(name, dir);
      page = await openApp(next);
      await again(page);
      await kill(next, dir);
    });

    it('waits when the page is hidden just as the widget would start', { timeout: 40_000 }, async () => {
      const dir = profile();
      const context = await start(name, dir);
      const page = await openApp(context);
      // Visible when first asked, hidden by the time the record is written.
      await page.evaluate(() => {
        let asked = 0;
        Object.defineProperty(document, 'visibilityState', { get: () => (asked++ ? 'hidden' : 'visible'), configurable: true });
      });
      await show(page, 'loop', LOOP);
      await sleep(1500);
      expect(await frozen(page)).toBe(false);
      expect(await page.locator('#w-loop iframe').count()).toBe(0);
      await page.evaluate(() => {
        delete (document as any).visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(await untilFrozen(page)).toBe(true);
      await kill(context, dir);
      const next = await start(name, dir);
      const again = await openApp(next);
      await show(again, 'loop', LOOP);
      expect(await status(again, 'loop')).toBe('suspect');
      await kill(next, dir);
    });

    it('asks first where nothing can be written down', { timeout: 40_000 }, async () => {
      const dir = profile();
      const context = await start(name, dir);
      const page = await openApp(context);
      await page.evaluate(() => {
        IDBFactory.prototype.open = () => {
          throw new Error('no storage');
        };
      });
      await show(page, 'calm', CALM);
      expect(await status(page, 'calm')).toBe('no-record');
      await show(page, 'asked', CALM, true);
      expect(await status(page, 'asked')).toBe('running');
      await kill(context, dir);
    });
  });
});

describe('a page out of the service worker cache', () => {
  const have = NAMES.filter((n) => reason(n) === null);
  // The last test of the file: it stops the server.
  it.skipIf(!have.length)('still has the rule and the mark, with the server gone', { timeout: 90_000 }, async () => {
    const pages: { page: Page; dir: string; context: BrowserContext }[] = [];
    for (const name of have) {
      const dir = profile();
      const context = await start(name, dir, 'allow');
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${harness.port}/`);
      // Playwright's Firefox can need a few loads before its worker takes over.
      const controlled = () => page.evaluate(() => !!navigator.serviceWorker.controller).catch(() => false);
      for (let i = 0; i < 10 && !(await controlled()); i++) {
        await sleep(1500);
        await page.reload().catch(() => {});
      }
      expect(await controlled()).toBe(true);
      await sleep(1000);
      await page.reload();
      pages.push({ page, dir, context });
    }
    await harness.stop();
    for (const { page, dir, context } of pages) {
      await expect(fetch(`http://127.0.0.1:${harness.port}/health`)).rejects.toThrow();
      await page.reload();
      await page.addScriptTag({ content: bundle });
      await show(page, 'calm', CALM);
      expect(await status(page, 'calm')).toBe('running');
      await kill(context, dir);
    }
  });
});
