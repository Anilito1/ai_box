import type { KeepReason } from './parallel';

// The sorting of ephemeral files by an agent (docs/purge-ephemeres.md): what its opinion is worth next to what the
// code checked by itself. Pure logic, no Node and no DOM. The opinion never allows anything: the code only ever
// lowers it, and every deletion checks the facts again.

/** What the agent may say of an element, and what the view shows once the rules have been applied. */
export type TriageVerdict = 'deletable' | 'keep' | 'check';
export const TRIAGE_VERDICTS: TriageVerdict[] = ['deletable', 'keep', 'check'];

/**
 * A fact that forbids "deletable", whatever the agent says. For a file: git lists it as new and does not ignore it,
 * git could not be read, a worker still open made it or holds it, a conversation names it. For a worktree: anything that
 * keeps it.
 */
export type TriageCap = 'uncommitted' | 'gitUnknown' | 'alive' | 'cited' | KeepReason;

export interface TriageMark {
  /** What is shown, and what "delete all" goes by: the opinion after the rules. */
  verdict: TriageVerdict;
  /** What the agent said. */
  said: TriageVerdict;
  /** Its reason, one line of plain text. */
  reason: string;
  caps: TriageCap[];
  /** The element changed since the opinion. */
  stale: boolean;
}

export type TriageState = 'running' | 'done' | 'failed';

export interface TriageRun {
  state: TriageState;
  /** The worker that does it, empty while it is being prepared. */
  worker: string;
  startedAt: number;
  endedAt: number | null;
  /** Folders and copies it was given, and those it has given its opinion on. */
  total: number;
  judged: number;
  /** Folders left out: there were too many for one pass. */
  skipped: number;
  error: string;
}

/** The sorting of a project's scan, or of the copies of projects. */
export interface TriageView {
  run: TriageRun | null;
  /** The distinct marks; `of` gives the one of an element (a file's id in the scan, a copy's path). */
  marks: TriageMark[];
  of: Record<string, number>;
  /** No sorting can start: the workers' account does not run Claude Code, the one program held to reading call by call. */
  off?: boolean;
}

/** What may be sorted: a folder of the scan (its category and its path), some copies, or nothing for all of it. */
export interface TriageScope {
  category?: string;
  dir?: string;
  paths?: string[];
}

/** From the window: only what has the right shape, and the main process looks each of it up in its own list. */
export function readScope(raw: unknown): TriageScope {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    ...(typeof o.category === 'string' ? { category: o.category } : {}),
    ...(typeof o.dir === 'string' ? { dir: o.dir } : {}),
    ...(Array.isArray(o.paths) ? { paths: o.paths.filter((p): p is string => typeof p === 'string') } : {}),
  };
}

/** Why a sorting did not start or gave nothing, where the window has words of its own; anything else is shown as it is. */
export const TRIAGE_ERRORS = ['claudeOnly', 'running', 'stale', 'empty', 'noVerdict', 'stopped'] as const;

/** The target of the copies of projects, where a project is named by its folder. */
export const TREES_TARGET = 'trees';

export const NO_TRIAGE: TriageView = { run: null, marks: [], of: {} };

export const markOf = (view: TriageView, key: string | number): TriageMark | null => {
  // `of` comes through IPC as a plain object: "constructor" and the like are no element of it.
  const at = Object.prototype.hasOwnProperty.call(view.of, String(key)) ? view.of[String(key)] : undefined;
  return at === undefined ? null : (view.marks[at] ?? null);
};

/** The opinion after the rules: one on an element that changed is worth nothing, and no opinion lifts a fact. */
export function settleVerdict(said: TriageVerdict, caps: TriageCap[], stale: boolean): TriageVerdict {
  if (stale) return 'check';
  return said === 'deletable' && caps.length > 0 ? 'check' : said;
}

