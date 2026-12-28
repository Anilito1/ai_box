import type { Notes } from './releaseNotes';

/** When an update installs by itself: as soon as nothing runs, when the hub closes, or only when the user says so. */
export type UpdateMode = 'auto' | 'next-start' | 'ask';
export const UPDATE_MODES: UpdateMode[] = ['auto', 'next-start', 'ask'];

/**
 * What the hub knows of its own updates.
 * - `off`: a built app (no source checkout): updates come from the README.
 * - `none`: not a git checkout, git missing, or nothing fetched yet: nothing to say.
 * - `unofficial`: the checkout follows another repository (a fork, a changed remote): updates are manual.
 * - `current`: same commit as the official main. `ahead`: local commits not pushed yet, nothing new upstream.
 * - `available`: a new version that installs by a fast-forward.
 * - `blocked`: a new version, but the checkout is on another branch, has local modifications, or commits of its own.
 * - `realign`: the official history was rewritten and the local commits hold nothing of their own.
 */
export type UpdateKind = 'off' | 'none' | 'unofficial' | 'current' | 'ahead' | 'available' | 'blocked' | 'realign';
export type UpdateBlock = 'branch' | 'changes' | 'commits';
/**
 * An install under way: getting the new version, moving the files, building, restarting; `ready`: built, the restart
 * waits for sessions that started meanwhile; `closing`: the hub closes so that a helper installs new dependencies
 * (Electron and Claude Code are locked while it runs), then opens again.
 */
export type UpdateStep = 'fetch' | 'install' | 'build' | 'ready' | 'restart' | 'closing';
/** The user's answer to "Update": ask first if sessions work, wait for them, interrupt them, or drop it. */
export type UpdateChoice = 'ask' | 'when-quiet' | 'now' | 'cancel';
export const UPDATE_CHOICES: UpdateChoice[] = ['ask', 'when-quiet', 'now', 'cancel'];

export interface UpdateResult {
  ok: boolean;
  /** Where a failure happened: a last check, git, the dependencies, the build. */
  step: '' | 'check' | 'git' | 'install' | 'build';
  at: number;
  /** After a failure: the previous version is back in place (or was never left). */
  restored: boolean;
  /** Output behind a failure, secrets removed. */
  detail: string;
  /** The commit it installed, or tried to. */
  to: string;
}

/** The new version on offer, as the confirmation reads it. */
export interface UpdateOffer {
  /** Installed and new commits (short). */
  from: string;
  to: string;
  /** The `package.json` version of each, empty when unreadable. */
  fromVersion: string;
  toVersion: string;
  /** The release-note lines the new version adds to the installed one, null for none. */
  notes: Notes | null;
}

/** What the window holds that a restart nobody clicked for would cut: an unsent message, an open window of the app. */
export type UpdateHold = 'draft' | 'open';
/** The window's answer to a countdown. A hold is no choice of the user's: the update tries again later. */
export type UpdateAnswer = 'go' | 'later' | UpdateHold;
export const isUpdateAnswer = (v: unknown): v is UpdateAnswer => v === 'go' || v === 'later' || v === 'draft' || v === 'open';

export interface UpdateState {
  kind: UpdateKind;
  mode: UpdateMode;
  checking: boolean;
  checkedAt: number | null;
  /** The last check could not reach the repository (offline, signed out): retried later. */
  offline: boolean;
  /** The official commit on offer (short), when there is one: a "later" holds until a newer one. */
  target: string;
  /** What the new version brings, when there is one. */
  offer: UpdateOffer | null;
  block: UpdateBlock | null;
  branch: string;
  /** A few of the files with local modifications. */
  files: string[];
  /** The install under way, else null. */
  progress: UpdateStep | null;
  /** Sessions at work when the user asked to update: the window asks to wait for them or interrupt them. */
  confirm: number;
  /** Sessions at work now, while an update is on offer: the confirmation tells they would be interrupted. */
  atWork: number;
  /** The install waits for the sessions to finish. */
  waiting: boolean;
  /** Time (ms) of an unattended restart the window counts down to, else null. */
  countdown: number | null;
  /** What held the last countdown back, until the next one. */
  held: UpdateHold | '';
  /** The last install: after the restart that followed it, or right away when it failed and was undone. */
  last: UpdateResult | null;
  /**
   * An install that could not start: `node` (no Node.js 22.12 or later with npm, to build it), `start` (the helper,
   * or the backup branch, could not be made).
   */
  problem: '' | 'node' | 'start';
  /** Raw words behind the last problem (a check or a start of install), for the "Details" fold. */
  detail: string;
}
