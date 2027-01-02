import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { OldTreesCleaned, OldTreesView, OldTreeView } from '../shared/oldTrees';
import { isSafeBranch, KEEP_REASONS, type KeepReason } from '../shared/parallel';
import { foldersInUse } from './folderUse';
import { realPath, samePath } from './repos';
import { judgeTree, listTrees, retireTree, touchedAt, treeBase, treeState, type Retired, type TreeState, type WorkTree } from './worktrees';

// Worktrees whose worker is gone from the list: nothing pointed at them any more, they stayed on the disk for good. Kept
// here, looked at again once a day by the very rule that closes a worker's worktree (retireTree, never forced), and
// shown in "Ephemeral files" with the reason of those that stay.
//
// Earlier versions kept no list: theirs are found once on the disk, by their place and their branch. Some may have been
// made by hand, so none goes before the user has seen the list and said yes.

const FILE = 'old-worktrees.json';
export const DAY_MS = 24 * 3_600_000;

export interface OldTree extends WorkTree {
  worker: string;
  /** Found on the disk rather than handed over by a worker that left: goes only once agreed to, and to the trash. */
  found: boolean;
  agreed: boolean;
  never: boolean;
  why: KeepReason[] | null;
  files: string[];
  bytes: number | null;
  touchedAt: number;
}

interface Saved {
  version: 1;
  /** The disk was searched for the worktrees of earlier versions. */
  searched: boolean;
  /** The user answered about them, or there was none to ask about. */
  answered: boolean;
  trees: OldTree[];
}

/** One of them as the window shows it, and as git sees it right now (null: it could not tell). */
export interface TreeLook {
  view: OldTreeView;
  state: TreeState | null;
}

export interface OldTreesOptions {
  dataDir: string;
  /** A new install: no earlier version left anything. */
  fresh: boolean;
  /** Main folders of the repos the hub knows, and the branch prefixes of its posts. */
  repos: () => string[];
  posts: () => string[];
  /** Why the sessions still need it (a worker, a post, a service, someone at work in its repo), or null. */
  hold: (tree: WorkTree) => KeepReason | null;
  /** Worktrees that still belong to a session: never listed here. */
  owned: () => string[];
  trash: (path: string) => Promise<void>;
  changed: (view: OldTreesView) => void;
  inUse?: (folders: string[]) => Promise<Set<string>>;
  now?: () => number;
}

const valid = (t: OldTree): boolean =>
  [t.repo, t.source, t.path].every((p) => typeof p === 'string' && isAbsolute(p)) &&
  samePath(dirname(t.path), dirname(t.repo)) &&
  !samePath(t.path, t.repo) &&
  typeof t.branch === 'string' &&
  isSafeBranch(t.branch) &&
  /^[0-9a-f]{40,64}$/.test(t.base);

function load(file: string, fresh: boolean): Saved {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<Saved>;
    const trees = (Array.isArray(raw.trees) ? raw.trees : []).filter(valid).map((t) => ({
      ...t,
      state: 'kept' as const,
      worker: String(t.worker ?? ''),
      // Anything unsure needs the user's yes.
      found: t.found !== false,
      agreed: t.agreed === true,
      never: t.never === true,
      why: Array.isArray(t.why) ? t.why.filter((w) => KEEP_REASONS.includes(w)) : null,
      files: Array.isArray(t.files) ? t.files.map(String) : [],
      bytes: typeof t.bytes === 'number' ? t.bytes : null,
      touchedAt: Number(t.touchedAt) || 0,
    }));
    return { version: 1, searched: raw.searched === true, answered: raw.answered === true, trees };
  } catch {
    return { version: 1, searched: fresh, answered: fresh, trees: [] };
  }
}

/** Space a folder takes: `du` where there is one, a walk elsewhere. Copies that share their blocks count whole. */
export async function folderBytes(path: string): Promise<number> {
  if (process.platform !== 'win32') {
    const out = await new Promise<string>((done) => execFile('du', ['-sk', path], { timeout: 120_000 }, (_err, text) => done(text ?? '')));
    const kb = Number(/^\d+/.exec(out)?.[0]);
    if (kb > 0) return kb * 1024;
  }
  let bytes = 0;
  for (const e of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) bytes += await folderBytes(join(path, e.name));
    else if (e.isFile()) bytes += await lstat(join(path, e.name)).then((s) => s.size, () => 0);
  }
  return bytes;
}

