import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, BrowserType } from 'playwright-core';

// Every test file has a HOME of its own (setup-isolate-env.ts), but browsers are
// installed in the real one. playwright-core reads this as it loads, hence
// require() and not import.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(
  process.env.XDG_CACHE_HOME ?? path.join(os.userInfo().homedir, process.platform === 'darwin' ? 'Library/Caches' : '.cache'),
  'ms-playwright',
);
const { chromium, firefox } = createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');

/**
 * Real browsers for the few things only a browser can prove (what a widget's
 * frame can reach, what survives a killed page). playwright-core brings no
 * browser with it, so they are looked for, and a suite that needs one is
 * visibly SKIPPED without it. `WHEREVER_REQUIRE_BROWSERS=1` (the CI job that
 * installs them) turns a missing one into a failure, so that job can never go
 * green by testing nothing.
 *
 * To get them: `pnpm --filter ./server exec playwright-core install chromium firefox`,
 * or point WHEREVER_TEST_CHROMIUM / WHEREVER_TEST_FIREFOX at one. A Chrome that
 * just happens to be on PATH is not used: its version would be anyone's guess. Firefox has to
 * be Playwright's own build.
 */
export type BrowserName = 'chromium' | 'firefox';

export const BROWSERS_REQUIRED = process.env.WHEREVER_REQUIRE_BROWSERS === '1';

const TYPES: Record<BrowserName, BrowserType> = { chromium, firefox };

export function browserPath(name: BrowserName): string | null {
  const wanted = process.env[`WHEREVER_TEST_${name.toUpperCase()}`];
  if (wanted) return wanted;
  const own = TYPES[name].executablePath();
  if (own && fs.existsSync(own)) return own;
  return null;
}

/** Chromium the way a phone with little memory runs it: a sandboxed frame shares
 *  the page's process, so a loop in it freezes the page, as always in Firefox. */
export const SHARED_PROCESS = [
  '--disable-features=IsolateSandboxedIframes,IsolateOrigins,site-per-process',
  '--disable-site-isolation-trials',
];

export function openBrowser(
  name: BrowserName,
  profile: string,
  opts: { args?: string[]; env?: Record<string, string>; serviceWorkers?: 'allow' | 'block'; screen?: { width: number; height: number; touch: boolean } } = {},
): Promise<BrowserContext> {
  return TYPES[name].launchPersistentContext(profile, {
    executablePath: browserPath(name)!,
    serviceWorkers: opts.serviceWorkers,
    ...(opts.screen && {
      viewport: { width: opts.screen.width, height: opts.screen.height },
      hasTouch: opts.screen.touch,
      // Firefox has no mobile mode.
      ...(name === 'chromium' ? { isMobile: opts.screen.touch } : {}),
    }),
    args: name === 'chromium' ? opts.args : [],
    // Playwright turns Chromium's guesses about the next page off, which hides
    // exactly the kind of traffic a leak test is there to see.
    ignoreDefaultArgs: name === 'chromium' ? ['--disable-background-networking'] : undefined,
    env: { ...(process.env as Record<string, string>), ...opts.env },
    firefoxUserPrefs: {
      // Without these Firefox gathers no WebRTC candidate on loopback, and a
      // test would call that "blocked".
      'media.peerconnection.ice.loopback': true,
      'media.peerconnection.ice.obfuscate_host_addresses': false,
      // Playwright turns these off, a user's Firefox has them on.
      'network.dns.disablePrefetch': false,
      'network.dns.disablePrefetchFromHTTPS': false,
      'network.prefetch-next': true,
      'network.http.speculative-parallel-limit': 20,
    },
  });
}

/** End every process of the browser on this profile at once, as a phone does. */
export function killBrowser(profile: string): void {
  // Exits 1 when it finds none; a missing pgrep throws, or browsers would pile up.
  const found = spawnSync('pgrep', ['-f', '--', profile], { encoding: 'utf8' });
  if (found.error) throw found.error;
  const pids = found.stdout.trim().split('\n').map(Number);
  for (const pid of pids) {
    if (!pid || pid === process.pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}
