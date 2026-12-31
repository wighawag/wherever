/**
 * What makes a session SANDBOXED, for the server (ADR 0031).
 *
 * A sandboxed session belongs to a separate process, the runner
 * (`@wherever-dev/sandbox`), which connects as a CLI bridge and executes every
 * tool inside a VM. The server must NEVER build an agent of its own for one:
 * that agent would have the user's real shell, driven by a transcript written
 * in a sandbox. This module only answers "is this one?"; the refusals live in
 * `SessionPool` (`loadSession`, `buildServerAgent`, `forkSession`,
 * `spawnSession`).
 *
 * Two independent signs, either is enough:
 *  - LOCATION: the transcript is inside the configured `sessions.sandboxDir`;
 *  - MARKER: a pi `custom` entry the runner writes right after the header. It
 *    covers a copied file, and a `sandboxDir` that was removed from the config.
 *
 * Nothing here knows about VMs, and with neither sign present a session is
 * exactly as before.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What a runner puts in `cli_register`'s `capabilities`. */
export const SANDBOX_CAPABILITY = 'sandbox';

/** `customType` of the marker entry. A contract with the runner: never change it. */
export const SANDBOX_MARKER = 'wherever:sandbox';

export const SANDBOX_HOST_REFUSAL =
  'This session is sandboxed, so it only runs through its sandbox and never on this machine directly. Start the sandbox runner to continue it.';
export const SANDBOX_FORK_REFUSAL = 'A sandboxed session cannot be forked: the fork would run outside its sandbox.';
export const SANDBOX_OFFLINE_REFUSAL =
  'The sandbox of this session is offline, so the message was not delivered. Start the sandbox runner, then resend.';
export const SANDBOX_RENAME_REFUSAL = 'The sandbox of this session is offline. Start the sandbox runner to rename it.';
export const SANDBOX_UPLOAD_REFUSAL = 'Files cannot be uploaded to a sandboxed session yet, so the file was not uploaded.';
export const SANDBOX_DOWNLOAD_REFUSAL = 'Files cannot be downloaded from a sandboxed session yet.';

/**
 * How much of a transcript is searched for the marker. The runner writes it as
 * the first entry, so it sits a few hundred bytes in. (`buildServerAgent` also
 * checks EVERY entry, which it has in memory anyway.)
 */
const MARKER_SEARCH_BYTES = 16 * 1024;

function isMarkerEntry(entry: unknown): boolean {
  const e = entry as { type?: unknown; customType?: unknown } | null | undefined;
  return e?.type === 'custom' && e.customType === SANDBOX_MARKER;
}

export function entriesCarrySandboxMarker(entries: readonly unknown[]): boolean {
  return entries.some(isMarkerEntry);
}

/** Does this transcript start with the marker? False for a missing or unreadable file. */
export function fileCarriesSandboxMarker(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(MARKER_SEARCH_BYTES);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const text = buf.toString('utf8', 0, n);
    // Cheap way out for an ordinary session; the entry is then really PARSED, so
    // a message that merely mentions the marker does not count.
    if (!text.includes(SANDBOX_MARKER)) return false;
    for (const line of text.split('\n')) {
      if (!line.includes(SANDBOX_MARKER)) continue;
      try {
        if (isMarkerEntry(JSON.parse(line))) return true;
      } catch {
        // A line cut off by the search window.
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function realpathOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function within(dir: string, file: string): boolean {
  return file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

/**
 * Is `file` inside `dir`, as written OR once symlinks are resolved? Either way
 * counts: this decides a refusal, so it errs on the side of "yes".
 */
export function isInsideDir(dir: string, file: string): boolean {
  const f = path.resolve(file);
  if (within(dir, f)) return true;
  // The file may not exist yet (pi writes it at the first message): its folder does.
  const real = fs.existsSync(f) ? realpathOrSelf(f) : path.join(realpathOrSelf(path.dirname(f)), path.basename(f));
  return within(realpathOrSelf(dir), real);
}

/**
 * The configured `sessions.sandboxDir`, checked. A folder that is, contains or
 * is inside pi's own sessions folder is REFUSED: every ordinary session would
 * then count as sandboxed and none could be opened. Sessions already in such a
 * folder stay protected by their marker.
 */
export function resolveSandboxDir(raw: unknown, sessionsDir: string): { dir?: string; problem?: string } {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw !== 'string' || !raw.trim()) return { problem: 'it must be a path' };
  const trimmed = raw.trim();
  const expanded = trimmed === '~' || trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(1)) : trimmed;
  if (!path.isAbsolute(expanded)) return { problem: 'it must be an absolute path (or start with ~/)' };
  const dir = path.resolve(expanded);
  const pairs: Array<[string, string]> = [
    [dir, path.resolve(sessionsDir)],
    [realpathOrSelf(dir), realpathOrSelf(path.resolve(sessionsDir))],
  ];
  if (pairs.some(([a, b]) => within(a, b) || within(b, a))) {
    return { problem: `it overlaps pi's own sessions folder (${sessionsDir})` };
  }
  return { dir };
}
