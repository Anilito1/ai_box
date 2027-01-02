// The notebook "My ideas": what an idea is and the rules of its list. Private: it lives in one file of the app's data
// folder (main/ideas.ts) and has nothing to do with the forum (shared/forum.ts), which every user reads.

/** The file's format. Raise it with any new state or source: an older app then leaves the file alone, where it would take these ideas for damaged ones. */
export const IDEAS_VERSION = 1;

export const IDEA_STATES = ['todo', 'launched', 'done'] as const;
export type IdeaState = (typeof IDEA_STATES)[number];
/** Who noted it. */
export const IDEA_SOURCES = ['user'] as const;
export type IdeaSource = (typeof IDEA_SOURCES)[number];

export interface Idea {
  id: string;
  text: string;
  createdAt: number;
  state: IdeaState;
  source: IdeaSource;
}

export const IDEA_LIMITS = { textMax: 1000, count: 500 } as const;

/**
 * `unreadable`: the file cannot be read now (locked, no right); `newer`: a later version of the app wrote it. Nothing is
 * written over it in either case. `write`: the save failed.
 */
export type IdeaError = 'empty' | 'long' | 'full' | 'not_found' | 'unreadable' | 'newer' | 'write' | 'invalid';

export type IdeasAction = { type: 'list' } | { type: 'add'; text: string } | { type: 'state'; id: string; state: IdeaState } | { type: 'delete'; id: string };
/** Every call answers with the whole list, as it is after the action. */
export type IdeasResult = { ok: true; ideas: Idea[] } | { ok: false; error: IdeaError; ideas: Idea[] };
type Change = { ok: true; ideas: Idea[] } | { ok: false; error: IdeaError };

/** Why this text cannot be noted, null when it can. */
export function checkIdea(text: string): 'empty' | 'long' | null {
  const clean = text.trim();
  return !clean ? 'empty' : clean.length > IDEA_LIMITS.textMax ? 'long' : null;
}

/** The newest first. A full notebook refuses: no idea is ever dropped to make room. */
export function addIdea(ideas: Idea[], text: string, id: string, now: number): Change {
  const error = checkIdea(text);
  if (error) return { ok: false, error };
  if (ideas.length >= IDEA_LIMITS.count) return { ok: false, error: 'full' };
  return { ok: true, ideas: [{ id, text: text.trim(), createdAt: now, state: 'todo', source: 'user' }, ...ideas] };
}

export function setIdeaState(ideas: Idea[], id: string, state: IdeaState): Change {
  if (!ideas.some((x) => x.id === id)) return { ok: false, error: 'not_found' };
  return { ok: true, ideas: ideas.map((x) => (x.id === id ? { ...x, state } : x)) };
}

export function removeIdea(ideas: Idea[], id: string): Change {
  const left = ideas.filter((x) => x.id !== id);
  return left.length === ideas.length ? { ok: false, error: 'not_found' } : { ok: true, ideas: left };
}

function toIdea(v: unknown): Idea | null {
  const x = v as Record<string, unknown> | null;
  if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !x.id || typeof x.text !== 'string' || !x.text.trim()) return null;
  if (typeof x.createdAt !== 'number' || !Number.isFinite(x.createdAt) || !IDEA_STATES.includes(x.state as IdeaState) || !IDEA_SOURCES.includes(x.source as IdeaSource)) return null;
  return { id: x.id, text: x.text, createdAt: x.createdAt, state: x.state as IdeaState, source: x.source as IdeaSource };
}

/** The file's content; null when it is no notebook at all, 'newer' when a later version wrote it. `whole`: every entry was understood. */
export function parseIdeas(raw: string): { ideas: Idea[]; whole: boolean } | 'newer' | null {
  let file: { version?: unknown; ideas?: unknown } | null;
  try {
    file = JSON.parse(raw) as typeof file;
  } catch {
    return null;
  }
  if (typeof file?.version === 'number' && file.version > IDEAS_VERSION) return 'newer';
  const list = file?.ideas;
  if (!Array.isArray(list)) return null;
  const seen = new Set<string>();
  const ideas = list.map(toIdea).filter((x): x is Idea => x !== null && !seen.has(x.id) && !!seen.add(x.id));
  return { ideas, whole: ideas.length === list.length };
}

export const ideasText = (ideas: Idea[]): string => JSON.stringify({ version: IDEAS_VERSION, ideas }, null, 2);

/** An action as the renderer sent it; null when it is not one. */
export function toIdeasAction(v: unknown): IdeasAction | null {
  const a = v as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return null;
  if (a.type === 'list') return { type: 'list' };
  if (a.type === 'add') return typeof a.text === 'string' ? { type: 'add', text: a.text } : null;
  if (typeof a.id !== 'string') return null;
  if (a.type === 'state') return IDEA_STATES.includes(a.state as IdeaState) ? { type: 'state', id: a.id, state: a.state as IdeaState } : null;
  return a.type === 'delete' ? { type: 'delete', id: a.id } : null;
}
