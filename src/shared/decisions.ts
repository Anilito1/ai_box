/**
 * The decisions queue (docs/speedrun.md): what waits for the user's answer, as uniform cards. Pure: the card, what a
 * producer must give, how it is answered, and the answers kept until they are sent together. No I/O.
 */

/** The kinds the hub itself makes. A card's `kind` is free text: another source brings its own. */
export const DECISION_KINDS = ['question', 'validation', 'permission', 'budget', 'conflict'] as const;
/** The kinds the master may ask for: a permission card is only ever the mirror of a real request. */
export const ASK_KINDS = ['question', 'validation', 'budget', 'conflict'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export type DecisionStatus = 'open' | 'decided' | 'expired';
export type DecisionRisk = 'low' | 'medium' | 'high';

export interface DecisionOption {
  id: string;
  label: string;
  /** Said yes or no by whoever made the card; named options have none (`answersOf` reads them). */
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
  /** At most one short line (older cards: up to three). */
  context: string[];
  /** The long form, shown on demand: what explains the question, the command to allow, the edit to make. */
  detail: string;
  options: DecisionOption[];
  /** Id of the option the master recommends; empty: none. */
  recommended: string;
  reason: string;
  links: DecisionLink[];
  items: DecisionItem[];
  /** Its producer says a yes cannot be undone. */
  final: boolean;
  topic: string;
  topicTitle: string;
  /** Main folder of the repo it is about ("" : none). */
  repo: string;
  worker: string;
}

/** A card of the queue, as the renderer gets it (the long `detail` is asked for on demand). */
export interface DecisionCard extends Omit<DecisionDraft, 'detail' | 'final'> {
  /** The "#12" of the card: never reused. */
  id: number;
  status: DecisionStatus;
  risk: DecisionRisk;
  riskScore: number;
  /** Why it scores what it does, as short tags ("prod", "delete"). */
  riskWhy: string[];
  createdAt: number;
  decidedAt: number | null;
  /** Id of the option chosen ("" for a free reply or an expired card). */
  choice: string;
  reply: string;
  /** What closed it without an answer, or what its handler has to say. */
  note: string;
}

/** The user's answer to a card: one of its options (with a word of theirs), or their own words. */
export type DecisionAnswer = { kind: 'choose'; option: string; reply?: string } | { kind: 'reply'; text: string };

/** What the window sends: an answer, and the question it was given to (`askedOf`). */
export interface GivenAnswer {
  id: number;
  asked: string;
  answer: DecisionAnswer;
}

/**
 * A card that waits for nothing any more, as the window needs it: to say what became of an answer not sent yet.
 * `reply` is only the mark of the user's words (`replyMark`): the window has them already when they are its own.
 */
export type ClosedDecision = Pick<DecisionCard, 'id' | 'status' | 'note' | 'choice' | 'reply'>;

/** A decision taken, or a question that went without one, to read again. `answer`: the option chosen, '' for the user's own words alone. */
export interface PastDecision extends Pick<DecisionCard, 'id' | 'title' | 'context' | 'topic' | 'topicTitle' | 'worker' | 'reply' | 'note'> {
  at: number;
  decided: boolean;
  answer: string;
}

/** The closed cards as the user reads them again, the latest first. A permission ends with its run: it is no decision to go back to. */
export const pastOf = (cards: DecisionCard[]): PastDecision[] =>
  cards
    .filter((c) => !isActive(c) && c.source !== 'permission')
    .map((c) => ({
      id: c.id,
      title: c.title,
      context: c.context,
      topic: c.topic,
      topicTitle: c.topicTitle,
      worker: c.worker,
      reply: c.reply,
      note: c.note,
      at: c.decidedAt ?? c.createdAt,
      decided: c.status === 'decided',
      answer: c.options.find((o) => o.id === c.choice)?.label ?? '',
    }))
    .sort((a, b) => b.at - a.at || b.id - a.id);

/** Enough of a reply to recognise it, so that long ones do not travel again with every state of the hub. */
export const replyMark = (reply: string): string => (reply.length > 200 ? `${reply.slice(0, 200)}…${reply.length}` : reply);

/**
 * `title` and `context` are what the user reads before answering: short enough for one glance. `question`: a question
 * the hub takes from a topic, already cut to that by the topics.
 */
export const DECISION_LIMITS = { title: 80, question: 200, context: 100, options: 4, label: 40, reason: 200, detail: 1500, links: 4, reply: 20_000, stored: 6000 };

const YES_NO = 2;

/** A git reference or range the hub may hand to git: no option, no shell character. */
export const isGitRef = (v: unknown): v is string => typeof v === 'string' && /^\w[\w./@^~{}-]{0,199}$/.test(v);

/** What the master gave `ask_decision`, checked and cleaned; `error` says what to fix. */
export interface AskCall {
  kind: AskKind;
  title: string;
  context: string;
  detail: string;
  /** Empty: yes or no. */
  options: string[];
  /** Rank (1-based) of the recommended option; with yes/no, 1 is yes. */
  recommended: number;
  reason: string;
  final: boolean;
  topic: string;
  worker: string;
  links: { kind: 'report' | 'diff' | 'commit' | 'url'; worker: string; ref: string; url: string }[];
}

/** "Who…", "Which…", "Quelle…": no yes answers it. At the start of the question, or after what introduces it. */
const OPEN_WORD = /(?:^|[:;.?!]\s*)(?:(?:à|a|de|pour|avec|dans|chez|sur|vers|to|for|with|in|on|at)\s+)?(?:quel(?:le)?s?|qui|que|quoi|qu['’]est-ce|quand|où|comment|combien|pourquoi|le(?:s)?quel(?:le)?s?|laquelle|what|which|who|whom|whose|when|where|how|why)(?=[\s'’?]|$)/iu;
const isOpenQuestion = (title: string) => OPEN_WORD.test(title);

/**
 * The strict part of `ask_decision`: a card is one question, short enough to answer at a glance, by yes or no unless it
 * names its options. What explains it goes to `detail`. Too long is refused rather than cut: the master rewrites it.
 */
export function parseAsk(raw: unknown): { ok: true; call: AskCall } | { ok: false; error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bad = (error: string) => ({ ok: false as const, error });
  const L = DECISION_LIMITS;
  if (!ASK_KINDS.includes(o.kind as AskKind)) return bad(`kind: one of ${ASK_KINDS.join(', ')}`);
  const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const title = text(o.title);
  if (title.length < 8 || title.length > L.title) return bad(`title: one question, 8 to ${L.title} characters (this one has ${title.length}); what explains it goes to detail`);
  if (!title.endsWith('?') || title.indexOf('?') !== title.length - 1) return bad('title: one question, and only one, ending with "?"');
  const context = text(o.context);
  if (context.length > L.context) return bad(`context: one line, at most ${L.context} characters (this one has ${context.length}); the rest goes to detail`);
  const detail = typeof o.detail === 'string' ? o.detail.trim() : '';
  if (detail.length > L.detail) return bad(`detail: at most ${L.detail} characters (this one has ${detail.length})`);
  const given = o.options ?? [];
  if (!Array.isArray(given) || (given.length !== 0 && (given.length < 2 || given.length > L.options))) return bad(`options: 2 to ${L.options} labels, or none for yes/no`);
  const options = given.map(text);
  if (options.some((label) => !label || label.length > L.label)) return bad(`options: each label 1 to ${L.label} characters`);
  if (new Set(options.map((label) => label.toLowerCase())).size !== options.length) return bad('options: two options have the same label');
  if (options.length === 0 && isOpenQuestion(title)) return bad('title: yes or no does not answer it; ask it so that it does, or give options');
  const count = options.length || YES_NO;
  const recommended = o.recommended;
  if (typeof recommended !== 'number' || !Number.isInteger(recommended) || recommended < 1 || recommended > count) return bad(`recommended: the rank of your recommended option, 1 to ${count}`);
  const reason = text(o.reason);
  if (reason.length < 3 || reason.length > L.reason) return bad(`reason: why you recommend it, 3 to ${L.reason} characters`);
  const worker = text(o.worker);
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
  return { ok: true, call: { kind: o.kind as AskKind, title, context, detail, options, recommended, reason, final: o.final === true, topic: text(o.topic), worker, links } };
}

/** The options of a card made from labels: `o1`..`o4`, or yes/no when none is given (labels filled by the caller). */
export function optionsOf(labels: string[], yes: string, no: string): DecisionOption[] {
  if (labels.length === 0) return [{ id: 'yes', label: yes, role: 'yes' }, { id: 'no', label: no, role: 'no' }];
  return labels.map((label, i) => ({ id: `o${i + 1}`, label }));
}

/** The words of a question, whatever their case, accents and punctuation. */
export const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * What makes two cards the same decision: the object they mirror when they have one, else their kind, topic, worker
 * and title (case, accents and punctuation aside). Only one such card is open at a time.
 */
export function dedupeKey(d: Pick<DecisionDraft, 'source' | 'ref' | 'kind' | 'topic' | 'worker' | 'title'>): string {
  return d.ref ? `${d.source}#${d.ref}` : `${d.source}|${d.kind}|${d.topic}|${d.worker}|${normalize(d.title)}`;
}

/** Words that commit to something hard to take back, in what the card says (French and English). */
const RISK_WORDS: [tag: string, points: number, re: RegExp][] = [
  ['irreversible', 30, /(?<!\b(?:pas|rien|non|aucun|aucune|sans|not|nothing|never)\b[^.,;:!?\n]{0,20})(?:irr[ée]versible|d[ée]finiti(?:f|ve))|cannot be undone|no way back/i],
  ['delete', 20, /\brm\s+-[a-z]*r|supprim|\bdelet|\bdrop\s|\btruncate\b|\befface|\bpurge|reset\s+--hard|\bclean\s+-[a-z]*f/i],
  ['force', 25, /--force\b|\bforce[- ]push|push\s+-f\b|--no-verify/i],
  ['prod', 20, /\bprod(uction)?\b|\bd[ée]ploi|\bdeploy|\brelease\b|\bpubli(sh|e)|mise en ligne/i],
  ['main', 20, /\b(merge|push|rebase|fusion\w*)\b[^.\n]{0,60}\b(main|master)\b|\b(main|master)\b[^.\n]{0,40}\b(merge|push|fusion\w*)\b/i],
  ['migration', 20, /\bmigration|\balter\s+table\b|\bsch[ée]ma\b/i],
  ['money', 20, /[€$£]\s?\d|\d\s?[€$£]|\bpay(er|ment|ant)?\b|\bfactur|\bbilling\b|\babonnement|\bsubscription/i],
  ['secrets', 20, /\bsecret|\btoken\b|\bcredential|\bmot de passe|\bpassword|\.env\b|\bapi[ _-]?key|cl[ée] api/i],
];
const KIND_POINTS: Record<string, number> = { question: 10, validation: 25, permission: 30, conflict: 35, budget: 45 };

const riskLevel = (score: number): DecisionRisk => (score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low');

/**
 * How much a reflex "yes" could cost: the card's kind, the words that commit, and its producer's word that a yes is
 * final. The user only ever sees that last one (`isFinal`); the score orders the requests answered from the phone.
 */
export function riskOf(d: Pick<DecisionDraft, 'kind' | 'title' | 'context' | 'detail' | 'options' | 'final'>): { score: number; level: DecisionRisk; why: string[] } {
  const text = [d.title, ...d.context, d.detail.slice(0, 2000), ...d.options.map((o) => o.label)].join('\n');
  const hits = RISK_WORDS.filter(([tag, , re]) => (tag === 'irreversible' && d.final) || re.test(text));
  const scored = (KIND_POINTS[d.kind] ?? 20) + hits.reduce((n, [, points]) => n + points, 0);
  const score = Math.min(100, Math.max(scored, d.final ? 60 : 0));
  return { score, level: riskLevel(score), why: hits.map(([tag]) => tag) };
}

/** A yes cannot be undone: the one warning the user gets, confirmed before it is sent. */
export const isFinal = (c: Pick<DecisionCard, 'riskWhy'>): boolean => c.riskWhy.includes('irreversible');

export const isActive = (c: Pick<DecisionCard, 'status'>) => c.status === 'open';

/** What a question is filed under in the table: its topic, else its repo; '' for none. */
export const groupOf = (c: Pick<DecisionCard, 'topic' | 'topicTitle' | 'repo'>): string => c.topic || c.topicTitle || c.repo;

/**
 * Lines side by side by group, in the order they were filed: the group whose first question is the oldest comes first,
 * and a new question goes last of its group. `first` remembers where each group stands, so that its first question
 * leaving moves no other; a group nobody is in any more is forgotten.
 */
export function byGroup<T extends { id: number; group: string }>(lines: T[], first: Map<string, number> = new Map()): T[] {
  const oldest = [...lines].sort((a, b) => a.id - b.id);
  const groups = new Set(oldest.map((l) => l.group));
  for (const group of first.keys()) if (!groups.has(group)) first.delete(group);
  for (const { group, id } of oldest) if (!first.has(group)) first.set(group, id);
  return oldest.sort((a, b) => first.get(a.group)! - first.get(b.group)! || a.id - b.id);
}

/** The questions the user goes through. A permission is not one of them: it is answered on its own, where its session asks it. */
export const questionsOf = (cards: DecisionCard[]): DecisionCard[] => cards.filter((c) => isActive(c) && c.source !== 'permission').sort((a, b) => a.id - b.id);

/**
 * What waits for the user in the master's conversation, for every count the app shows of it: the questions, and the
 * approvals the master itself asks for (a worker's shows on that worker).
 */
export const waitingOf = (cards: DecisionCard[]): DecisionCard[] => cards.filter((c) => isActive(c) && (c.source !== 'permission' || !c.worker));

// ---------- how a card is answered ----------

/** `todo`: something to do rather than a question. `open`: only words answer it. */
export type AnswerShape = 'yes-no' | 'choices' | 'todo' | 'open';

/** The answers a card offers. `rest`: what is neither yes nor no, shown as named. */
export interface CardAnswers {
  shape: AnswerShape;
  yes?: DecisionOption;
  no?: DecisionOption;
  rest: DecisionOption[];
}

/** "Oui, demain", or the whole of it ("Toutes", "Les deux"): "Tout supprimer" or "Les deux premières" is no plain yes. */
const SAYS_YES = /^(?:(?:oui|yes)(?=[\s,.;:!]|$)|(?:tout|toute|tous|toutes|(?:tous |toutes )?les (?:deux|trois|quatre|cinq|\d+)|all|everything|both)$)/iu;
/** "Ne garder que la dernière" does something: it is no refusal. */
const SAYS_NO = /^(?:non|aucun|aucune|rien|ne (?:pas|rien|plus)|pas|annuler|refuser|no|none|nothing|not|do not|don['’]t|cancel)(?=[\s,.;:!]|$)/iu;
/** Words that open a question and an option alike without being what is asked. */
const NO_VERB = ['avec', 'cette', 'dans', 'from', 'pour', 'sans', 'that', 'this', 'with'];
/** The label takes up the verb the question opens with ("Fusionner la branche ?", "Fusionner ce soir"). */
const echoes = (title: string, label: string) => {
  const [verb] = normalize(label).split(' ');
  return verb.length > 3 && !NO_VERB.includes(verb) && normalize(title).split(' ')[0] === verb;
};
/** It does what is asked, whole: neither "Garder seulement la dernière" nor "Garder tout sauf…". */
const goesAhead = (title: string, label: string) => echoes(title, label) && !/\b(?:seulement|uniquement|sauf|que|only|except)\b/iu.test(label);
/** "Annuler" refuses, unless it is the very thing asked ("Annuler la commande ?"). */
const refuses = (title: string, label: string) => SAYS_NO.test(label) && !echoes(title, label);
/** "This one or that one?": yes would not say which. What stands between brackets is not the question. */
const isAlternative = (title: string) => /\s(?:ou|or)\s/iu.test(title.replace(/\([^)]*\)/g, ''));

/**
 * What yes, no and the third answer stand for on a card. Named options become yes and no only when one of them plainly
 * refuses and one plainly accepts (the one recommended, when several do); else they are shown as they are.
 */
export function answersOf(card: Pick<DecisionCard, 'source' | 'title' | 'options' | 'recommended'>): CardAnswers {
  const { options, title } = card;
  const yes = options.find((o) => o.role === 'yes');
  const no = options.find((o) => o.role === 'no');
  if (yes && no) {
    // The master's topics ask freely: their words say whether yes or no answers them.
    if (card.source !== 'topic') return { shape: 'yes-no', yes, no, rest: [] };
    // Cut short by the topics: what it asks for at the end is not known.
    if (title.endsWith('…')) return { shape: 'open', rest: [] };
    if (!title.includes('?')) return { shape: 'todo', yes, rest: [] };
    if (title.split('?').length > 2 || isOpenQuestion(title) || isAlternative(title)) return { shape: 'open', rest: [] };
    return { shape: 'yes-no', yes, no, rest: [] };
  }
  if (options.length === 0) return { shape: 'open', rest: [] };
  const refusals = options.filter((o) => refuses(title, o.label));
  const others = options.filter((o) => !refusals.includes(o));
  const plain = others.filter((o) => SAYS_YES.test(o.label));
  const accepts = plain.length > 0 ? plain : others.filter((o) => goesAhead(title, o.label));
  const accept = accepts.length === 1 ? accepts[0] : accepts.find((o) => o.id === card.recommended);
  if (refusals.length !== 1 || !accept || isOpenQuestion(title) || isAlternative(title)) return { shape: 'choices', rest: options };
  return { shape: 'yes-no', yes: accept, no: refusals[0], rest: options.filter((o) => o !== accept && o !== refusals[0]) };
}

/** What an answer says: which of the three it is, the option behind it when the card named it, and the user's words. */
export interface AnswerSaid {
  as: 'yes' | 'no' | 'done' | 'other' | 'choice';
  label: string;
  text: string;
}

/** The user's own words in an answer. */
export const wordsOf = (answer: DecisionAnswer): string => (answer.kind === 'reply' ? answer.text : (answer.reply ?? '')).trim();

export function saidOf(card: Pick<DecisionCard, 'source' | 'title' | 'options' | 'recommended'>, answer: DecisionAnswer): AnswerSaid {
  const text = wordsOf(answer);
  if (answer.kind === 'reply') return { as: 'other', label: '', text };
  const { shape, yes, no } = answersOf(card);
  const option = card.options.find((o) => o.id === answer.option);
  // A plain yes or no is said as it was given, even to a question that the window would not ask so (the phone does).
  if (option?.role) return { as: option.role === 'no' ? 'no' : shape === 'todo' ? 'done' : 'yes', label: '', text };
  return { as: shape === 'choices' ? 'choice' : option === yes ? 'yes' : option === no ? 'no' : 'other', label: option?.label ?? '', text };
}

/** The answer goes ahead with something that cannot be undone: said in its row, and confirmed before it is sent. */
export const commits = (card: DecisionCard, answer: DecisionAnswer): boolean => {
  if (!isFinal(card) || answer.kind === 'reply') return false;
  const { as, label } = saidOf(card, answer);
  return as !== 'no' && !refuses(card.title, label);
};

/** Whether a card can take this answer. */
export const takes = (card: Pick<DecisionCard, 'options'>, answer: DecisionAnswer): boolean =>
  answer.kind === 'reply' ? answer.text.trim() !== '' : card.options.some((o) => o.id === answer.option);

/** What a key asks of the question it is on; null: not one of its keys. */
export type QuestionKey = { do: 'answer'; option: string } | { do: 'other' | 'voice' | 'detail' | 'up' | 'down' };

export function questionKey(answers: CardAnswers, key: string): QuestionKey | null {
  const pick = (o: DecisionOption | undefined): QuestionKey | null => (o ? { do: 'answer', option: o.id } : null);
  const k = key.toLowerCase();
  if (k === 'o') return pick(answers.yes);
  if (k === 'n') return pick(answers.no);
  if (/^[1-4]$/.test(k)) return pick(answers.rest[Number(k) - 1]);
  if (k === 'a') return { do: 'other' };
  if (k === 'v') return { do: 'voice' };
  if (k === 'd') return { do: 'detail' };
  if (k === 'arrowup') return { do: 'up' };
  if (k === 'arrowdown') return { do: 'down' };
  return null;
}

/** What a key does in the third answer's field; null: it is the field's (typing). `swallow`: eaten, nothing happens. */
export type ReplyKey = 'answer' | 'end-speech' | 'close' | 'swallow';

/**
 * A key in the third answer's field: Enter answers, Escape closes. While a dictation writes there, Enter and V end the
 * speech and answer nothing: the words settle in the field, to be read (and changed) first. A held Enter repeats, and
 * must not answer with what a dictation has just settled.
 */
export function replyKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean; isComposing: boolean }, dictating: boolean): ReplyKey | null {
  if (e.isComposing) return null;
  if (e.key === 'Escape') return 'close';
  if (e.key === 'Enter' && !e.shiftKey) return e.repeat ? 'swallow' : dictating ? 'end-speech' : 'answer';
  const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
  if (dictating && plain && e.key.toLowerCase() === 'v') return e.repeat ? 'swallow' : 'end-speech';
  return null;
}

// ---------- the answers given, until they are sent together ----------

/** The question as it was asked: an answer only ever goes with the very question it was given to. */
export const askedOf = (c: Pick<DecisionCard, 'createdAt' | 'title' | 'options'>): string => JSON.stringify([c.createdAt, c.title, ...c.options.map((o) => o.label)]);

/** What the user has for a question so far: their answer, and the words being typed. */
export interface AnswerDraft {
  asked: string;
  title: string;
  answer: DecisionAnswer | null;
  text: string;
}
export type AnswerDrafts = Record<number, AnswerDraft>;

/** The answer kept for a card, when it was given to this very question. */
export const draftOf = (drafts: AnswerDrafts, card: DecisionCard): AnswerDraft | undefined => {
  const draft = drafts[card.id];
  return draft?.asked === askedOf(card) ? draft : undefined;
};
export const answerTo = (drafts: AnswerDrafts, card: DecisionCard): DecisionAnswer | null => {
  const answer = draftOf(drafts, card)?.answer;
  return answer && takes(card, answer) ? answer : null;
};

/**
 * What the user had for a question that no longer stands: `text`, their words, for them to take back. `answered`: it
 * went with another answer than theirs (given from the phone).
 */
export interface GoneAnswer {
  id: number;
  title: string;
  answered: boolean;
  note: string;
  text: string;
}

/** Answers, given or being typed, whose question went (withdrawn, asked otherwise, answered elsewhere): never sent. */
export function goneOf(drafts: AnswerDrafts, cards: DecisionCard[], closed: ClosedDecision[]): GoneAnswer[] {
  const live = new Map(cards.map((c) => [c.id, c]));
  return Object.entries(drafts).flatMap(([key, draft]) => {
    const id = Number(key);
    const card = live.get(id);
    const text = draft.text.trim() || (draft.answer ? wordsOf(draft.answer) : '');
    if ((!draft.answer && !text) || (card && draftOf(drafts, card))) return [];
    const was = closed.find((c) => c.id === id);
    const answered = was?.status === 'decided';
    // This very answer went: the window closed before it could forget it.
    if (answered && draft.answer && was.choice === (draft.answer.kind === 'choose' ? draft.answer.option : '') && was.reply === replyMark(wordsOf(draft.answer))) return [];
    return [{ id, title: draft.title, answered, note: was?.note ?? '', text }];
  });
}

/** The drafts worth keeping: those of the questions that wait, and those whose question went, until they were seen. */
export function keptDrafts(drafts: AnswerDrafts, cards: DecisionCard[], closed: ClosedDecision[]): AnswerDrafts {
  const kept = new Set([...cards.filter((c) => draftOf(drafts, c)).map((c) => c.id), ...goneOf(drafts, cards, closed).map((g) => g.id)]);
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => kept.has(Number(id))));
}

