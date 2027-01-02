import { openingText } from './fallback';
import type { Lang } from './i18n';
import type { ChatItem } from './types';

// The note a session carries to another account when its own cannot go on, and the one it carries back. The hub writes
// it itself: the account that is limited cannot be asked for a summary, and the next one has none of the conversation.

const TAG = 'hub-handoff';
const BUDGET = 24_000;
const KEEP = 60;
const MESSAGES_BUDGET = 20_000;
const MESSAGE_MAX = 8_000;
/** The orders have a section of their own in the note: the steps only place them. */
const STEPS_BUDGET = 14_000;
const STEP_ORDER_MAX = 200;
const LAST_MAX = 4_000;
const GIT_MAX = 6_000;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const safe = (text: string) => text.replace(new RegExp(`</?${TAG}[^>]*>`, 'gi'), '');

/** What a session was asked in its conversation: a mission or a message, from the user (`from` empty), the master or a lead. */
export interface Order {
  /** Its delivery's, and those of the same text before it. */
  ids: string[];
  mission: boolean;
  from: string;
  text: string;
  /** Longer than the note may carry: its end is missing, and the note says so. */
  cut?: boolean;
}

/** The orders with one more, within what a note may carry: the last mission stays whole, then the newest. */
export function addOrder(orders: Order[], order: Order): Order[] {
  const cut = !order.mission && order.text.length > MESSAGE_MAX;
  const added = { ...order, ...(cut ? { text: clip(order.text, MESSAGE_MAX), cut } : {}) };
  const same = orders.find((o) => o.text === added.text);
  if (same) added.ids = [...same.ids, ...added.ids];
  const all = [...orders.filter((o) => o !== same), added];
  const mission = all.filter((o) => o.mission).at(-1);
  let left = MESSAGES_BUDGET;
  const kept = new Set(mission ? [mission] : []);
  for (const o of [...all].reverse()) {
    if (o === mission) continue;
    left -= o.text.length;
    if (left < 0) break;
    kept.add(o);
  }
  return all.filter((o) => kept.has(o));
}

/** The conversation, last items first kept, as lines: who said what, which tools ran and whether they failed. */
export function digest(items: ChatItem[], budget = BUDGET, orderMax = 1500): string {
  const lines: string[] = [];
  let size = 0;
  for (const item of items.slice(-KEEP).reverse()) {
    let line = '';
    if (item.kind === 'user') line = `User: ${clip(flat(item.text), orderMax)}${item.files?.length ? ` [attached: ${item.files.map((f) => f.path ?? f.name).join(', ')}]` : ''}`;
    // A note the hub still keeps, or dropped, was never told.
    else if (item.kind === 'peer') line = item.info === 'kept' || item.info === 'dropped' ? '' : `${item.from}: ${clip(flat(item.text), orderMax)}`;
    else if (item.kind === 'assistant') line = item.text.trim() ? `You: ${clip(flat(item.text), 1200)}` : '';
    else if (item.kind === 'tool') line = `[${item.name}] ${clip(flat(item.summary), 160)}${item.isError ? ' (failed)' : ''}`;
    if (!line) continue;
    if (size + line.length > budget) break;
    size += line.length;
    lines.push(line);
  }
  return lines.reverse().join('\n');
}

/** A limit or a sign-in problem, `ready` (back), `moved` (put on another provider's program), `lost` (no longer in the store). */
export type HandoffReason = 'rate' | 'quota' | 'auth' | 'ready' | 'moved' | 'lost';

export interface Handoff {
  lang: Lang;
  /** `away`: the session goes on without its conversation; `back`: it returns to its account and its conversation. */
  kind: 'away' | 'back';
  fromName: string;
  toName: string;
  reason: HandoffReason;
  /** Epoch ms when the account it left opens again, when known. */
  opensAt: number | null;
  orders: Order[];
  items: ChatItem[];
  /** State of the checkouts it works in (handoverGit.ts), else empty. */
  git: string;
}

const WHY = {
  fr: { rate: 'la limite de débit', quota: 'la limite d’usage', auth: 'un problème de connexion' },
  en: { rate: 'a rate limit', quota: 'a usage limit', auth: 'a sign-in problem' },
};

