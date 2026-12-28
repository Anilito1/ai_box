import { constants } from 'node:fs';
import { copyFile, lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

// A new worktree's dependencies, copied from the checkout it came from when the disk can share the copy's blocks
// (btrfs, XFS, APFS): seconds and no space, where `npm ci` takes both. Only when the outcome is what `npm ci` would
// have given; links would be faster still, but a worker could then change the main folder's own.

interface Lock {
  packages?: Record<string, { version?: string; integrity?: string; link?: boolean; optional?: boolean; devOptional?: boolean; peer?: boolean }>;
}

const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];

/** Whether npm's own record of what it installed (its hidden lockfile) is this lockfile, no more and no less. */
export function installedAs(lock: Lock, hidden: Lock): boolean {
  const wanted = Object.entries(lock.packages ?? {}).filter(([path]) => path !== '');
  const there = hidden.packages ?? {};
  if (wanted.length === 0 || wanted.some(([, p]) => p.link)) return false;
  const known = new Map(wanted);
  return (
    // An optional package may be missing: made for another system.
    wanted.every(([path, p]) => path in there || p.optional || p.devOptional || p.peer) &&
    Object.entries(there).every(([path, p]) => known.get(path)?.version === p.version && known.get(path)?.integrity === p.integrity)
  );
}

const text = (path: string) => readFile(path, 'utf8').catch(() => '');

/** The command that copies `source`'s node_modules into `path`, or null: an install is needed. */
export async function shareCommand(source: string, path: string): Promise<{ command: string; args: string[] } | null> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return null;
  try {
    const [pkg, lock] = await Promise.all(['package.json', 'package-lock.json'].map((name) => readFile(join(path, name), 'utf8')));
    for (const [name, mine] of [['package.json', pkg], ['package-lock.json', lock], ['.npmrc', await text(join(path, '.npmrc'))]]) if ((await text(join(source, name))) !== mine) return null;
    const { scripts, workspaces } = JSON.parse(pkg) as { scripts?: Record<string, string>; workspaces?: unknown };
    // What the project itself does at an install may write elsewhere than in node_modules.
    if (workspaces || LIFECYCLE.some((name) => scripts?.[name])) return null;
    if (!installedAs(JSON.parse(lock) as Lock, JSON.parse(await readFile(join(source, 'node_modules', '.package-lock.json'), 'utf8')) as Lock)) return null;
    if (!(await lstat(join(source, 'node_modules'))).isDirectory()) return null;
    // One file first: refused where the disk cannot share.
    const probe = join(path, `.git-share-${process.pid}`);
    try {
      await copyFile(join(source, 'node_modules', '.package-lock.json'), probe, constants.COPYFILE_FICLONE_FORCE);
    } finally {
      await rm(probe, { force: true });
    }
  } catch {
    return null;
  }
  const from = join(source, 'node_modules');
  const to = join(path, 'node_modules');
  return process.platform === 'linux' ? { command: 'cp', args: ['-a', '--reflink=always', '--', from, to] } : { command: '/bin/cp', args: ['-Rpc', from, to] };
}
