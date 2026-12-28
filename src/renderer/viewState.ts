/** What the window shows, for a page that has to load again (its process was ended, the language changed). */
export interface ViewState {
  /** The conversation open beside the master's. */
  opened: string | null;
  /** The master's topic shown alone. */
  topic: string | null;
  /** The text being written, by session and topic (draftKeyOf). */
  drafts: Record<string, string>;
}

/** What is written in a topic is kept apart from the rest of its conversation, whose own draft is under the session alone. */
export const draftKeyOf = (session: string, topic: string | null): string => (topic ? `${session}\n${topic}` : session);
export const draftSession = (key: string): string => key.split('\n', 1)[0];

const KEY = 'viewState';
const DELAY_MS = 300;

function parsed(raw: string | null): Partial<Record<keyof ViewState, unknown>> | null {
  try {
    return JSON.parse(raw ?? 'null') as Partial<Record<keyof ViewState, unknown>> | null;
  } catch {
    return null;
  }
}

export function parseViewState(raw: string | null): ViewState {
  const saved = parsed(raw);
  const id = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const drafts = saved?.drafts && typeof saved.drafts === 'object' ? Object.entries(saved.drafts) : [];
  return { opened: id(saved?.opened), topic: id(saved?.topic), drafts: Object.fromEntries(drafts.filter((d): d is [string, string] => typeof d[1] === 'string' && d[1] !== '')) };
}

/** Kept with the window; after a restart of the app (an update), only the text being written comes back. */
export function readViewState(): ViewState {
  try {
    return parseViewState(sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY));
  } catch {
    return parseViewState(null);
  }
}

/** Returns what to call when something shown may have changed: a page that dies has no time to save anything. */
export function viewStateKeeper(read: () => ViewState): () => void {
  let timer = 0;
  let last = '';
  return () => {
    timer ||= window.setTimeout(() => {
      timer = 0;
      const view = read();
      const now = JSON.stringify(view);
      if (now === last) return;
      last = now;
      try {
        sessionStorage.setItem(KEY, now);
        localStorage.setItem(KEY, JSON.stringify({ drafts: view.drafts }));
      } catch {
        // Storage full or unavailable: the page would start over.
      }
    }, DELAY_MS);
  };
}
