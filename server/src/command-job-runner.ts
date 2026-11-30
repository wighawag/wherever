import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Runs ONE scheduled command job (ADR 0028): `/bin/sh -c <command>` in its own
 * process group, so a timeout or a shutdown kills the whole tree it started
 * (SIGTERM, then SIGKILL after a grace), never leaving grandchildren behind.
 *
 * Output (stdout and stderr, interleaved as they arrive) is kept two ways: a
 * small TAIL in memory (for the run log entry and a notification body), and,
 * when `logFile` is given, the full output up to `maxOutputBytes` in that file
 * (one file per run, `commandRunLogPath`). Self-contained and testable with
 * real short shell commands; the scheduler decides what to do with the result.
 */

export interface CommandRunOptions {
  command: string;
  /** Absolute directory to run in; a missing one is a failed run (`error`), not a throw. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Bytes of output kept in memory (the tail). Default 8 KB. */
  tailBytes?: number;
  /** Full-output file for this run (parent dirs created). Null/undefined: none. */
  logFile?: string | null;
  /** Cap on what goes to `logFile`. Default 1 MB. */
  maxOutputBytes?: number;
  /** Between SIGTERM and SIGKILL. Default 5 s. */
  killGraceMs?: number;
}

export interface CommandRunResult {
  /** Null when the shell was killed by a signal (or never started). */
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** Stopped by `kill()` (server shutdown). */
  interrupted: boolean;
  outputTail: string;
  logFile: string | null;
  durationMs: number;
  /** Why the command could not run at all (missing cwd, spawn failure). */
  error?: string;
}

export interface CommandRunHandle {
  pid: number | undefined;
  done: Promise<CommandRunResult>;
  /** SIGTERM the group, SIGKILL after the grace (shutdown). */
  kill(): void;
}

export const DEFAULT_TAIL_BYTES = 8 * 1024;
export const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;
export const DEFAULT_KILL_GRACE_MS = 5_000;
/** After the shell exits, how long to wait for a background child still holding its output open. */
const STDIO_LINGER_MS = 2_000;

export function runCommand(opts: CommandRunOptions): CommandRunHandle {
  const started = Date.now();
  const tailBytes = opts.tailBytes ?? DEFAULT_TAIL_BYTES;
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const killGraceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;

  const notDir = (() => {
    try {
      return fs.statSync(opts.cwd).isDirectory() ? null : `the working directory is not a directory: ${opts.cwd}`;
    } catch {
      return `the working directory does not exist: ${opts.cwd}`;
    }
  })();
  if (notDir) {
    return {
      pid: undefined,
      kill() {},
      done: Promise.resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        interrupted: false,
        outputTail: '',
        logFile: null,
        durationMs: 0,
        error: notDir,
      }),
    };
  }

  let log: fs.WriteStream | null = null;
  let logged = 0;
  let truncatedNoted = false;
  if (opts.logFile) {
    try {
      fs.mkdirSync(path.dirname(opts.logFile), { recursive: true });
      log = fs.createWriteStream(opts.logFile, { flags: 'w', mode: 0o600 });
      log.on('error', () => {
        log = null;
      });
    } catch {
      log = null;
    }
  }

  let tail = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    tail = tail.length + chunk.length <= tailBytes ? Buffer.concat([tail, chunk]) : Buffer.concat([tail, chunk]).subarray(-tailBytes);
    if (!log) return;
    let written = 0;
    if (logged < maxOutputBytes) {
      const part = chunk.subarray(0, maxOutputBytes - logged);
      logged += part.length;
      written = part.length;
      log.write(part);
    }
    if (written < chunk.length && !truncatedNoted) {
      truncatedNoted = true;
      log.write(`\n[output truncated at ${maxOutputBytes} bytes]\n`);
    }
  };

  const child = spawn('/bin/sh', ['-c', opts.command], {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);

  let timedOut = false;
  let interrupted = false;
  let killTimer: NodeJS.Timeout | null = null;
  const signalGroup = (sig: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, sig);
    } catch {
      // ESRCH: the group is already gone.
    }
  };
  const terminate = () => {
    signalGroup('SIGTERM');
    if (killTimer) return;
    killTimer = setTimeout(() => {
      if (groupAlive(child.pid)) signalGroup('SIGKILL');
    }, killGraceMs);
    killTimer.unref?.();
  };
  // A delay above 2^31-1 ms would fire at once: clamp (validation already refuses it).
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    terminate();
  }, Math.min(Math.max(0, opts.timeoutMs), 2 ** 31 - 1));
  timeoutTimer.unref?.();

  const done = new Promise<CommandRunResult>((resolve) => {
    let finished = false;
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, error?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const result: CommandRunResult = {
        exitCode,
        signal,
        timedOut,
        interrupted,
        outputTail: tail.toString('utf8').replace(/^\uFFFD+/, ''),
        logFile: opts.logFile ?? null,
        durationMs: Date.now() - started,
        ...(error ? { error } : {}),
      };
      const l = log;
      log = null;
      if (l) l.end(() => resolve(result));
      else resolve(result);
    };
    child.once('error', (err) => finish(null, null, `could not start /bin/sh: ${err.message}`));
    child.once('exit', (code, signal) => {
      // Wait for the pipes to drain ('close'), but not for a background child
      // that keeps them open after the shell is gone.
      const linger = setTimeout(() => finish(code, signal), STDIO_LINGER_MS);
      linger.unref?.();
      child.once('close', () => {
        clearTimeout(linger);
        finish(code, signal);
      });
    });
  });

  return {
    pid: child.pid,
    done,
    kill() {
      interrupted = true;
      terminate();
    },
  };
}

/** Whether any process of the group `pgid` is still alive. */
export function groupAlive(pgid: number | undefined): boolean {
  if (pgid === undefined) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A string as a single safe path segment. */
function safeSegment(id: string): string {
  const s = id.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '_');
  return s || '_';
}

/** A job id as a folder name: sanitized, plus a short hash when sanitizing changed it (so `a/b` and `a_b` never share). */
export function jobRunDirName(jobId: string): string {
  const safe = safeSegment(jobId);
  if (safe === jobId) return safe;
  return `${safe}-${createHash('sha256').update(jobId).digest('hex').slice(0, 8)}`;
}

/** `<stateDir>/command-runs/<job id>/` (`jobRunDirName`). */
export function commandRunDir(stateDir: string, jobId: string): string {
  return path.join(stateDir, 'command-runs', jobRunDirName(jobId));
}

/** `<stateDir>/command-runs/<job id>/<scheduledFor>.log` (colons made path-safe). */
export function commandRunLogPath(stateDir: string, jobId: string, scheduledForIso: string): string {
  return path.join(commandRunDir(stateDir, jobId), `${safeSegment(scheduledForIso.replace(/:/g, '-'))}.log`);
}

/** The marker of a run in progress (`{pid, scheduledFor}`), removed at completion: a leftover one means the server died mid-run. */
export const RUNNING_MARKER = 'running.json';

/** Keep only the newest `keep` run logs in `dir` (names sort by time). Never throws. */
export function pruneRunLogs(dir: string, keep: number): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.log')).sort();
  } catch {
    return;
  }
  for (const n of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      fs.rmSync(path.join(dir, n), { force: true });
    } catch {}
  }
}
