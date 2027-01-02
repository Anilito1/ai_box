import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { cleanupVerdict, firstFree, isRegenerated, isReinstalled, isSafeBranch, mayBeResult, treeNames, type KeepReason } from '../shared/parallel';
import { SCRATCH_DIR, SCRATCH_IGNORE, SCRATCH_PARENT } from '../shared/purge';
import { contentIn, contentOnRemote, git } from './git';
import { realPath, repoOf, samePath } from './repos';
import { parseStatus, repoState, STATUS_ARGS } from './scm';
import { shareCommand } from './sharedDeps';

// Worktrees the hub makes for workers that would otherwise write in a folder another worker writes in: next to the
// repo's main folder, on a new branch from origin's default branch, removed when the worker closes if nothing is lost.

/** A worktree the hub made, as state.json keeps it. */
export interface WorkTree {
  /** Main folder of the repo. */
  repo: string;
  /** Checkout it was made for (the post's folder or the worker's), where the user installs the dependencies. */
  source: string;
  path: string;
  branch: string;
  /** Commit it was made from, and the ref that pointed there ("origin/main"; empty: the source's HEAD). */
  base: string;
  baseRef: string;
  state: 'active' | 'kept' | 'removed';
  /** Why it was kept at the last close. */
  kept: KeepReason[];
  /** Where its scratch folders went when it was removed. */
  scratch?: string[];
}

const NETWORK_MS = 60_000;
const CHECKOUT_MS = 180_000;
const INSTALL_MS = 15 * 60_000;
const ok = () => true;
const no = () => false;

const originUrl = async (repo: string) => (await git(repo, ['remote', 'get-url', 'origin']).catch(() => '')).trim();

const fetches = new Map<string, { at: number; run: Promise<boolean>; settled: boolean }>();

/**
 * origin, fetched with the hub's sign-in and none of the repo's hooks; false offline (the last known refs serve).
 * A fetch in flight is shared (two at once would fight over the same refs), a finished one younger than `maxAge` too.
 */
function fetchOrigin(repo: string, url: string, maxAge: number): Promise<boolean> {
  const key = repo.toLowerCase();
  const last = fetches.get(key);
  if (last && (!last.settled || Date.now() - last.at < maxAge)) return last.run;
  const entry = { at: Date.now(), settled: false, run: Promise.resolve(false) };
  entry.run = git(repo, ['fetch', '--quiet', '--no-tags', 'origin'], { timeout: NETWORK_MS, auth: url, hooks: false })
    .then(ok, no)
    .finally(() => (entry.settled = true));
  fetches.set(key, entry);
  return entry.run;
}