/**
 * The verdict of a group: deletable only when every element has a mark that still says so. Null when nothing in it was
 * looked at; an element without a mark makes the whole "to check".
 */
export function groupVerdict(marks: (TriageMark | null)[]): TriageVerdict | null {
  if (!marks.some(Boolean)) return null;
  for (const v of ['deletable', 'keep'] as const) if (marks.every((m) => m?.verdict === v)) return v;
  return 'check';
}

// ---------- what the agent sends ----------

export const REASON_MAX = 200;
/** Opinions taken in one call: more than a page holds. */
export const VERDICTS_MAX = 300;

/** Control and format characters (line breaks, direction marks, invisible ones): a reason is one visible line. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]+/gu;

export function cleanReason(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Cut first: a huge text is not worth a pass over all of it.
  const line = raw.slice(0, REASON_MAX * 20).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length > REASON_MAX ? `${chars.slice(0, REASON_MAX - 1).join('').trimEnd()}…` : line;
}

export interface SaidVerdict {
  id: string;
  verdict: TriageVerdict;
  reason: string;
}
export type VerdictProblem = 'shape' | 'unknown' | 'verdict' | 'reason';
export interface RefusedVerdict {
  /** As the agent wrote it, cut: only ever said back to it. */
  id: string;
  why: VerdictProblem;
}

/** The opinions of one call, each taken or refused on its own. An id nobody gave it is refused: never read as a path. */
export function readVerdicts(raw: unknown, known: (id: string) => boolean): { taken: SaidVerdict[]; refused: RefusedVerdict[] } {
  const taken = new Map<string, SaidVerdict>();
  const refused: RefusedVerdict[] = [];
  if (!Array.isArray(raw)) return { taken: [], refused: [{ id: '', why: 'shape' }] };
  for (const item of raw.slice(0, VERDICTS_MAX)) {
    const o = (item && typeof item === 'object' && !Array.isArray(item) ? item : null) as Record<string, unknown> | null;
    const id = typeof o?.id === 'string' ? o.id.trim() : '';
    const no = (why: VerdictProblem) => refused.push({ id: cleanReason(id).slice(0, 40), why });
    if (!o || !id) {
      no('shape');
      continue;
    }
    if (!known(id)) {
      no('unknown');
      continue;
    }
    const verdict = TRIAGE_VERDICTS.find((v) => v === o.verdict);
    if (!verdict) {
      no('verdict');
      continue;
    }
    const reason = cleanReason(o.reason);
    if (!reason) {
      no('reason');
      continue;
    }
    // Said twice: the last word stands.
    taken.set(id, { id, verdict, reason });
  }
  if (raw.length > VERDICTS_MAX) refused.push({ id: '', why: 'shape' });
  return { taken: [...taken.values()], refused };
}

// ---------- its conversation ----------

/**
 * A line of its own in the first message of a sorting agent. The scan reads the agents' conversations to know which files were
 * cited and when agents worked: this one talks about every file without having made or asked for any.
 */
export const TRIAGE_MARK = '<hub-note>aibox:purge-triage</hub-note>';
export const isTriageMission = (text: unknown): boolean => typeof text === 'string' && text.split('\n').some((line) => line.trim() === TRIAGE_MARK);

// ---------- its model ----------

const TIERS = [/opus(?!plan)/i, /fable/i, /(?:^|[-_ /])pro(?:$|[-_ .])/i, /sonnet/i, /haiku/i];

/**
 * The most capable of the models a session may run, by name; '' when the names say nothing (the account's own choice
 * then stands). Outside git only the agent's judgement tells a good deletion from a bad one.
 */
export function strongestModel(allowed: string[]): string {
  for (const tier of TIERS) {
    const hits = allowed.filter((m) => tier.test(m));
    // The bare name ("opus") follows the family's latest version; else the highest number.
    if (hits.length > 0) return hits.find((m) => /^[a-z]+$/i.test(m)) ?? [...hits].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  }
  return '';
}
