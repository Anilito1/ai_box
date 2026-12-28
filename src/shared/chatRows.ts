import type { ChatItem } from './types';

// What the conversation folds so that what the user says and what they are asked stay in view: finished steps, long
// reports. No DOM: tested alone.

/** What the stream shows as one block: an item, or a run of steps (its key starts with "run:"). */
export interface ChatRow {
  key: string;
  /** The items it stands for. */
  ids: string[];
}

const RUN = 'run:';
/** Fewer steps than this stand as they are: one line each. */
const RUN_MIN = 3;

export const isRun = (key: string): boolean => key.startsWith(RUN);
export const isStep = (item: ChatItem): boolean => item.kind === 'tool' || item.kind === 'thinking';

/** Done, and nothing in it asks for the user: a failure, a plan or a question keeps its own line. */
const folds = (item: ChatItem) => item.kind === 'thinking' || (item.kind === 'tool' && item.result !== null && !item.isError && !item.apart);

/**
 * The rows of a conversation. The last item never joins a run: the step that just ended goes in when the next one
 * comes, so the end of the conversation moves by one line at most.
 */
export function chatRows(items: ChatItem[]): ChatRow[] {
  const rows: ChatRow[] = [];
  let run: string[] = [];
  const close = () => {
    if (run.length >= RUN_MIN) rows.push({ key: RUN + run[0], ids: run });
    else rows.push(...run.map((id) => ({ key: id, ids: [id] })));
    run = [];
  };
  items.forEach((item, i) => {
    if (i < items.length - 1 && folds(item)) return void run.push(item.id);
    close();
    rows.push({ key: item.id, ids: [item.id] });
  });
  close();
  return rows;
}

/** Tools a run names on its line. */
const RUN_TOOLS = 3;

/** The tools of a run, in order, with how many times each was used: "Commande ×2, Lecture, Édition…". */
export function toolsOf(items: ChatItem[]): string {
  const uses = new Map<string, number>();
  for (const item of items) if (item.kind === 'tool') uses.set(item.name, (uses.get(item.name) ?? 0) + 1);
  const named = [...uses].slice(0, RUN_TOOLS).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
  return named.join(', ') + (uses.size > RUN_TOOLS ? '…' : '');
}

/** Shorter reports are shown whole. */
const LONG_CHARS = 700;
const LONG_LINES = 12;
const CODE_OR_LINK = /`[^`]*`|https?:\/\/\S+/g;
const QUESTION = /\?(?=[\s»"')*_\]]|$)/;
const NO_PROBLEM = /(?<![\p{L}\d])(?:0|zéro|aucune?|sans|pas d['’e]|no|zero|without)\s*(?:\p{L}+\s+)?(?:erreurs?|échecs?|blocages?|incidents?|errors?|failures?)(?!\p{L})/giu;
const PROBLEM = /(?<!\p{L})(?:échec|échou|erreur|bloqu|urgent|incident|fail|errors?(?!\p{L})|blocked|stuck)/iu;

/** A long report opens on its first lines, unless it asks something or tells of a problem: never out of sight. */
export function foldsReport(text: string): boolean {
  if (text.length <= LONG_CHARS && text.split('\n').length <= LONG_LINES) return false;
  const words = text.replace(CODE_OR_LINK, '');
  return !QUESTION.test(words) && !PROBLEM.test(words.replace(NO_PROBLEM, ''));
}
