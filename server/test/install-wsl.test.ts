import { describe, it, expect } from 'vitest';
import {
  detectWsl,
  systemdPreflight,
  windowsUseWslMessage,
  wslAfterInstallNotes,
  type HostProbe,
} from '../src/commands/install.js';

// `wherever install` on Windows means WSL2. These pin the host detection and the
// messages that turn "System has not been booted with systemd" into a fix.

function probe(opts: {
  platform?: NodeJS.Platform;
  osrelease?: string;
  pid1?: string;
  env?: NodeJS.ProcessEnv;
}): HostProbe {
  const files: Record<string, string | undefined> = {
    '/proc/sys/kernel/osrelease': opts.osrelease,
    '/proc/1/comm': opts.pid1,
  };
  return {
    platform: opts.platform ?? 'linux',
    env: opts.env ?? {},
    readFile: (p) => files[p],
  };
}

const WSL2_RELEASE = '5.15.167.4-microsoft-standard-WSL2\n';
const WSL1_RELEASE = '4.4.0-22621-Microsoft\n';
const PLAIN_RELEASE = '6.12.4-arch1-1\n';

describe('detectWsl', () => {
  it('reads WSL2 and WSL1 from the kernel release', () => {
    expect(detectWsl(probe({ osrelease: WSL2_RELEASE }))).toBe('wsl2');
    expect(detectWsl(probe({ osrelease: WSL1_RELEASE }))).toBe('wsl1');
  });

  it('is undefined on a regular Linux and off Linux', () => {
    expect(detectWsl(probe({ osrelease: PLAIN_RELEASE }))).toBeUndefined();
    expect(detectWsl(probe({ platform: 'darwin', osrelease: WSL2_RELEASE }))).toBeUndefined();
  });

  it('falls back to the WSL env vars for a custom kernel', () => {
    expect(detectWsl(probe({ osrelease: PLAIN_RELEASE, env: { WSL_DISTRO_NAME: 'Ubuntu' } }))).toBe('wsl2');
  });
});

describe('systemdPreflight', () => {
  it('passes when systemd is PID 1, WSL or not', () => {
    expect(systemdPreflight(probe({ osrelease: WSL2_RELEASE, pid1: 'systemd\n' }))).toBeUndefined();
    expect(systemdPreflight(probe({ osrelease: PLAIN_RELEASE, pid1: 'systemd\n' }))).toBeUndefined();
  });

  it('does not guess when /proc/1/comm is unreadable', () => {
    expect(systemdPreflight(probe({ osrelease: WSL2_RELEASE }))).toBeUndefined();
  });

  it('on WSL2 without systemd, names the wsl.conf fix and the distro to restart', () => {
    const msg = systemdPreflight(
      probe({ osrelease: WSL2_RELEASE, pid1: 'init\n', env: { WSL_DISTRO_NAME: 'Ubuntu-24.04' } }),
    );
    expect(msg).toContain('[boot]');
    expect(msg).toContain('systemd=true');
    expect(msg).toContain('wsl --terminate Ubuntu-24.04');
  });

  it('on WSL1, says to convert to WSL2 (systemd cannot run there)', () => {
    const msg = systemdPreflight(
      probe({ osrelease: WSL1_RELEASE, pid1: 'init\n', env: { WSL_DISTRO_NAME: 'Debian' } }),
    );
    expect(msg).toContain('wsl --set-version Debian 2');
  });

  it('on a non-WSL Linux without systemd (a container), points at running it directly', () => {
    const msg = systemdPreflight(probe({ osrelease: PLAIN_RELEASE, pid1: 'tini\n' }));
    expect(msg).toContain('PID 1 is "tini"');
    expect(msg).toContain('wherever start');
  });
});

describe('WSL and Windows guidance', () => {
  it('tells a WSL user service about linger and the distro lifetime', () => {
    const notes = wslAfterInstallNotes(false);
    expect(notes).toContain('loginctl enable-linger');
    expect(notes).toContain('sleep infinity');
    // A system unit has no user manager to keep alive.
    expect(wslAfterInstallNotes(true)).not.toContain('enable-linger');
  });

  it('points native Windows at WSL2 for every service verb', () => {
    for (const verb of ['install', 'uninstall', 'service-status']) {
      const msg = windowsUseWslMessage(verb);
      expect(msg).toContain(`wherever ${verb}`);
      expect(msg).toContain('wsl --install');
      expect(msg).toContain('docs/windows.md');
    }
  });
});
