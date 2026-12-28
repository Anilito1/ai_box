import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { ChatItem } from '../shared/types';
import { git } from './git';

// The state of the checkouts a session works in, for the note it gets when it goes on without its conversation: its own
// folder may be no repository at all (the Desktop), its work being in a worktree it made and names in its commands.

const LAST_TOOLS = 60;
const PATHS_MAX = 24;
const CHECKOUTS_MAX = 3;
const TIMEOUT_MS = 5000;
const ANSWER_MS = 1500;
const PATH = /(?<![\w.~/\\-])(?:~|[A-Za-z]:)?(?:[\\/][\w.~@+-]+)+/g;

/** The absolute paths its last tool calls name, most named first. */
export function namedPaths(items: ChatItem[]): string[] {
  const count = new Map<string, number>();
  const calls = items.filter((i) => i.kind === 'tool').slice(-LAST_TOOLS);
  for (const { summary, detail } of calls) {
    for (const [path] of `${summary}\n${detail}`.slice(0, 4000).matchAll(PATH)) count.set(path, (count.get(path) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([path]) => path.replace(/^~/, homedir()));
}

const exists = (path: string) => stat(path).then(() => true, () => false);

async function checkoutOf(path: string, there: typeof exists): Promise<string | null> {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    if (await there(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * One path at a time, and the first that does not answer ends the search: on an offline drive each one would hold a
 * thread of the app's file reads, and the session would wait for it for good.
 */
export async function checkoutsOf(paths: string[], there = exists, answerMs = ANSWER_MS): Promise<string[]> {
  const found = new Set<string>();
  for (const path of paths) {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((r) => (timer = setTimeout(r, answerMs, undefined)));
    const dir = await Promise.race([checkoutOf(path, there), late]).finally(() => clearTimeout(timer));
    if (dir === undefined) break;
    if (dir) found.add(dir);
    if (found.size === CHECKOUTS_MAX) break;
  }
  return [...found];
}

async function stateOf(checkout: string): Promise<string> {
  const run = (...args: string[]) => git(checkout, args, { timeout: TIMEOUT_MS, hooks: false }).then((out) => out.trimEnd(), () => '');
  const [status, stat, log] = await Promise.all([run('status', '--short', '--branch'), run('diff', '--stat', 'HEAD'), run('log', '--oneline', '-5')]);
  return [checkout, status, stat, log].filter(Boolean).join('\n');
}

/** Branch, changes and last commits of its folder's checkout, then of the ones its commands name. */
export async function repoStates(cwd: string, items: ChatItem[]): Promise<string> {
  const checkouts = await checkoutsOf([cwd, ...namedPaths(items).slice(0, PATHS_MAX)]);
  return (await Promise.all(checkouts.map(stateOf))).join('\n\n');
}
