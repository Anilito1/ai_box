/**
 * The decisions queue (docs/speedrun.md): what waits for the user's answer, as uniform cards. Pure: the card, what a
 * producer must give, its risk, its place in the queue and what a key does on it. No I/O, no language.
 */

/** The kinds the hub itself makes. A card's `kind` is free text: another source brings its own. */
export const DECISION_KINDS = ['question', 'validation', 'permission', 'budget', 'conflict'] as const;
/** The kinds the master may ask for: a permission card is only ever the mirror of a real request. */
export const ASK_KINDS = ['question', 'validation', 'budget', 'conflict'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export type DecisionStatus = 'open' | 'deferred' | 'decided' | 'expired';
export const RISKS = ['low', 'medium', 'high'] as const;
export type DecisionRisk = (typeof RISKS)[number];
export const GROUPINGS = ['none', 'repo', 'type'] as const;
export type DecisionGrouping = (typeof GROUPINGS)[number];

export interface DecisionOption {
  id: string;
  label: string;
  /** What the O and N keys pick; an option without a role is picked by its rank (1 to 4). */
  role?: 'yes' | 'no';
}

export type DecisionLink =
  /** A worker's report: its conversation opens beside the queue. */
  | { kind: 'report'; worker: string }
  /** A git reference read in a worker's folder: `git diff --stat <ref>` or the commit's own stat. */
  | { kind: 'diff' | 'commit'; ref: string; cwd: string; worker: string }
  | { kind: 'url'; url: string };

/** One of the objects a card stands for, when its source groups several into one decision. */
export interface DecisionItem {
  ref: string;
  title: string;
  note?: string;
}

/** What a producer gives the queue. */
export interface DecisionDraft {
  kind: string;
  /** Who made the card and translates the actions taken on it (the queue's handlers go by source). */
  source: string;
  /** The object it comes from, in its source's own terms (a permission request, a topic); empty when it has none. */
  ref: string;
  title: string;
  /** One to three lines. */
  context: string[];
  /** The long form, shown on demand: the command to allow, the edit to make. */
  detail: string;
  options: DecisionOption[];
  /** Id of the option the master recommends; empty: none. */
  recommended: string;
  reason: string;
  links: DecisionLink[];
  items: DecisionItem[];
  /** The risk its producer states; the hub's own score never goes below it. */
  declaredRisk: DecisionRisk;
  topic: string;
  topicTitle: string;
  /** Main folder of the repo it is about ("" : none), for the grouping by repo. */
  repo: string;
  worker: string;
  /** Where the answer goes; a worker that is gone falls back to the master. */
  answerTo: 'master' | 'worker';
}

/** A card of the queue, as the renderer gets it (the long `detail` is asked for on demand). */
export interface DecisionCard extends Omit<DecisionDraft, 'detail' | 'declaredRisk'> {
  /** The "#12" of the card: never reused. */
  id: number;
  status: DecisionStatus;
  risk: DecisionRisk;
  riskScore: number;
  /** Why it scores what it does, as short tags ("prod", "delete"). */
  riskWhy: string[];
  /** Its detail was opened: asked before a high-risk card can be approved. */
  viewed: boolean;
  createdAt: number;
  decidedAt: number | null;
  /** Id of the option chosen ("" for a free reply or an expired card). */
  choice: string;
  reply: string;
  /** What closed it without an answer, or what its handler has to say. */
  note: string;
}

/** What the user does on a card; each source's handler translates it into its own state. */
export type DecisionAction =
  | { kind: 'choose'; option: string; reply?: string }
  | { kind: 'reply'; text: string }
  | { kind: 'later' }
  | { kind: 'reopen' };

export const DECISION_LIMITS = { title: 120, line: 200, lines: 3, options: 4, label: 60, reason: 200, links: 4, items: 12, reply: 2000, detail: 6000, openFromMaster: 20 };

export const YES_NO: DecisionOption[] = [
  { id: 'yes', label: '', role: 'yes' },
  { id: 'no', label: '', role: 'no' },
];

/** A git reference or range the hub may hand to git: no option, no shell character. */
export const isGitRef = (v: unknown): v is string => typeof v === 'string' && /^\w[\w./@^~{}-]{0,199}$/.test(v);

/** What the master gave `ask_decision`, checked and cleaned; `error` says what to fix. */
export interface AskCall {
  kind: AskKind;
  title: string;
  context: string[];
  /** Empty: yes or no. */
  options: string[];
  /** Rank (1-based) of the recommended option; with yes/no, 1 is yes. */
  recommended: number;
  reason: string;
  risk: DecisionRisk;
  topic: string;
  worker: string;
  answerTo: 'master' | 'worker';
  links: { kind: 'report' | 'diff' | 'commit' | 'url'; worker: string; ref: string; url: string }[];
}

/**
 * The strict part of `ask_decision`: a card is one self-contained decision, short enough to settle at a glance.
 * Too long is refused rather than cut: the master rewrites it.
 */
export function parseAsk(raw: unknown): { ok: true; call: AskCall } | { ok: false; error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bad = (error: string) => ({ ok: false as const, error });
  const L = DECISION_LIMITS;
  if (!ASK_KINDS.includes(o.kind as AskKind)) return bad(`kind: one of ${ASK_KINDS.join(', ')}`);
  const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const title = text(o.title);
  if (title.length < 8 || title.length > L.title) return bad(`title: the decision in one line, 8 to ${L.title} characters`);
  if (!Array.isArray(o.context) || o.context.length < 1 || o.context.length > L.lines) return bad(`context: 1 to ${L.lines} lines`);
  const context = o.context.map(text);
  if (context.some((line) => !line || line.length > L.line)) return bad(`context: each line 1 to ${L.line} characters`);
  const given = o.options ?? [];
  if (!Array.isArray(given) || (given.length !== 0 && (given.length < 2 || given.length > L.options))) return bad(`options: 2 to ${L.options} labels, or none for yes/no`);
  const options = given.map(text);
  if (options.some((label) => !label || label.length > L.label)) return bad(`options: each label 1 to ${L.label} characters`);
  if (new Set(options.map((label) => label.toLowerCase())).size !== options.length) return bad('options: two options have the same label');
  const count = options.length || YES_NO.length;
  const recommended = o.recommended;
  if (typeof recommended !== 'number' || !Number.isInteger(recommended) || recommended < 1 || recommended > count) return bad(`recommended: the rank of your recommended option, 1 to ${count}`);
  const reason = text(o.reason);
  if (reason.length < 3 || reason.length > L.reason) return bad(`reason: why you recommend it, 3 to ${L.reason} characters`);
  if (!RISKS.includes(o.risk as DecisionRisk)) return bad(`risk: one of ${RISKS.join(', ')}`);
  const answerTo = o.answer_to ?? 'master';
  if (answerTo !== 'master' && answerTo !== 'worker') return bad('answer_to: master or worker');
  const worker = text(o.worker);
  if (answerTo === 'worker' && !worker) return bad('answer_to: worker needs the worker');
  const rawLinks = o.links ?? [];
  if (!Array.isArray(rawLinks) || rawLinks.length > L.links) return bad(`links: at most ${L.links}`);
  const links: AskCall['links'] = [];
  for (const entry of rawLinks) {
    const l = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const link = { kind: l.kind as AskCall['links'][number]['kind'], worker: text(l.worker) || worker, ref: text(l.ref), url: text(l.url) };
    if (link.kind === 'report') {
      if (!link.worker) return bad('links: a report needs its worker');
    } else if (link.kind === 'diff' || link.kind === 'commit') {
      if (!link.worker) return bad(`links: a ${link.kind} needs the worker whose folder holds it`);
      if (!isGitRef(link.ref)) return bad(`links: a ${link.kind} needs ref, a commit, a branch or a range (a..b)`);
    } else if (link.kind === 'url') {
      if (!/^https?:\/\/\S{1,500}$/i.test(link.url)) return bad('links: a url starts with http(s)://');
    } else return bad('links: kind is report, diff, commit or url');
    links.push(link);
  }
  return { ok: true, call: { kind: o.kind as AskKind, title, context, options, recommended, reason, risk: o.risk as DecisionRisk, topic: text(o.topic), worker, answerTo, links } };
}

/** The options of a card made from labels: `o1`..`o4`, or yes/no when none is given (labels filled by the caller). */
export function optionsOf(labels: string[], yes: string, no: string): DecisionOption[] {
  if (labels.length === 0) return [{ id: 'yes', label: yes, role: 'yes' }, { id: 'no', label: no, role: 'no' }];
  return labels.map((label, i) => ({ id: `o${i + 1}`, label }));
}

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * What makes two cards the same decision: the object they mirror when they have one, else their kind, topic, worker
 * and title (case, accents and punctuation aside). Only one such card is open at a time.
 */
export function dedupeKey(d: Pick<DecisionDraft, 'source' | 'ref' | 'kind' | 'topic' | 'worker' | 'title'>): string {
  return d.ref ? `${d.source}#${d.ref}` : `${d.source}|${d.kind}|${d.topic}|${d.worker}|${normalize(d.title)}`;
}

/** Words that commit to something hard to take back, in what the card says (French and English). */
const RISK_WORDS: [tag: string, points: number, re: RegExp][] = [
  ['irreversible', 30, /irr[ée]versible|d[ée]finiti(f|ve)|cannot be undone|no way back/i],
  ['delete', 20, /\brm\s+-[a-z]*r|supprim|\bdelet|\bdrop\s|\btruncate\b|\befface|\bpurge|reset\s+--hard|\bclean\s+-[a-z]*f/i],
  ['force', 25, /--force\b|\bforce[- ]push|push\s+-f\b|--no-verify/i],
  ['prod', 20, /\bprod(uction)?\b|\bd[ée]ploi|\bdeploy|\brelease\b|\bpubli(sh|e)|mise en ligne/i],
  ['main', 20, /\b(merge|push|rebase|fusion\w*)\b[^.\n]{0,60}\b(main|master)\b|\b(main|master)\b[^.\n]{0,40}\b(merge|push|fusion\w*)\b/i],
  ['migration', 20, /\bmigration|\balter\s+table\b|\bsch[ée]ma\b/i],
  ['money', 20, /[€$£]\s?\d|\d\s?[€$£]|\bpay(er|ment|ant)?\b|\bfactur|\bbilling\b|\babonnement|\bsubscription/i],
  ['secrets', 20, /\bsecret|\btoken\b|\bcredential|\bmot de passe|\bpassword|\.env\b|\bapi[ _-]?key|cl[ée] api/i],
];
const KIND_POINTS: Record<string, number> = { question: 10, validation: 25, permission: 30, conflict: 35, budget: 45 };
const DECLARED: Record<DecisionRisk, number> = { low: 0, medium: 30, high: 60 };

export const riskLevel = (score: number): DecisionRisk => (score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low');

/**
 * How much a reflex "yes" could cost: the card's kind, the words that commit, and what its producer declares (never
 * lowered). A score, a level and the reasons, shown on the card.
 */
export function riskOf(d: Pick<DecisionDraft, 'kind' | 'title' | 'context' | 'detail' | 'options' | 'declaredRisk'>): { score: number; level: DecisionRisk; why: string[] } {
  const text = [d.title, ...d.context, d.detail.slice(0, 2000), ...d.options.map((o) => o.label)].join('\n');
  const hits = RISK_WORDS.filter(([, , re]) => re.test(text));
  const scored = (KIND_POINTS[d.kind] ?? 20) + hits.reduce((n, [, points]) => n + points, 0);
  const score = Math.min(100, Math.max(scored, DECLARED[d.declaredRisk]));
  return { score, level: riskLevel(score), why: hits.map(([tag]) => tag) };
}

export const isActive = (c: Pick<DecisionCard, 'status'>) => c.status === 'open' || c.status === 'deferred';

/** The queue's order: open cards (the riskiest first, then the oldest), deferred ones, then the closed, latest first. */
export function sortCards<T extends DecisionCard>(cards: T[]): T[] {
  const rank = (c: DecisionCard) => (c.status === 'open' ? 0 : c.status === 'deferred' ? 1 : 2);
  return [...cards].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (rank(a) === 2) return (b.decidedAt ?? 0) - (a.decidedAt ?? 0) || b.id - a.id;
    if (rank(a) === 0 && (a.risk === 'high') !== (b.risk === 'high')) return a.risk === 'high' ? -1 : 1;
    return a.id - b.id;
  });
}

