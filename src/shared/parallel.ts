import { slugify } from './team';

// Parallel work: extra instances of a post and the worktrees the hub makes for them. No Node and no DOM: the
// settings screen checks the limits with the same rules as the main process.

/** Instances of a post at the same time, its own worker included; and workers running at the same time. */
export const PARALLEL_DEFAULTS = { perPost: 3, maxWorkers: 8 } as const;
/** The numbers the settings offer; above them, only "no limit". */
export const PARALLEL_LIMITS = { perPost: { min: 1, max: 5 }, maxWorkers: { min: 1, max: 20 } } as const;
/** "No limit", as for the memory caps. */
export const NO_LIMIT = 0;
export interface Parallel {
  perPost: number;
  maxWorkers: number;
}
const TOPIC_MAX = 20;

const inRange = (v: unknown, r: { min: number; max: number }): v is number => v === NO_LIMIT || (Number.isInteger(v) && (v as number) >= r.min && (v as number) <= r.max);
export const isParallel = (v: unknown): v is Parallel => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return inRange(o.perPost, PARALLEL_LIMITS.perPost) && inRange(o.maxWorkers, PARALLEL_LIMITS.maxWorkers);
};

/**
 * The setting in config.json: "no limit" is a mark next to the highest number, since a version from before it refuses
 * 0 and would put both limits back to their defaults. That version reads the number and drops the mark.
 */
export function parallelToFile(p: Parallel): Parallel & { unlimited?: string[] } {
  const unlimited = (['perPost', 'maxWorkers'] as const).filter((k) => p[k] === NO_LIMIT);
  if (unlimited.length === 0) return p;
  return { perPost: p.perPost || PARALLEL_LIMITS.perPost.max, maxWorkers: p.maxWorkers || PARALLEL_LIMITS.maxWorkers.max, unlimited };
}

export function parallelFromFile(raw: unknown): unknown {
  const marks = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).unlimited : undefined;
  if (!Array.isArray(marks)) return raw;
  const none = (['perPost', 'maxWorkers'] as const).filter((k) => marks.includes(k));
  return { ...(raw as object), ...Object.fromEntries(none.map((k) => [k, NO_LIMIT])) };
}

/** What a new worker may not exceed: the workers running, then the instances of its post. */
export function capReached(i: { maxWorkers: number; running: number; perPost?: number; instances?: number }): 'workers' | 'post' | null {
  if (i.maxWorkers !== NO_LIMIT && i.running >= i.maxWorkers) return 'workers';
  if (i.perPost !== undefined && i.perPost !== NO_LIMIT && (i.instances ?? 0) >= i.perPost) return 'post';
  return null;
}

/** Subject of a worktree as a slug, without the post's own name in front ("brain-agenda" → "agenda" for brain). */
export function topicOf(raw: string, post = ''): string {
  const slug = slugify(raw, 40);
  const bare = post && slug.startsWith(`${post}-`) ? slug.slice(post.length + 1) : slug === post ? '' : slug;
  return bare.slice(0, TOPIC_MAX).replace(/-+$/, '');
}

/** `base`, else `base-2`, `base-3`…: the first one `taken` refuses not. */
export function firstFree(base: string, taken: (candidate: string) => boolean): string {
  let candidate = base;
  for (let i = 2; taken(candidate); i++) candidate = `${base}-${i}`;
  return candidate;
}

/** Lowercase slug segments joined by "/": never a leading dash, "..", a space or anything git or a shell reads. */
const SAFE_BRANCH = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;
export const isSafeBranch = (name: string) => name.length <= 120 && SAFE_BRANCH.test(name);

/**
 * Branch and folder name of a worktree: "<post>/<topic>" and "<repo>-<post>-<topic>" for an instance of a post,
 * "hub/<topic>" and "<repo>-<topic>" for an ad-hoc worker. The folder sits next to the repo's main folder; a repo
 * already named after the post does not get the name twice.
 */
export function treeNames(repoFolder: string, post: string, topic: string): { branch: string; folder: string } {
  const subject = topic || 'work';
  const repo = repoFolder.toLowerCase();
  const withPost = post && repo !== post && !repo.endsWith(`-${post}`);
  return { branch: post ? `${post}/${subject}` : `hub/${subject}`, folder: `${repoFolder}-${withPost ? `${post}-` : ''}${subject}` };
}

