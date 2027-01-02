import { openingText } from '../shared/fallback';
import { oneLineText } from '../shared/topics';
import { lang, t, tn } from './i18n';

// The notes message_worker takes in `info`: what a worker may ignore without getting its work wrong. Alone, one is kept
// by the hub (sessions.ts holds the list) and handed over with the next `message`, or when the worker calls list_workers.

export interface KeptInfo {
  /** Its line in the worker's conversation. */
  id: string;
  at: number;
  /** Who wrote it, as the conversation names them. */
  from: string;
  /** The lead's session that wrote it; left out: the master. It is told when the note is dropped. */
  by?: string;
  text: string;
  /** A permanent worker had a mission in progress then: the note ends with that mission. */
  during?: true;
}

/** Past the count or the total, the oldest go: the latest state of things is the one worth telling. */
export const INFO_LIMITS = { notes: 10, chars: 2000, total: 8000 };

/** The notes with one more, and the ones it pushed out. */
export function addInfo(notes: KeptInfo[], note: KeptInfo): { kept: KeptInfo[]; dropped: KeptInfo[] } {
  const all = [...notes, note];
  const size = (list: KeptInfo[]) => list.reduce((n, o) => n + o.text.length, 0);
  let from = 0;
  while (from < all.length - 1 && (all.length - from > INFO_LIMITS.notes || size(all.slice(from)) > INFO_LIMITS.total)) from++;
  return { kept: all.slice(from), dropped: all.slice(0, from) };
}

/** Saved notes, each field checked: a damaged one goes alone. */
export const savedInfo = (raw: unknown): KeptInfo[] =>
  (Array.isArray(raw) ? raw : []).filter((n): n is KeptInfo => !!n && typeof n === 'object' && typeof n.id === 'string' && Number.isFinite(n.at) && typeof n.from === 'string' && typeof n.text === 'string');

const dated = (at: number, now: number) => openingText(at, now, lang());

/**
 * What the worker reads, set apart at the end of a message or of an answer: a rule, one head, a dated line per note.
 * `from`: named on the line, unless empty (who sends the message wrote it).
 */
export function infoBlock(notes: Pick<KeptInfo, 'at' | 'from' | 'text'>[], now = Date.now()): string {
  if (notes.length === 0) return '';
  return `\n\n---\n${t('info.head')}\n${notes.map((n) => `- ${dated(n.at, now)}${n.from ? ` (${n.from})` : ''} · ${n.text.replace(/\n/g, '\n  ')}`).join('\n')}`;
}

/** The start of that block, in either language: a transcript keeps the one it was written in. */
const INFO_BLOCK = /(?:^|\n\n)---\n\[(?:For your information:|Pour information :)[^\]\n]*\]\n- [\s\S]*$/;
/** A message without it: an order handed on to another conversation leaves the notes behind. */
export const withoutInfo = (text: string) => text.replace(INFO_BLOCK, '');

/** What whoever wrote them is told of notes that were never delivered. */
export const lostInfo = (name: string, notes: KeptInfo[], now = Date.now()): string =>
  tn('info.lost', notes.length, { name, list: notes.map((n) => `${dated(n.at, now)} « ${oneLineText(n.text, 80)} »`).join(' ; ') });

const LOST_NOTICE = /<hub-note>\n\d+ notes? (?:for .+, never delivered, (?:is|are) dropped|pour .+, jamais remises?, (?:est|sont) abandonnées?) ?: .*\n<\/hub-note>/g;
/** Those lines, among what waits for a session's next message: they hold in its next conversation too, unlike the rest. */
export const lostNotices = (backNote: string): string => (backNote.match(LOST_NOTICE) ?? []).join('\n\n');