export interface DecisionGroup<T> {
  /** A repo's folder, a kind, or "" (no grouping, or the cards without a repo). */
  key: string;
  cards: T[];
}

/** The cards in groups, each group where its first card stands in the given order. */
export function groupCards<T extends DecisionCard>(cards: T[], by: DecisionGrouping): DecisionGroup<T>[] {
  if (by === 'none') return cards.length > 0 ? [{ key: '', cards }] : [];
  const groups = new Map<string, T[]>();
  for (const card of cards) {
    const key = by === 'repo' ? card.repo : card.kind;
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  return [...groups].map(([key, list]) => ({ key, cards: list }));
}

/** The option O picks: the one that says yes, else (a choice between named options) the recommended one. */
export const yesOption = (c: DecisionCard): DecisionOption | undefined => c.options.find((o) => o.role === 'yes') ?? c.options.find((o) => o.id === c.recommended);
/** The option N picks. */
export const noOption = (c: DecisionCard): DecisionOption | undefined => c.options.find((o) => o.role === 'no');

/** A high-risk card is not approved before its detail was opened; refusing it needs no look. */
export const needsLook = (c: Pick<DecisionCard, 'risk' | 'viewed' | 'options'>, option: string): boolean =>
  c.risk === 'high' && !c.viewed && c.options.find((o) => o.id === option)?.role !== 'no';

/** What a key asks of a card. `locked`: the option needs the detail opened first. `voice`: a reply, the microphone on. */
export type KeyIntent =
  | { do: 'choose'; option: string }
  | { do: 'locked'; option: string }
  | { do: 'later' }
  | { do: 'reopen' }
  | { do: 'reply' }
  | { do: 'voice' }
  | { do: 'detail' };

/**
 * One key, one card: O yes, N no, 1-4 an option, A always, L later (or back), R reply, V reply by voice, D detail.
 * Null: not for this card.
 */
export function keyIntent(card: DecisionCard, key: string): KeyIntent | null {
  if (!isActive(card)) return key.toLowerCase() === 'd' ? { do: 'detail' } : null;
  const pick = (o: DecisionOption | undefined): KeyIntent | null => (o ? { do: needsLook(card, o.id) ? 'locked' : 'choose', option: o.id } : null);
  const k = key.toLowerCase();
  if (k === 'o') return pick(yesOption(card));
  if (k === 'n') return pick(noOption(card));
  if (k === 'a') return pick(card.options.find((o) => o.id === 'always'));
  if (/^[1-4]$/.test(k)) return pick(card.options[Number(k) - 1]);
  if (k === 'l') return { do: card.status === 'deferred' ? 'reopen' : 'later' };
  if (k === 'r') return { do: 'reply' };
  if (k === 'v') return { do: 'voice' };
  if (k === 'd') return { do: 'detail' };
  return null;
}

/** What a key does in a card's reply field; null: it is the field's (typing). `swallow`: eaten, nothing happens. */
export type ReplyKey = 'send' | 'end-speech' | 'close' | 'swallow';

/**
 * A key in a card's reply field: Enter sends, Escape closes. While a dictation writes there, Enter and V end the speech
 * and send nothing: the words settle in the field, to be read (and changed) before they leave. A held Enter repeats,
 * and must not send what a dictation has just settled.
 */
export function replyKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean; isComposing: boolean }, dictating: boolean): ReplyKey | null {
  if (e.isComposing) return null;
  if (e.key === 'Escape') return 'close';
  if (e.key === 'Enter' && !e.shiftKey) return e.repeat ? 'swallow' : dictating ? 'end-speech' : 'send';
  const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
  if (dictating && plain && e.key.toLowerCase() === 'v') return e.repeat ? 'swallow' : 'end-speech';
  return null;
}

/**
 * What becomes of a dictation into the reply of a card as the queue moves: it goes on while that card is the current
 * one of a queue in view; it ends, its words kept in the field, when another card becomes current or the queue leaves
 * the pane (off, or the master's conversation looked at); it goes with a reply that closed.
 */
export function micFate(v: { replying: number | null; selected: number | null; covering: boolean }): 'keep' | 'stop' | 'drop' {
  if (v.replying === null) return 'drop';
  return v.covering && v.selected === v.replying ? 'keep' : 'stop';
}

/** The cards of a group a batch "yes" (or "no") settles: the open ones that have the option, high-risk ones left out. */
export function batchTargets<T extends DecisionCard>(cards: T[], answer: 'yes' | 'no'): { card: T; option: string }[] {
  return cards.flatMap((card) => {
    if (card.status !== 'open' || card.risk === 'high') return [];
    const option = answer === 'yes' ? yesOption(card) : noOption(card);
    return option ? [{ card, option: option.id }] : [];
  });
}