/** origin's default branch ("origin/main"), else origin/main or origin/master when one exists. */
async function defaultBase(repo: string): Promise<{ ref: string; oid: string } | null> {
  const head = (await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim();
  for (const ref of [...new Set([head, 'origin/main', 'origin/master'])]) {
    if (!/^origin\/[\w.-]+(?:\/[\w.-]+)*$/.test(ref)) continue;
    const oid = (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/${ref}^{commit}`]).catch(() => '')).trim();
    if (oid) return { ref, oid };
  }
  return null;
}

/** Refs a new branch would collide with: the same name, or a name that is a folder of it or holds it ("a" and "a/b"). */
const collides = (refs: string[], name: string) =>
  ['refs/heads/', 'refs/remotes/origin/'].some((prefix) => {
    const ref = `${prefix}${name}`;
    return refs.some((r) => r === ref || r.startsWith(`${ref}/`) || ref.startsWith(`${r}/`));
  });

export interface NewTree {
  tree: WorkTree;
  /** The worker's folder: the worktree, or the same subfolder its source folder is in. */
  cwd: string;
  /** origin could not be fetched: the worktree starts from the last known state. */
  stale: boolean;
}

/**
 * A worktree of the repo holding `folder` for `post` (empty for an ad-hoc worker) and `topic`, from a fresh origin
 * default branch, else from the folder's HEAD when the repo has no origin. Names are slugs, checked again here: no
 * argument git receives can read as an option.
 */
export async function makeTree(folder: string, post: string, topic: string): Promise<NewTree> {
  const where = repoOf(folder);
  if (!where) throw new Error('no-repo');
  const repo = where.main;
  const url = await originUrl(repo);
  const fetched = url ? await fetchOrigin(repo, url, 30_000) : true;
  const base = url ? await defaultBase(repo) : null;
  const baseOid = base?.oid ?? (await git(where.checkout, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).trim();
  const refs = (await git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'])).split('\n').filter(Boolean);
  const names = treeNames(basename(repo), post, topic);
  // A branch named like the prefix ("crm", "hub") makes "<prefix>/…" impossible: a flat "hub-…" name instead.
  const prefix = names.branch.split('/')[0];
  const flat = refs.some((r) => r === `refs/heads/${prefix}` || r === `refs/remotes/origin/${prefix}`);
  const branch = firstFree(flat ? `hub-${post ? `${post}-` : ''}${topic || 'work'}` : names.branch, (b) => collides(refs, b));
  // A folder git still lists (deleted by hand, never pruned) is refused by `worktree add` too.
  const listed = (await listTrees(repo)).map((w) => w.path.toLowerCase());
  const taken = (f: string) => existsSync(join(dirname(repo), f)) || listed.includes(resolve(dirname(repo), f).toLowerCase());
  const path = join(dirname(repo), firstFree(names.folder, taken));
  if (!isSafeBranch(branch) || !/^[0-9a-f]{40,64}$/.test(baseOid)) throw new Error('bad-name');
  // --no-track: a plain `git push` cannot land on main; the worker pushes its own branch with -u.
  await git(repo, ['worktree', 'add', '--no-track', '-b', branch, path, baseOid], { timeout: CHECKOUT_MS, hooks: false });
  const sub = relative(where.checkout, realPath(folder));
  return {
    tree: { repo, source: where.checkout, path, branch, base: baseOid, baseRef: base?.ref ?? '', state: 'active', kept: [] },
    cwd: sub && !sub.startsWith('..') ? join(path, sub) : path,
    stale: !fetched,
  };
}

/** Isolate every writable folder, reusing a worktree for folders from the same checkout. */
export async function makeTrees(folders: string[], post: string, topic: string): Promise<{ primary: NewTree; extraDirs: string[]; trees: WorkTree[] }> {
  const made = new Map<string, NewTree>(), dirs: string[] = [];
  try {
    for (const folder of folders) {
      const where = repoOf(folder);
      if (!where) throw new Error('Cannot isolate a writable folder outside a Git checkout');
      const key = realPath(where.checkout).toLowerCase();
      let tree = made.get(key);
      if (!tree) {
        tree = await makeTree(folder, post, topic);
        made.set(key, tree);
      }
      const sub = relative(where.checkout, realPath(folder));
      if (sub.startsWith('..')) throw new Error('Writable folder escapes its checkout');
      dirs.push(sub ? join(tree.tree.path, sub) : tree.tree.path);
    }
    const primary = made.values().next().value;
    if (!primary) throw new Error('No writable folder');
    return { primary: { ...primary, cwd: dirs[0] }, extraDirs: dirs.slice(1), trees: [...made.values()].map(entry => entry.tree) };
  } catch (error) {
    for (const entry of made.values()) await retireTree(entry.tree, () => true);
    throw error;
  }
}

/** `git worktree list --porcelain -z`: each worktree's folder, branch and lock. */
export async function listTrees(repo: string): Promise<{ path: string; branch: string; locked: boolean; prunable: boolean }[]> {
  const out: { path: string; branch: string; locked: boolean; prunable: boolean }[] = [];
  for (const line of (await git(repo, ['worktree', 'list', '--porcelain', '-z'])).split('\0')) {
    if (line.startsWith('worktree ')) out.push({ path: resolve(line.slice(9)), branch: '', locked: false, prunable: false });
    else if (line.startsWith('branch ') && out.length) out[out.length - 1].branch = line.slice(7);
    else if ((line === 'locked' || line.startsWith('locked ')) && out.length) out[out.length - 1].locked = true;
    else if ((line === 'prunable' || line.startsWith('prunable ')) && out.length) out[out.length - 1].prunable = true;
  }
  return out;
}

/** Most file names given for a worktree kept for its ignored files; one more is looked for, to say there are others. */
export const NAMED_FILES = 5;

/** What `read` gives, or null when the file is gone. */
const unlessGone = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });

/** Whether the main folder holds the same content at the same place. */
async function sameInMain(t: WorkTree, file: string, size: number): Promise<boolean> {
  const there = join(t.repo, file);
  const main = await lstat(there).catch(() => null);
  if (!main?.isFile() || main.size !== size) return false;
  return Promise.all([readFile(join(t.path, file)), readFile(there)]).then(([a, b]) => a.equals(b), no);
}

/**
 * What git ignores in a worktree and would go with it: its scratch folders that hold files, and the files the main
 * folder does not hold as they are. What a tool makes again (dependencies, build output) is passed over, and so are
 * links: they hold nothing. Stops once there are enough files to name: the worktree stays for one. `results`: what is
 * passed over and may still be a worker's result.
 */
async function onlyHere(t: WorkTree, passOver: (path: string) => boolean): Promise<{ files: string[]; scratch: string[]; results: string[] }> {
  const files: string[] = [];
  const scratch: string[] = [];
  const results: string[] = [];
  const differs = async (path: string): Promise<boolean> => {
    const stat = await unlessGone(lstat(join(t.path, path)));
    if (stat?.isFile()) return !(await sameInMain(t, path, stat.size));
    if (stat?.isDirectory()) for (const name of (await unlessGone(readdir(join(t.path, path)))) ?? []) if (await differs(`${path}/${name}`)) return true;
    return false;
  };
  const seen = new Set<string>();
  const visit = async (path: string): Promise<void> => {
    // git may name a folder and, apart, what is in it.
    if (!path || seen.has(path) || files.length > NAMED_FILES) return;
    seen.add(path);
    if (passOver(path)) {
      if (mayBeResult(path) && (await differs(path))) results.push(path);
      return;
    }
    const here = join(t.path, path);
    const inAibox = basename(dirname(here)) === SCRATCH_PARENT;
    if (inAibox && basename(here) === '.gitignore') return;
    const stat = await unlessGone(lstat(here));
    if (stat?.isDirectory()) {
      if (inAibox && basename(here) === basename(SCRATCH_DIR)) {
        if (holdsFiles(here)) scratch.push(here);
        return;
      }
      for (const name of (await unlessGone(readdir(here))) ?? []) await visit(`${path}/${name}`);
    } else if (stat?.isFile() && !(await sameInMain(t, path, stat.size))) files.push(path);
  };
  const ignored = await git(t.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  for (const path of ignored.split('\0')) await visit(path.replace(/\/$/, ''));
  return { files, scratch, results };
}

/** At least one file in a folder, at any depth (each launch makes an empty scratch folder). */
const holdsFiles = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).some((e) => !e.isDirectory() || holdsFiles(join(dir, e.name)));

/** Renames a folder. Windows refuses while a file in it is open: the worker's processes take a few seconds to let go. */
async function renameFolder(from: string, to: string): Promise<void> {
  for (let left = process.platform === 'win32' ? 6 : 0; ; left--) {
    try {
      return renameSync(from, to);
    } catch (err) {
      if (left === 0 || !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/**
 * Moves the scratch folders of a worktree about to go to the scratch folder of the repo's main folder, under the
 * worktree's name. Renamed, never copied: at once, on the same disk or not at all; a name already taken is never
 * reused. All of them or none. `undo` puts them back; `to` then holds those that could not go back. `results` go
 * together in one more folder, each at its place.
 */
async function moveScratch(t: WorkTree, folders: string[], results: string[]): Promise<{ ok: boolean; to: () => string[]; undo: () => Promise<void> }> {
  let moved: { from: string; to: string }[] = [];
  let kept = '';
  const to = () => [...new Set(moved.map((m) => (kept && m.to.startsWith(kept + sep) ? kept : m.to)))];
  const undo = async () => {
    const stuck: typeof moved = [];
    for (const m of moved) await renameFolder(m.to, m.from).catch(() => stuck.push(m));
    moved = stuck;
  };
  try {
    const root = join(t.repo, SCRATCH_DIR);
    const free = (name: string) => join(root, firstFree(name, (n) => !!lstatSync(join(root, n), { throwIfNoEntry: false })));
    if (folders.length + results.length > 0) {
      mkdirSync(root, { recursive: true });
      const ignore = join(t.repo, SCRATCH_PARENT, '.gitignore');
      if (!existsSync(ignore)) writeFileSync(ignore, SCRATCH_IGNORE);
    }
    for (const from of folders) {
      const target = free(basename(t.path));
      await renameFolder(from, target);
      moved.push({ from, to: target });
    }
    if (results.length > 0) kept = free(`${basename(t.path)}-results`);
    for (const path of results) {
      const [from, target] = [join(t.path, path), join(kept, path)];
      mkdirSync(dirname(target), { recursive: true });
      await renameFolder(from, target);
      moved.push({ from, to: target });
    }
  } catch {
    await undo();
    return { ok: false, to, undo };
  }
  return { ok: true, to, undo };
}

export interface Retired {
  removed: boolean;
  why: KeepReason[];
  /** Where its scratch folders are now, when they were moved out of it. */
  scratch?: string[];
  /** Kept for `ignored`: these files, relative to the worktree; more than NAMED_FILES: there may be others still. */
  files?: string[];
}

/**
 * Removes the worktree of a closed worker when nothing would be lost (shared/parallel.ts decides), after a fetch so
 * a branch merged upstream counts as merged; `canRemove` is asked last (the worker may have started again). Git
 * removes it without --force: a file changed meanwhile still keeps it. Its workers' scratch files move to the main folder,
 * with what exists only in its out/, build/ and logs: a build's output, or the report that was asked for.
 * `unasked`: nobody closed the worker just now (a start of the app): a build's output or a log found only there keeps it too.
 * `trash`: the folder goes to the system's trash rather than away, where there is one.
 */
export async function retireTree(t: WorkTree, canRemove: () => boolean | Promise<boolean>, unasked = false, trash?: (path: string) => Promise<void>): Promise<Retired> {
  try {
    return await retire(t, canRemove, unasked ? isReinstalled : isRegenerated, trash);
  } catch {
    // The repo moved, or git refused to answer: nothing is touched.
    return { removed: false, why: ['unknown'] };
  }
}

/** What retireTree would say of a worktree nobody just closed, without touching it: no reason, it can go. */
export async function judgeTree(t: WorkTree): Promise<Pick<Retired, 'why' | 'files'>> {
  try {
    const { verdict, files } = await examine(t, isReinstalled);
    return { why: verdict.why, files };
  } catch {
    return { why: ['unknown'] };
  }
}

/** The branch-off commit of a worktree found on the disk, as makeTree would have kept it; empty when git cannot tell. */
export async function treeBase(repo: string, branch: string): Promise<{ oid: string; ref: string }> {
  const base = await defaultBase(repo);
  const oid = (await git(repo, ['merge-base', `refs/heads/${branch}`, base?.oid ?? 'HEAD']).catch(() => '')).trim();
  return { oid, ref: base?.ref ?? '' };
}

/** When a worktree was last worked on, as its folder and git's own notes on it say; 0 when nothing tells. */
export async function touchedAt(path: string): Promise<number> {
  const dir = (await git(path, ['rev-parse', '--absolute-git-dir']).catch(() => '')).trim();
  const seen = [path, ...(dir ? ['HEAD', 'index', 'logs/HEAD'].map((name) => join(dir, name)) : [])];
  return Math.max(...(await Promise.all(seen.map((file) => lstat(file).then((s) => s.mtimeMs, () => 0)))));
}

/** Names of changed files and commit subjects given for a worktree: enough to tell what it was for. */
const STATE_NAMES = 12;

/** A worktree as it stands, read on this computer alone: what an opinion on it is about (main/purgeTriage.ts). */
export interface TreeState {
  /** git still lists the folder as a worktree of its repo. */
  registered: boolean;
  locked: boolean;
  operation: boolean;
  /** Files changed or new, not committed, and the first of their names. */
  changes: number;
  changed: string[];
  /**
   * Commits of HEAD and of its branch on no remote branch, by themselves or by their content. Stricter than what
   * removes a worktree, where a commit another local branch holds is safe. Without a remote: not in the main branch.
   */
  unpushed: number;
  /** The main branch, and whether it holds everything the worktree's commits bring; null when there is none to compare with. */
  main: string;
  merged: boolean | null;
  /** Subjects of its commits the main branch does not hold, latest first. */
  subjects: string[];
  /** What git ignores and only this folder holds: files, scratch folders, and outputs that may be a result. */
  files: string[];
  scratch: string[];
  results: string[];
  /** Changes with any of this: an opinion given on another print is out of date. */
  print: string;
}

/** The repo's main branch: origin's, or the local main or master where there is no remote. */
async function mainBranch(repo: string): Promise<string> {
  const base = await defaultBase(repo);
  if (base) return `refs/remotes/${base.ref}`;
  for (const ref of ['refs/heads/main', 'refs/heads/master']) if (await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then(ok, no)) return ref;
  return '';
}

/** Reads a worktree's state without the network and without changing anything; null when git cannot tell. */
export async function treeState(t: WorkTree): Promise<TreeState | null> {
  try {
    const mine = (await listTrees(t.repo)).find((w) => samePath(w.path, t.path));
    const status = await git(t.path, [...STATUS_ARGS, '--untracked-files=all']);
    const { files: changed, total: changes } = parseStatus(status, STATE_NAMES);
    const operation = repoState((await git(t.path, ['rev-parse', '--absolute-git-dir'])).trim()) !== '';
    const oid = async (ref: string) => (await git(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '')).trim();
    const head = (await git(t.path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '')).trim();
    const tip = await oid(`refs/heads/${t.branch}`);
    const tips = [...new Set([head, tip])].filter(Boolean);
    const remote = (await git(t.repo, ['remote'])).trim() !== '';
    const main = await mainBranch(t.repo);
    const count = async (not: string[]) => (tips.length ? Number((await git(t.repo, ['rev-list', '--count', ...tips, ...not])).trim()) : 0);
    const held = async (holds: (rev: string) => Promise<boolean>) => (await Promise.all(tips.map(holds))).every(Boolean);
    const ahead = main ? await count(['--not', main]) : 0;
    const merged = main ? ahead === 0 || (await held((rev) => contentIn(t.repo, main, rev))) : null;
    let unpushed = remote ? await count(['--not', '--remotes']) : merged ? 0 : await count(main ? ['--not', main] : []);
    if (remote && unpushed > 0 && (await held((rev) => contentOnRemote(t.repo, rev)))) unpushed = 0;
    const subjects = tips.length && main && ahead > 0 ? (await git(t.repo, ['log', '--format=%s', `--max-count=${STATE_NAMES}`, ...tips, '--not', main])).split('\n').filter(Boolean) : [];
    const { files, scratch, results } = await onlyHere(t, isReinstalled);
    // A change inside a file already changed leaves the status as it was: its date tells.
    const dates = await Promise.all(parseStatus(status, Infinity).files.map((f) => lstat(join(t.path, f.path)).then((s) => `${f.path}:${s.size}:${s.mtimeMs}`, () => `${f.path}:-`)));
    // Without the "# branch" lines: a fetch moves them while nothing changed here.
    const entries = status.split('\0').filter((line) => !line.startsWith('# '));
    const print = createHash('sha256')
      .update(JSON.stringify([!!mine, mine?.branch ?? '', head, tip, operation, entries, dates, files, scratch, results, await touchedAt(t.path)]))
      .digest('hex');
    return { registered: !!mine, locked: !!mine?.locked, operation, changes, changed: changed.map((f) => f.path), unpushed, main: main.replace(/^refs\/(?:heads|remotes)\//, ''), merged, subjects, files, scratch, results, print };
  } catch {
    return null;
  }
}

async function examine(t: WorkTree, passOver: (path: string) => boolean) {
  const url = await originUrl(t.repo);
  if (url) await fetchOrigin(t.repo, url, 0);
  const exists = existsSync(t.path);
  const trees = await listTrees(t.repo);
  const mine = trees.find((w) => samePath(w.path, t.path));
  const branchRef = `refs/heads/${t.branch}`;
  const branchExists = await git(t.repo, ['rev-parse', '--verify', '--quiet', branchRef]).then(ok, no);
  let changes = 0;
  let operation = false;
  let head = '';
  let files: string[] = [];
  let scratch: string[] = [];
  let results: string[] = [];
  if (exists) {
    // New files count whatever the user's status.showUntrackedFiles says: they would be lost with the folder.
    changes = parseStatus(await git(t.path, [...STATUS_ARGS, '--untracked-files=normal']), 0).total;
    operation = repoState((await git(t.path, ['rev-parse', '--absolute-git-dir'])).trim()) !== '';
    head = (await git(t.path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '')).trim();
    ({ files, scratch, results } = await onlyHere(t, passOver));
  }
  // Commits of HEAD and of the branch that no remote branch, no other local branch and not the base holds.
  const tips = [head, branchExists ? branchRef : ''].filter(Boolean);
  let unpushed = tips.length
    ? Number((await git(t.repo, ['rev-list', '--count', ...tips, '--not', '--remotes', `--exclude=${t.branch}`, '--branches', t.base])).trim()) || 0
    : 0;
  // Rebased or squashed onto a remote branch: the commits differ, their content is there, nothing would be lost.
  if (unpushed > 0 && (await Promise.all(tips.map((tip) => contentOnRemote(t.repo, tip)))).every(Boolean)) unpushed = 0;
  const verdict = cleanupVerdict({
    exists,
    changes,
    operation,
    locked: !!mine?.locked,
    ignored: files.length,
    unpushed,
    branchExists,
    branchElsewhere: trees.some((w) => w.branch === branchRef && !samePath(w.path, t.path)),
  });
  return { exists, trees, mine, branchRef, files, scratch, results, verdict };
}

async function retire(t: WorkTree, canRemove: () => boolean | Promise<boolean>, passOver: (path: string) => boolean, trash?: (path: string) => Promise<void>): Promise<Retired> {
  const { exists, trees, mine, branchRef, files, scratch, results, verdict } = await examine(t, passOver);
  if (!verdict.removeTree || !(await canRemove())) return { removed: false, why: verdict.why, files };
  // Only a folder git lists as a worktree of this repo is ever deleted: anything else at that path is left alone.
  if (exists && !mine) return { removed: false, why: ['unknown'] };
  let leftover = false;
  const moved = await moveScratch(t, scratch, results);
  if (!moved.ok) return { removed: false, why: ['scratch'], scratch: moved.to() };
  if (exists) {
    try {
      // git removes ignored files without a word: looked for again at the last moment, one may have come meanwhile.
      const late = await onlyHere(t, passOver);
      if (late.files.length > 0 || late.scratch.length > 0 || late.results.length > 0) {
        await moved.undo();
        return { removed: false, why: ['ignored'], files: late.files, scratch: moved.to() };
      }
      // That took a while: the worker may have been written to since it was asked.
      if (!(await canRemove())) {
        await moved.undo();
        return { removed: false, why: [], scratch: moved.to() };
      }
      leftover = (await trashTree(t, trash)) ? false : await removeTree(t);
    } catch {
      await moved.undo();
      // Git refused before touching anything (a file changed meanwhile): kept, nothing lost.
      return { removed: false, why: ['inUse'], scratch: moved.to() };
    }
  } else if (!trees.some((w) => w.prunable && !samePath(w.path, t.path))) {
    // Prune forgets every worktree whose folder is gone: only when this one is the only such worktree (another one may
    // sit on a disk that is not plugged in).
    await git(t.repo, ['worktree', 'prune']);
  }
  // Only the branch the hub made for this worktree, still the one it holds.
  if (verdict.deleteBranch && (!mine || mine.branch === branchRef)) await git(t.repo, ['branch', '-D', t.branch]).catch(() => undefined);
  // Forgotten by git, its work safe, but part of its folder still there: `inUse` says so.
  return { removed: true, why: leftover ? ['inUse'] : verdict.why, scratch: moved.to() };
}

/**
 * Puts the folder in the system's trash, then has git forget it. False when there is no trash for it and git may delete
 * it instead. Windows refuses a folder in use as a whole, where deleting would take part of it: it then stays. So does
 * one with submodules, which git never removes by itself.
 */
async function trashTree(t: WorkTree, trash?: (path: string) => Promise<void>): Promise<boolean> {
  if (!trash || existsSync(join(t.path, '.gitmodules'))) return false;
  try {
    await trash(t.path);
  } catch (err) {
    if (process.platform === 'win32') throw err;
  }
  if (existsSync(t.path)) return false;
  await git(t.repo, ['worktree', 'remove', t.path]).catch(() => undefined);
  return true;
}

/**
 * `git worktree remove`, which refuses a worktree with changes. Once it started deleting, git forgets the worktree
 * even when a file or the folder itself is still open (the worker's processes take a few seconds to let go): what is
 * left is committed or ignored, so the hub finishes the job, retrying for a while. True when part of it stays.
 * Git may also succeed and leave what it could not delete (a junction in node_modules): finished the same way; a link
 * is removed, never followed.
 */
async function removeTree(t: WorkTree): Promise<boolean> {
  try {
    await git(t.repo, ['worktree', 'remove', t.path], { timeout: CHECKOUT_MS });
    if (!existsSync(t.path)) return false;
  } catch (err) {
    if ((await listTrees(t.repo)).some((w) => samePath(w.path, t.path))) throw err;
  }
  return rm(t.path, { recursive: true, force: true, maxRetries: 6, retryDelay: 1000 }).then(no, ok);
}

// ---------- dependencies ----------

export interface InstallPlan {
  tool: 'npm' | 'pnpm' | 'yarn' | 'bun';
  args: string[];
}

/**
 * How to install a new worktree's dependencies, when its repo installs them (the checkout it came from has a
 * node_modules) and pins them (a lockfile: an install never rewrites it). Null when there is nothing to do.
 */
export function installPlan(t: WorkTree): InstallPlan | null {
  const has = (name: string) => existsSync(join(t.path, name));
  if (!has('package.json') || has('node_modules') || !existsSync(join(t.source, 'node_modules'))) return null;
  if (has('pnpm-lock.yaml')) return { tool: 'pnpm', args: ['install', '--frozen-lockfile', '--prefer-offline'] };
  if (has('bun.lock') || has('bun.lockb')) return { tool: 'bun', args: ['install', '--frozen-lockfile'] };
  if (has('yarn.lock')) return { tool: 'yarn', args: has('.yarnrc.yml') ? ['install', '--immutable'] : ['install', '--frozen-lockfile', '--prefer-offline'] };
  if (has('package-lock.json')) return { tool: 'npm', args: ['ci', '--prefer-offline', '--no-audit', '--no-fund'] };
  return null;
}

export const planText = (p: InstallPlan) => `${p.tool} ${p.args.join(' ')}`;

/**
 * Installs a worktree's dependencies: the source's own copied when that gives the same (sharedDeps.ts), else the plan,
 * its output kept to the last lines. On Windows the package managers are .cmd scripts, which only run through the
 * shell: the command line is the plan's own constant words, never a path or a name.
 */
export function runInstall(t: WorkTree, plan: InstallPlan, env: Record<string, string>): { done: Promise<{ ok: boolean; ms: number; output: string }>; kill: () => void } {
  const started = Date.now();
  const win = process.platform === 'win32';
  let output = '';
  let ended = false;
  let child: ChildProcess | null = null;
  const run = (command: string, args: string[]) =>
    new Promise<boolean>((resolveRun) => {
      // cmd.exe would run an npm.cmd sitting in the worktree itself before the real one: never from the current folder.
      child = win
        ? spawn([command, ...args].join(' '), { cwd: t.path, env: { ...env, NoDefaultCurrentDirectoryInExePath: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: true })
        : spawn(command, args, { cwd: t.path, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const keep = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-4000));
      child.stdout?.on('data', keep);
      child.stderr?.on('data', keep);
      // A tool that cannot start may report only its error, without a close.
      child.on('error', (err) => {
        output += `\n${err.message}`;
        resolveRun(false);
      });
      child.on('close', (code) => resolveRun(code === 0));
    });
  const kill = () => {
    ended = true;
    if (!child || child.exitCode !== null || !child.pid) return;
    // The whole tree: npm starts node, which starts the packages' scripts.
    if (win) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }
  };
  const timer = setTimeout(kill, INSTALL_MS);
  const install = async () => {
    const copy = plan.tool === 'npm' ? await shareCommand(t.source, t.path) : null;
    if (copy && !ended) {
      const modules = join(t.path, 'node_modules');
      if (await run(copy.command, copy.args)) {
        // Caches name the folder they were made in.
        await Promise.all(['.cache', '.vite'].map((name) => rm(join(modules, name), { recursive: true, force: true })));
        return true;
      }
      await rm(modules, { recursive: true, force: true });
      output = '';
    }
    return !ended && (await run(plan.tool, plan.args));
  };
  const done = install()
    .catch((err: unknown) => {
      output += `\n${err instanceof Error ? err.message : String(err)}`;
      return false;
    })
    .then((ok) => {
      clearTimeout(timer);
      return { ok, ms: Date.now() - started, output: output.trim() };
    });
  return { done, kill };
}