/** What git says of a worktree when its worker closes. */
export interface TreeFacts {
  /** Its folder is still there. */
  exists: boolean;
  /** Files changed and not committed (new files included; ignored ones such as node_modules aside). */
  changes: number;
  /** A merge, rebase, cherry-pick or revert left in progress. */
  operation: boolean;
  /** Locked with `git worktree lock`. */
  locked: boolean;
  /** Files git ignores (.env...) that the repo's main folder does not hold as they are: they exist only here. */
  ignored: number;
  /** Commits of HEAD and of its branch found on no remote branch and not in the base it was made from. */
  unpushed: number;
  /** Its branch still exists, and no other checkout has it. */
  branchExists: boolean;
  branchElsewhere: boolean;
}

/**
 * `ignored`: files git ignores, found only here; `scratch`: its workers' scratch files could not be moved out of it;
 * `inUse`: a file still open (git could not delete it, or a program works there); `repoBusy`: a worker of the same repo is
 * at work or was today, it may use this folder from its own; `recent`: worked on in the last day; `unknown`: git could
 * not tell, so it stays.
 */
export const KEEP_REASONS = ['changes', 'unpushed', 'operation', 'locked', 'ignored', 'scratch', 'inUse', 'shared', 'service', 'repoBusy', 'recent', 'unknown'] as const;
export type KeepReason = (typeof KEEP_REASONS)[number];

/** What git ignores and a tool writes again by itself (dependencies, build output, logs, caches): never a reason to keep a worktree. */
const REGENERATED_DIR =
  /(?:^|\/)(?:node_modules|bower_components|\.pnpm-store|\.yarn\/(?:cache|unplugged)|dist|build|out|target|coverage|__pycache__|\.?venv|\.(?:next|nuxt|output|svelte-kit|astro|angular|vite|turbo|cache|parcel-cache|wrangler|temp|tox|gradle|nyc_output|pytest_cache|mypy_cache|ruff_cache)|test-results|playwright-report)(?:\/|$)/;
const REGENERATED = /(?:^|\/)(?:[^/]+\.(?:tsbuildinfo|log|pyc)|next-env\.d\.ts|\.DS_Store|Thumbs\.db|\.(?:eslint|stylelint)cache|\.pnp\.[^/]+|install-state\.gz)$/;
export const isRegenerated = (path: string) => REGENERATED_DIR.test(path) || REGENERATED.test(path);

/** Of those, what never holds anything made by hand: dependencies and tool caches, not a build's output or a log. */
const REINSTALLED =
  /(?:^|\/)(?:(?:node_modules|bower_components|\.pnpm-store|\.yarn\/(?:cache|unplugged)|__pycache__|\.?venv|\.(?:next|nuxt|svelte-kit|astro|angular|vite|turbo|parcel-cache|tox|gradle|pytest_cache|mypy_cache|ruff_cache))(?:\/|$)|(?:[^/]+\.(?:tsbuildinfo|pyc)|next-env\.d\.ts|\.DS_Store|Thumbs\.db|\.(?:eslint|stylelint)cache|\.pnp\.[^/]+|install-state\.gz)$)/;
export const isReinstalled = (path: string) => REINSTALLED.test(path);

/**
 * Of a build's output, the names a worker also gives to what it was asked for: a report in out/, a trace in a .log. Git
 * names what is in such a folder rather than the folder when it tracks some of it (out/* with a kept .gitkeep).
 */
export const mayBeResult = (path: string) => !isReinstalled(path) && /(?:^|\/)(?:(?:out|build)(?:\/|$)|[^/]+\.log$)/.test(path);

/**
 * Removes a worktree only when nothing would be lost: nothing uncommitted, nothing left in progress, no ignored file
 * found only there, every commit on a remote (pushed, or merged upstream) or still the base. Its branch goes with it,
 * unless another checkout uses it.
 * A folder deleted by hand is only forgotten by git; a branch with unpushed commits always stays.
 */
export function cleanupVerdict(f: TreeFacts): { removeTree: boolean; deleteBranch: boolean; why: KeepReason[] } {
  const why: KeepReason[] = [];
  if (f.exists) {
    if (f.changes > 0) why.push('changes');
    if (f.operation) why.push('operation');
    if (f.locked) why.push('locked');
    if (f.ignored > 0) why.push('ignored');
  }
  if (f.unpushed > 0) why.push('unpushed');
  const removeTree = !f.exists || why.length === 0;
  return { removeTree, deleteBranch: removeTree && f.unpushed === 0 && f.branchExists && !f.branchElsewhere, why };
}