export class OldTrees {
  private readonly file: string;
  private readonly saved: Saved;
  private readonly now: () => number;
  /** One look or clean-up at a time: two git commands on a repo fight over its locks. */
  private running: Promise<unknown> = Promise.resolve();
  private busy = 0;

  constructor(private readonly opts: OldTreesOptions) {
    this.file = join(opts.dataDir, FILE);
    this.saved = load(this.file, opts.fresh);
    this.now = opts.now ?? Date.now;
  }

  view(): OldTreesView {
    const trees = this.saved.trees.filter((t) => existsSync(t.path)).map((t) => this.viewOf(t));
    return { trees, ask: !this.saved.answered && this.busy === 0 && trees.some((t) => !t.never && t.why?.length === 0), busy: this.busy > 0 };
  }

  private viewOf(t: OldTree): OldTreeView {
    return { path: t.path, name: basename(t.path), repo: basename(t.repo), branch: t.branch, worker: t.worker, bytes: t.bytes, touchedAt: t.touchedAt, why: t.why, files: t.files, never: t.never };
  }

  /** The main folder of the repo one belongs to; empty when it is not in the list. */
  repoOf(path: string): string {
    return this.saved.trees.find((t) => t.path === path)?.repo ?? '';
  }

  /** The worktrees of a worker that leaves the list. */
  add(trees: WorkTree[], worker: string): void {
    const fresh = trees.filter((t) => t.state !== 'removed' && !this.saved.trees.some((o) => samePath(o.path, t.path)));
    if (fresh.length === 0) return;
    this.saved.trees.push(...fresh.map((t): OldTree => ({ ...t, state: 'kept', worker, found: false, agreed: true, never: false, why: null, files: [], bytes: null, touchedAt: 0 })));
    this.save();
  }

  /** Once a day: the disk is searched the first time, then every worktree of the list is looked at, and goes if it can. */
  look(): Promise<void> {
    return this.oneAtATime(async () => {
      if (!this.saved.searched) await this.search();
      for (const t of [...this.saved.trees]) await this.settle(t, t.agreed);
    });
  }

  /**
   * What the code knows of some of them, for an opinion (purgeTriage.ts). `fresh`: each is judged first, as look()
   * does, origin asked; else read on this computer alone. One left alone for good, or gone, is not in the answer.
   */
  facts(paths: string[], fresh: boolean): Promise<Map<string, TreeLook>> {
    return this.oneAtATime(async () => {
      const out = new Map<string, TreeLook>();
      for (const t of this.saved.trees.filter((o) => paths.includes(o.path) && !o.never)) {
        if (fresh) await this.settle(t, false);
        if (!this.saved.trees.includes(t) || !existsSync(t.path)) continue;
        out.set(t.path, { view: this.viewOf(t), state: await treeState(t) });
      }
      return out;
    });
  }

  /**
   * The user's answer: `go` leave now, or once nothing keeps them; `leave` were unticked, never touched again.
   * `once`: now or not at all, one that stays is not put away later without being asked about again.
   */
  clean(go: string[], leave: string[], once = false): Promise<OldTreesCleaned> {
    const chosen = new Set(go);
    const before = new Map(this.saved.trees.map((t) => [t, t.agreed]));
    for (const t of this.saved.trees) {
      if (leave.includes(t.path)) Object.assign(t, { agreed: false, never: true });
      else if (chosen.has(t.path) && !t.never) t.agreed = true;
    }
    this.saved.answered = true;
    this.save();
    const done: OldTreesCleaned = { removed: 0, bytes: 0, kept: 0 };
    return this.oneAtATime(async () => {
      for (const t of this.saved.trees.filter((o) => chosen.has(o.path) && !o.never)) {
        if (await this.settle(t, true, true)) {
          done.removed++;
          done.bytes += t.bytes ?? 0;
        } else {
          done.kept++;
          if (once) t.agreed = before.get(t) ?? false;
        }
      }
      return done;
    });
  }

