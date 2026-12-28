import type { KeepReason } from './parallel';

/** A worktree whose worker is gone, as the window shows it. */
export interface OldTreeView {
  path: string;
  /** Its folder's name, its repo's and its branch. */
  name: string;
  repo: string;
  branch: string;
  /** The worker it was made for; empty for one found on the disk, which may have been made by hand. */
  worker: string;
  bytes: number | null;
  touchedAt: number;
  /** Why it stays; empty: nothing would be lost, it can go. Null: not checked yet. */
  why: KeepReason[] | null;
  /** Files that exist only there, when that is why. */
  files: string[];
  /** The user wants it left alone, for good. */
  never: boolean;
}

export interface OldTreesView {
  trees: OldTreeView[];
  /** Found on the disk by this version and never shown yet: nothing goes before the user has answered. */
  ask: boolean;
  /** A look or a clean-up is under way. */
  busy: boolean;
}

export interface OldTreesCleaned {
  removed: number;
  bytes: number;
  kept: number;
}
