import type { Order } from './passation';
import type { Lang } from './i18n';

/** Claude Code cuts what a hook adds past 10,000 characters: under it, with room to spare. */
export const RECALL_MAX = 6_000;

const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, 'iu');
/** What must not be done, said as such. */
const FORBIDS = word(
  "jamais|interdite?s?|interdictions?|ne\\s+(?:\\S{1,40}\\s+){1,4}(?:pas|rien|aucune?|plus|ni)|n['’]\\S{1,40}(?:\\s+\\S{1,40}){0,3}\\s+(?:pas|rien|aucune?|plus|ni)|ne pas|pas (?:de|d['’]\\S+)|aucune?|never|do not|don['’]t|must not|may not|cannot|forbidden|no|not",
);
/** What bounds the work without forbidding: a scope, a condition. */
const BOUNDS = word('seulement|uniquement|sans|limites?|périmètre|hors|évite[rz]?|attends|sauf|only|without|limits?|scope|avoid|unless|except|wait');
const LIMITS = new RegExp(`${FORBIDS.source}|${BOUNDS.source}`, 'iu');
const DONE = word("critères?|terminée?|finie?|livrables?|livraison|rapport|vérifie[rz]?|vérifications?|done|criteria|criterion|acceptance|deliverables?|delivery|report|verify|checks?");
const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/;

const TITLE = /^#|:\**$|^\*\*[^*]+\*\*$/;

/**
 * The text in pieces, each an exact excerpt: a list item with the lines that go on with it, a sentence broken over
 * several lines whole, a long line by sentences.
 */
function pieces(text: string): string[] {
  const out: string[] = [];
  let open = false; // The next line may go on with the last piece.
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const goesOn: boolean = open && line !== '' && !BULLET.test(line) && (/^\s{2,}\S/.test(line) || /^\s*[\p{Ll}~/`(]/u.test(line)) && out[out.length - 1].length < 400;
    if (goesOn) out[out.length - 1] += `\n${line}`;
    else out.push(...(line.length > 400 ? line.split(/(?<=[.;!?])\s+(?=\S)/) : [line]));
    open = line !== '' && !TITLE.test(line) && (BULLET.test(line) || goesOn || !/[.;!?]$/.test(line));
  }
  return out;
}

/** The pieces that say `what`; a title that does ("Forbidden:") brings the list under it. */
function saying(list: string[], what: RegExp): string[] {
  const out: string[] = [];
  let under = false;
  for (const p of list) {
    if (!p.trim()) continue;
    const bullet = BULLET.test(p);
    if (!bullet) under = false;
    if (what.test(p)) {
      out.push(p);
      if (!bullet && TITLE.test(p)) under = true;
    } else if (bullet && under) out.push(p);
  }
  return out;
}

/** As many as fit in `room`, in their order; the ones left out are the last of `by`. */
function fit(list: string[], room: number, by = list): string[] {
  const kept = new Set<string>();
  let left = room;
  for (const p of by) {
    if (kept.has(p) || p.length + 1 > left) continue;
    kept.add(p);
    left -= p.length + 1;
  }
  return list.filter((p, i) => kept.has(p) && list.indexOf(p) === i);
}

/**
 * What a worker is told again once its context was summed up, word for word: the limits of its mission and of the
 * messages received since, first and whatever else is left out, then the mission and those messages, whole when they
 * fit, else their start and what says when it is done. Nothing is reworded: every line is an excerpt. The post's own
 * rules are not in it: they are in the system prompt, that no summary touches. '' without any order.
 */
export function recallText(orders: Order[], lang: Lang, max = RECALL_MAX): string {
  const from = orders.map((o) => o.mission).lastIndexOf(true);
  const [first, ...later] = orders.slice(Math.max(0, from)).filter((o) => o.text.trim());
  if (!first) return '';
  const fr = lang === 'fr';
  const cut = fr ? '[… coupé par le hub]' : '[… cut by the hub]';
  const head = fr
    ? "[Hub] Ta conversation vient d'être résumée. Voici, mot pour mot, ce qui t'a été demandé : cela prime sur le résumé, et le plus récent sur le plus ancien."
    : '[Hub] Your conversation was just summed up. Here is, word for word, what you were asked: it comes before the summary, and the latest before the oldest.';
  const titles = fr ? ['## Limites et interdits', '## Mission', '## Messages reçus depuis'] : ['## Limits and prohibitions', '## Mission', '## Messages received since'];

  const said = [first, ...later].map((o) => pieces(o.text));
  const limits = said.flatMap((list) => saying(list, LIMITS));
  let room = max - head.length - titles.join('').length - cut.length - 20;
  // When they cannot all stand: the prohibitions before the rest, the latest message's before the others'.
  const newest = [...said].reverse();
  const rules = fit(limits, Math.floor(room * 0.6), [...newest.flatMap((list) => saying(list, FORBIDS)), ...newest.flatMap((list) => saying(list, LIMITS))]);
  if (limits.some((p) => !rules.includes(p))) rules.push(cut);
  room -= rules.join('\n').length;

  const whole = (o: Order, space: number): string => {
    if (o.text.length <= space) return o.text;
    if (space < 200) return '';
    // Its start (the goal), then what says when it is done.
    const list = pieces(o.text).filter((p) => p.trim());
    const lead: string[] = [];
    let left = Math.floor((space - cut.length * 2) * 0.6);
    for (const p of list) {
      if ((left -= p.length + 1) < 0) break;
      lead.push(p);
    }
    if (lead.length === 0) lead.push(o.text.slice(0, Math.floor(space / 2)));
    const done = fit(saying(list, DONE).filter((p) => !lead.includes(p)), space - lead.join('\n').length - cut.length * 2 - 4);
    return [...lead, cut, ...done, ...(done.length > 0 ? [cut] : [])].join('\n');
  };
  const reserved = Math.min(later.reduce((n, o) => n + o.text.length + 10, 0), Math.floor(room / 2));
  const mission = whole(first, room - reserved);
  room -= mission.length;
  const messages: string[] = [];
  for (const o of [...later].reverse()) {
    const text = whole(o, room - 10);
    if (!text) break;
    messages.unshift(text);
    room -= text.length + 10;
  }
  const section = (title: string, body: string) => (body ? `${title}\n${body}` : '');
  return [head, section(titles[0], rules.join('\n')), section(titles[1], mission), section(titles[2], messages.join('\n---\n'))].filter(Boolean).join('\n\n');
}