  /** "Later": asked no more, the list stays in the panel; nothing found on the disk goes without a yes. */
  later(): void {
    this.saved.answered = true;
    this.save();
  }

  /** Leaves a worktree alone for good, or takes that back: one found on the disk then waits for a yes again. */
  never(path: string, on: boolean): void {
    const t = this.saved.trees.find((o) => o.path === path);
    if (!t) return;
    t.never = on;
    t.agreed = !on && !t.found;
    this.save();
  }

  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    this.busy++;
    this.emit();
    const run = this.running.then(work).finally(() => {
      this.busy--;
      this.save();
    });
    this.running = run.catch(() => undefined);
    return run;
  }

  /** Checks one, and puts it away when allowed and nothing keeps it. True once gone. */
  private async settle(t: OldTree, mayGo: boolean, asked = false): Promise<boolean> {
    const owned = this.opts.owned().some((p) => samePath(p, t.path));
    if (!existsSync(t.path) || (owned && !t.never)) {
      // Deleted by hand (git forgets it at its next prune), or taken again by a worker.
      this.drop(t);
      return false;
    }
    if (owned) return false;
    t.bytes ??= await folderBytes(t.path);
    if (t.never) return false;
    const held = await this.held(t);
    let r: Pick<Retired, 'why' | 'files'> & { removed?: boolean };
    if (held) r = { why: [held] };
    else if (!mayGo) r = await judgeTree(t);
    // Asked again at the last moment: someone may have come to work there while git was looking.
    else r = await retireTree(t, async () => !t.never && !(await this.held(t)), true, t.found || asked ? this.opts.trash : undefined);
    if (r.removed) {
      this.drop(t);
      return true;
    }
    // Free to go but not gone: held at the last moment.
    t.why = mayGo && r.why.length === 0 ? [(await this.held(t)) ?? 'unknown'] : r.why;
    t.files = r.files ?? [];
    this.save();
    return false;
  }

  private async held(t: OldTree): Promise<KeepReason | null> {
    const claimed = this.opts.hold(t);
    if (claimed) return claimed;
    t.touchedAt = await touchedAt(t.path);
    if (this.now() - t.touchedAt < DAY_MS) return 'recent';
    const real = realPath(t.path);
    return (await (this.opts.inUse ?? foldersInUse)([real])).has(real) ? 'inUse' : null;
  }

  /** The worktrees earlier versions left: next to their repo, named after it, on a branch of the hub or of a post. */
  private async search(): Promise<void> {
    const prefixes = new Set(['hub', ...this.opts.posts()]);
    for (const repo of this.opts.repos()) {
      for (const w of await listTrees(repo).catch(() => [])) {
        const branch = w.branch.replace(/^refs\/heads\//, '');
        const [prefix, topic] = branch.split('/');
        if (!topic || !prefixes.has(prefix) || !isSafeBranch(branch)) continue;
        const beside = samePath(dirname(w.path), dirname(repo)) && basename(w.path).toLowerCase().startsWith(`${basename(repo).toLowerCase()}-`);
        if (!beside || !existsSync(w.path) || [...this.opts.owned(), ...this.saved.trees.map((t) => t.path)].some((p) => samePath(p, w.path))) continue;
        const base = await treeBase(repo, branch);
        if (!base.oid) continue;
        this.saved.trees.push({ repo, source: repo, path: resolve(w.path), branch, base: base.oid, baseRef: base.ref, state: 'kept', kept: [], worker: '', found: true, agreed: false, never: false, why: null, files: [], bytes: null, touchedAt: 0 });
      }
    }
    this.saved.searched = true;
    if (!this.saved.trees.some((t) => t.found)) this.saved.answered = true;
  }

  private drop(t: OldTree): void {
    this.saved.trees = this.saved.trees.filter((o) => o !== t);
    this.save();
  }

  private save(): void {
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved, null, 1));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // Not saved (disk full): the list is worked out again, and what had no yes still has none.
    }
    this.emit();
  }

  private emit(): void {
    this.opts.changed(this.view());
  }
}
