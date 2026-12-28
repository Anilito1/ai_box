import { join } from 'node:path';

// What shellPath.ts asks the login shell and makes of its answer: no electron, no process started.

const MARK = '__HUB_PATH__';

/** The command that prints the shell's PATH, and the reading of its output, whatever its startup files print around. */
export const shellQuestion = (): [command: string, parse: (out: string) => string] => [
  `printf '${MARK}%s${MARK}' "$PATH"`,
  (out) => new RegExp(`${MARK}(.*)${MARK}`).exec(out)?.[1] ?? '',
];

/** The answer kept at a former start, when the user still has the same shell; empty for anything else. */
export function storedPath(json: string, shell: string): string {
  try {
    const o = JSON.parse(json) as { shell?: unknown; path?: unknown } | null;
    return o && o.shell === shell && typeof o.path === 'string' ? o.path : '';
  } catch {
    return '';
  }
}

/** Where Homebrew and the native installers put claude, gh and git. */
export const usualFolders = (platform: string, home: string): string[] =>
  platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', join(home, '.local', 'bin')] : [join(home, '.local', 'bin')];

/**
 * `own`: the Node.js install.sh brought when the computer had none recent enough, first: the updates run npm with it.
 * Then the shell's own order, what the app inherited, and the usual folders last.
 */
export const pathFrom = (own: string[], found: string, inherited: string, usual: string[]): string =>
  [...new Set([...own, ...found.split(':'), ...inherited.split(':'), ...usual].filter(Boolean))].join(':');