/** Longer than an answer can be: refused where it is given, never cut (a quarter of an hour of dictation fits). */
export const tooLong = (words: string): boolean => words.trim().length > DECISION_LIMITS.reply;

const parsedAnswer = (raw: unknown): DecisionAnswer | null => {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  if (tooLong(text(a.reply)) || tooLong(text(a.text))) return null;
  if (a.kind === 'choose' && typeof a.option === 'string') return { kind: 'choose', option: a.option, ...(text(a.reply).trim() ? { reply: text(a.reply) } : {}) };
  return a.kind === 'reply' && text(a.text).trim() ? { kind: 'reply', text: text(a.text) } : null;
};

/** The drafts to store: words that are the answer itself are written once, since the window's storage is bounded. */
export const storedDrafts = (drafts: AnswerDrafts): string =>
  JSON.stringify(drafts, (_key, v: unknown) => {
    const d = v as Partial<AnswerDraft> | null;
    return d && typeof d === 'object' && d.answer && typeof d.text === 'string' && d.text === wordsOf(d.answer) ? { ...d, text: undefined } : v;
  });

/** The drafts as they were stored; what is malformed is dropped. */
export function parseDrafts(raw: string | null): AnswerDrafts {
  let saved: unknown;
  try {
    saved = JSON.parse(raw ?? 'null');
  } catch {
    return {};
  }
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(
    Object.entries(saved as Record<string, Partial<Record<keyof AnswerDraft, unknown>> | null>).flatMap(([id, d]) => {
      if (!Number.isInteger(Number(id)) || typeof d?.asked !== 'string' || typeof d.title !== 'string') return [];
      const answer = parsedAnswer(d.answer);
      return [[id, { asked: d.asked, title: d.title, answer, text: typeof d.text === 'string' ? d.text : answer ? wordsOf(answer) : '' }]];
    }),
  );
}

/** The answers the window sends, checked, however many; null when one of them is not an answer. One answer a question. */
export function parseGiven(raw: unknown): GivenAnswer[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const given = raw.flatMap((entry): GivenAnswer[] => {
    const g = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const answer = parsedAnswer(g.answer);
    return typeof g.id === 'number' && Number.isInteger(g.id) && typeof g.asked === 'string' && answer ? [{ id: g.id, asked: g.asked, answer }] : [];
  });
  return given.length === raw.length && new Set(given.map((g) => g.id)).size === given.length ? given : null;
}