function headOf(h: Handoff): string {
  const fr = h.lang === 'fr';
  const when = h.opensAt ? openingText(h.opensAt, Date.now(), h.lang) : '';
  const check = fr
    ? 'tu n’as pas la conversation d’avant, seulement ce résumé fait par le hub. Un autre résumé ou une note de passation joints plus bas sont plus anciens que lui. Avant d’agir, vérifie l’état du dépôt : un outil a pu être coupé en plein travail. Puis continue la demande en cours sans refaire ce qui est fait.'
    : 'you do not have the conversation of before, only this summary made by the hub. Another summary or a handoff note attached below is older than it. Before acting, check the state of the repository: a tool may have been cut mid-way. Then carry on with the request in progress without redoing what is done.';
  switch (h.reason) {
    case 'ready':
      return fr
        ? `Tu reviens sur « ${h.toName} » avec ta conversation d’avant, après sa disponibilité retrouvée. Pendant ton absence, le travail a continué sur « ${h.fromName} » : voici ce qui s’y est passé. Vérifie l’état du dépôt avant d’agir.`
        : `You are back on “${h.toName}” with your earlier conversation, after it being available again. While you were away the work went on on “${h.fromName}”: this is what happened there. Check the state of the repository before acting.`;
    case 'moved':
      return fr
        ? `Tu continues ton travail sur « ${h.toName} », après « ${h.fromName} », dont le programme garde sa conversation pour lui : ${check}`
        : `You carry on with your work on “${h.toName}”, after “${h.fromName}”, whose program keeps its conversation to itself: ${check}`;
    case 'lost':
      return fr ? `Ta conversation est introuvable et le travail continue dans une nouvelle : ${check}` : `Your conversation could not be found and the work goes on in a new one: ${check}`;
    default:
      return fr
        ? `Tu reprends le travail d’une session interrompue par ${WHY.fr[h.reason]} de « ${h.fromName} »${when ? ` (rouverte vers ${when})` : ''}. Tu tournes maintenant sur « ${h.toName} » ; ${check}`
        : `You are taking over the work of a session interrupted by ${WHY.en[h.reason]} on “${h.fromName}”${when ? ` (open again around ${when})` : ''}. You now run on “${h.toName}”; ${check}`;
  }
}

function ordersText(orders: Order[], fr: boolean): string {
  const label = (o: Order) => `${o.mission ? 'Mission' : 'Message'} (${o.from || (fr ? 'utilisateur' : 'user')})`;
  const end = fr ? '\n[Coupé ici par le hub : demande la suite si elle compte.]' : '\n[Cut here by the hub: ask for the rest if it matters.]';
  return orders.map((o, i) => `${i + 1}. ${label(o)}${fr ? ' ' : ''}:\n${o.text}${o.cut ? end : ''}`).join('\n\n');
}

/** A note for the next message holds such a summary. */
export const hasHandoff = (note: string) => note.includes(`<${TAG}>`);

/** The text a session gets as its first message on another account (or back on its own). */
export function buildHandoff(h: Handoff): string {
  const fr = h.lang === 'fr';
  const last = h.items.flatMap((i) => (i.kind === 'assistant' && i.text.trim() ? [i.text.trim()] : [])).at(-1) ?? '';
  const section = (title: string, body: string) => (body ? `## ${title}\n${body}` : '');
  const parts = [
    headOf(h),
    section(fr ? 'Ce qui t’a été demandé, du plus ancien au plus récent (la dernière mission est celle en cours)' : 'What you were asked, oldest first (the last mission is the current one)', ordersText(h.orders, fr)),
    section(fr ? 'Ton dernier message' : 'Your last message', clip(last, LAST_MAX)),
    section(fr ? 'Dernières étapes' : 'Latest steps', digest(h.items, STEPS_BUDGET, STEP_ORDER_MAX) || (fr ? '(rien)' : '(nothing)')),
    section(fr ? 'État du dépôt' : 'Repository state', clip(h.git.trim(), GIT_MAX)),
  ].filter(Boolean);
  return `<${TAG}>\n${safe(parts.join('\n\n'))}\n</${TAG}>`;
}
