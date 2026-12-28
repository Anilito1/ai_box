import { execFile } from 'node:child_process';
import { readdir, readlink } from 'node:fs/promises';
import { join, sep } from 'node:path';

// Which folders a running program works in: its current folder, its executable or a file it has open. Asked before a
// folder nobody claims is put away, since a worker may work in one from a conversation that belongs elsewhere.

const LSOF_MS = 30_000;

/** Every path the user's own programs hold (another user's cannot be read), or null when the system does not say. */
async function heldPaths(platform: NodeJS.Platform, procDir: string): Promise<Set<string> | null> {
  if (platform === 'linux') {
    const held = new Set<string>();
    const pids = (await readdir(procDir).catch(() => [])).filter((name) => /^\d+$/.test(name));
    if (pids.length === 0) return null;
    for (const pid of pids) {
      const dir = join(procDir, pid);
      const fds = await readdir(join(dir, 'fd')).catch(() => []);
      for (const link of await Promise.all(['cwd', 'exe', ...fds.map((fd) => join('fd', fd))].map((name) => readlink(join(dir, name)).catch(() => '')))) if (link.startsWith('/')) held.add(link);
    }
    return held;
  }
  if (platform === 'darwin') {
    // lsof fails when one program could not be read, and still lists the others.
    const out = await new Promise<string>((done) => execFile('/usr/sbin/lsof', ['-w', '-n', '-P', '-u', String(process.getuid?.() ?? 0), '-F', 'n'], { timeout: LSOF_MS, maxBuffer: 64 * 1024 * 1024 }, (_err, text) => done(text)));
    const held = new Set(out.split('\n').filter((line) => line.startsWith('n/')).map((line) => line.slice(1)));
    return held.size > 0 ? held : null;
  }
  return null;
}

/**
 * Those of `folders` (real paths) a program is in. Windows has no cheap way to tell, and refuses to move a folder in
 * use: none there. Elsewhere, when the system does not answer, all of them.
 */
export async function foldersInUse(folders: string[], platform = process.platform, procDir = '/proc'): Promise<Set<string>> {
  if (platform === 'win32') return new Set();
  const held = await heldPaths(platform, procDir);
  if (!held) return new Set(folders);
  return new Set(folders.filter((folder) => [...held].some((path) => path === folder || path.startsWith(`${folder}${sep}`))));
}
