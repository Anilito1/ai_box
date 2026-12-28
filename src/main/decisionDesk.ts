import {
  askedOf,
  commits,
  DECISION_KINDS,
  DECISION_LIMITS,
  isActive,
  normalize,
  optionsOf,
  parseAsk,
  parseGiven,
  saidOf,
  takes,
  wordsOf,
  type ClosedDecision,
  type PastDecision,
  type DecisionAnswer,
  type DecisionCard,
  type DecisionLink,
} from '../shared/decisions';
import type { Topic } from '../shared/topics';
import type { DecisionDetail, DecisionSubmitResult, PermissionDecision } from '../shared/types';
import { DecisionQueue, type StoredCard } from './decisions';
import { t, tn } from './i18n';
import { check } from './topicMemory';

/** What the desk needs of the hub: its sessions, its topics and its memory, and nothing of how they work. */
export interface DeskHost {
  /** Why the master cannot take a message now ("" when it can). */
  masterDown(): string;
  /**
   * A message of the user to the master, which answers these topics of its. `only`: it is about nothing else. `file`: a
   * text attached to it. Throws when nothing left.
   */
  tellMaster(text: string, topics: string[], only: boolean, file?: { name: string; text: string }): void;
  /** A worker by its name, and where it works. */
  worker(name: string): { name: string; cwd: string } | null;
  /** Answers a pending permission request; false when it no longer waits. */
  answerPermission(request: string, decision: PermissionDecision): boolean;
  topics(): Topic[];
  /** The topic a worker works for ("" : none). */
  topicOf(worker: string): string;
  /** The topic the master is on ("" : none). */
  currentTopic(): string;
  /** The question a topic asked was withdrawn: it waits for the user no more. */
  withdrawn(topic: string): void;
  /** Main folder of the repo a folder belongs to ("" : none). */
  repoOf(cwd: string): string;
  /** A line in the master's conversation, with the way to answer this card. */
  note(text: string, card: number): void;
  /** A new question waits for the user. */
  asked(card: { title: string; topic: string }): void;
  speedrun(): boolean;
  /** Records a decision in a topic's memory; throws when the memory refuses it. */
  remember(topic: string, text: string, source: string): void;
  /** Runs git in a folder and gives its output. */
  git(cwd: string, args: string[]): Promise<string>;
}

/** A permission request as the desk mirrors it. */
export interface PermissionAsk {
  /** Id of the request: what `answerPermission` takes. */
  id: string;
  /** Name of the session that asks, and whether it is a worker. */
  session: string;
  worker: boolean;
  cwd: string;
  tool: string;
  summary: string;
  detail: string;
  reason: string;
  canAlways: boolean;
}

/**
 * A request as the master may answer it for the user on the phone (Remote Control): who asks, what, its choices. The
 * user confirms each answer in Claude Code's own prompt, which shows `from` and `request`: the call must carry them as
 * they are here, so that what the user approves is what gets answered.
 */
export interface RemoteCard {
  id: number;
  from: string;
  kind: string;
  request: string;
  context: string[];
  /** Never "always": a rule for good is not given from the phone. */
  choices: { id: string; label: string }[];
}
export type RemoteCheck = { ok: true; card: RemoteCard; choice: string } | { ok: false; error: string };

/** Characters one sending may take of a topic's memory, which is small and read by every session of the topic. */
const MEMORY_MAX = 1200;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const same = (v: unknown) => (typeof v === 'string' ? oneLine(v) : '');

const clip = (text: string, max: number): string => {
  const flat = oneLine(text);
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** The memory takes no secret nor address: one in a title must not keep the others out. */
const storable = (text: string): boolean => {
  try {
    check(text, { actor: 'user', source: 'decision', anonymized: true });
    return true;
  } catch {
    return false;
  }
};

const kindLabel = (kind: string): string => ((DECISION_KINDS as readonly string[]).includes(kind) ? t(`decision.kind.${kind}` as 'decision.kind.question') : kind);

type Answers = { card: StoredCard; answer: DecisionAnswer }[];

/**
 * Beyond `message` characters (about 30,000 tokens), a message could be more than the master's model takes at once: the
 * replies longer than `start` go whole in an attached file. Its lines stay short enough for the tools that read it,
 * which cut the longest.
 */
export const LONG_ANSWERS = { message: 100_000, start: 300, line: 1000 };

/** The user's answers as the master reads them, in one message: a line each. */
export function answersMessage(answers: Answers): { text: string; file?: { name: string; text: string } } {
  const head = t('decision.msg.head', { n: String(answers.length) });
  const message = (...lines: string[]) => [head, ...lines].join('\n');
  const whole = answerLines(answers, Infinity);
  const text = message(...whole);
  if (text.length <= LONG_ANSWERS.message) return { text };
  const name = t('decision.msg.fileName');
  const short = message(t('decision.msg.file'), ...answerLines(answers, LONG_ANSWERS.start));
  // Too many of them, even short: the file has every line.
  if (short.length > LONG_ANSWERS.message) return { text: message(t('decision.msg.allInFile')), file: { name, text: whole.map((line) => `${wrap(line)}\n`).join('\n') } };
  const long = answers.filter(({ answer }) => oneLine(wordsOf(answer)).length > LONG_ANSWERS.start);
  return { text: short, file: { name, text: long.map(({ card, answer }) => `#${card.id} ${card.title}\n\n${wrap(wordsOf(answer))}\n`).join('\n') } };
}

/** The same words, on lines of a bounded length, broken at spaces when there are some. */
const wrap = (text: string): string => text.replace(new RegExp(`([^\\n]{1,${LONG_ANSWERS.line}})(?:[^\\S\\n]+|$)|([^\\n]{${LONG_ANSWERS.line}})`, 'gmu'), (_all, words?: string, solid?: string) => `${words ?? solid}\n`).replace(/\n+$/, '');

/** `max`: longer replies give only their start, and say where the rest is. */
function answerLines(answers: Answers, max: number): string[] {
  return answers.map(({ card, answer }) => {
    const { as, label, text } = saidOf(card, answer);
    const flat = oneLine(text);
    const words = flat.length > max ? t('decision.msg.start', { text: flat.slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trimEnd(), id: String(card.id) }) : flat ? t('decision.msg.words', { text: flat }) : '';
    const said = as === 'choice' ? [label, words] : [[t(`decision.msg.${as}`), label || words].filter(Boolean).join(t('decision.msg.colon')), label ? words : ''];
    return [
      `#${card.id} ${card.title} → ${said.filter(Boolean).join(', ')}`,
      commits(card, answer) ? t('decision.msg.final') : '',
      card.topic ? t('decision.msg.topic', { title: card.topicTitle || card.topic, id: card.topic }) : '',
      card.worker ? t('decision.msg.worker', { worker: card.worker }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  });
}

/**
 * The decisions desk: where cards come from (the master's `ask_decision`, a permission request, a topic that waits)
 * and where the user's answers go. The queue only knows generic actions; this is their translation.
 */
export class DecisionDesk {
  /** The permission requests that wait, as their sessions asked them: what the phone is shown of them. */
  private readonly asks = new Map<string, PermissionAsk>();

  constructor(
    private readonly queue: DecisionQueue,
    private readonly host: DeskHost,
  ) {
    // A permission request does not outlive the process that made it.
    queue.expire((c) => c.source === 'permission', t('decision.note.restart'));
  }

  list(): DecisionCard[] {
    return this.queue.list();
  }

  closed(): ClosedDecision[] {
    return this.queue.closed();
  }

  past(): PastDecision[] {
    return this.queue.past();
  }

  /** `ask_decision`: files one card and answers at once; the master goes on working. */
  ask(raw: unknown): string {
    const parsed = parseAsk(raw);
    if (!parsed.ok) throw new Error(t('decision.invalid', { error: parsed.error }));
    const call = parsed.call;
    const named = (name: string) => {
      const w = this.host.worker(name);
      if (!w) throw new Error(t('worker.notFound', { name }));
      return w;
    };
    const worker = call.worker ? named(call.worker) : null;
    const topicId = call.topic || (worker ? this.host.topicOf(worker.name) : '') || this.host.currentTopic();
    const topic = this.host.topics().find((o) => o.id === topicId);
    if (call.topic && !topic) throw new Error(t('decision.noTopic', { id: call.topic }));
    const links = call.links.map((l): DecisionLink => {
      if (l.kind === 'url') return { kind: 'url', url: l.url };
      const w = named(l.worker);
      return l.kind === 'report' ? { kind: 'report', worker: w.name } : { kind: l.kind, ref: l.ref, cwd: w.cwd, worker: w.name };
    });
    const { card, duplicate } = this.queue.add({
      kind: call.kind,
      source: 'master',
      ref: '',
      title: call.title,
      context: call.context ? [call.context] : [],
      detail: call.detail,
      options: optionsOf(call.options, t('decision.yes'), t('decision.no')),
      recommended: call.options.length === 0 ? (call.recommended === 1 ? 'yes' : 'no') : `o${call.recommended}`,
      reason: call.reason,
      links,
      items: [],
      final: call.final,
      topic: topic?.id ?? '',
      topicTitle: topic?.title ?? '',
      repo: (worker ? this.host.repoOf(worker.cwd) : '') || (topic?.repo ?? ''),
      worker: worker?.name ?? '',
    });
    if (duplicate) return t('decision.duplicate', { id: String(card.id) });
    this.host.asked(card);
    // Out of speedrun mode nothing shows the queue: the conversation says a card waits.
    if (!this.host.speedrun()) this.host.note(t('notice.decisionFiled', { id: String(card.id), title: card.title }), card.id);
    return t('decision.created', { id: String(card.id), open: String(this.queue.active('master').length) });
  }

  /** `withdraw_decision`: the master takes back a card nobody answered yet, its own or the question of a topic. */
  withdraw(id: number, reason: string): string {
    const card = this.queue.get(id);
    const note = reason.trim() ? t('decision.note.byMaster', { reason: clip(reason, DECISION_LIMITS.reason) }) : t('decision.note.byMasterPlain');
    if (this.queue.expire((c) => c.id === id && c.source !== 'permission', note) === 0) throw new Error(t('decision.notYours', { id: String(id) }));
    // Its topic waits no more either, or it would file the question again.
    if (card?.source === 'topic') this.host.withdrawn(card.ref);
    return t('decision.withdrawn', { id: String(id) });
  }

  /** The number of the card that asks a topic's own question, 0 without one (a card of the master's stands for it). */
  cardOf(topic: string): number {
    return this.queue.active('topic').find((c) => c.ref === topic)?.id ?? 0;
  }

  /** The questions that wait on a topic; `own`: without the topic's own. */
  openOn(topic: string, own = false): { id: number; title: string }[] {
    return this.queue.active().flatMap((c) => (c.topic === topic && c.source !== 'permission' && !(own && c.source === 'topic') ? [{ id: c.id, title: c.title }] : []));
  }

  /** A permission request waits: its card joins the queue. */
  permissionAsked(ask: PermissionAsk): void {
    this.asks.set(ask.id, ask);
    const yesNo = optionsOf([], t('decision.allow'), t('decision.deny'));
    this.queue.add({
      kind: 'permission',
      source: 'permission',
      ref: ask.id,
      title: clip(t('decision.perm.title', { session: ask.session, tool: ask.tool }), DECISION_LIMITS.question),
      context: [clip([ask.summary, ask.reason].filter(Boolean).join(' — '), 600)].filter(Boolean),
      detail: ask.detail,
      options: ask.canAlways ? [...yesNo, { id: 'always', label: t('decision.always') }] : yesNo,
      recommended: '',
      reason: '',
      links: ask.worker ? [{ kind: 'report', worker: ask.session }] : [],
      items: [],
      final: false,
      repo: this.host.repoOf(ask.cwd),
      worker: ask.worker ? ask.session : '',
      ...this.topicFields(ask.worker ? this.host.topicOf(ask.session) : this.host.currentTopic()),
    });
  }

  /** The request was answered in its own conversation, or withdrawn (null). */
  permissionSettled(request: string, decision: PermissionDecision | null): void {
    this.asks.delete(request);
    const mine = (c: StoredCard) => c.source === 'permission' && c.ref === request;
    if (!decision) this.queue.expire(mine, t('decision.note.withdrawn'));
    else this.queue.settle(mine, decision.behavior === 'deny' ? 'no' : decision.behavior === 'always' ? 'always' : 'yes', t('decision.note.elsewhere'));
  }

  /**
   * Topics that wait for the user have their card, unless the master already filed one; the others lose theirs. A topic
   * waits until its question is answered or withdrawn (TopicTracker.waits), so a card never goes because time passed.
   */
  syncTopics(): void {
    const topics = this.host.topics();
    const waiting = new Map(topics.filter((o) => o.awaiting).map((o) => [o.id, o]));
    const title = (o: Topic) => clip(o.question || o.title, DECISION_LIMITS.question);
    const mine = (c: StoredCard) => c.source === 'topic';
    this.queue.expire((c) => mine(c) && !waiting.has(c.ref), t('decision.note.answered'));
    this.queue.expire((c) => mine(c) && title(waiting.get(c.ref)!) !== c.title, t('decision.note.changed'));
    const active = this.queue.active();
    for (const topic of waiting.values()) {
      if (active.some((c) => c.topic === topic.id && (c.source === 'master' || c.source === 'topic'))) continue;
      const { card, duplicate } = this.queue.add({
        kind: 'question',
        source: 'topic',
        ref: topic.id,
        title: title(topic),
        context: [],
        detail: '',
        options: optionsOf([], t('decision.yes'), t('decision.no')),
        recommended: '',
        reason: '',
        links: topic.workers.flatMap((name): DecisionLink[] => (this.host.worker(name) ? [{ kind: 'report', worker: name }] : [])).slice(-DECISION_LIMITS.links), // the latest: a topic keeps them all
        items: [],
        final: false,
        topic: topic.id,
        topicTitle: topic.title,
        repo: topic.repo ?? '',
        worker: '',
      });
      if (!duplicate) this.host.asked(card);
    }
  }

  // ---------- answered from the phone, through the master (Remote Control) ----------

  /** The requests that wait for the user, the riskiest first. `brief`: without their long detail. */
  remoteCards(brief = false): RemoteCard[] {
    const risky = (c: StoredCard) => (c.risk === 'high' ? 0 : 1);
    const cards = this.queue.active().sort((a, b) => risky(a) - risky(b) || a.id - b.id);
    return cards.flatMap((c) => {
      const card = this.remoteCard(c, brief);
      return card ? [card] : [];
    });
  }

  private remoteCard(c: StoredCard, brief = false): RemoteCard | null {
    const ask = c.source === 'permission' ? this.asks.get(c.ref) : undefined;
    if (c.source === 'permission' && !ask) return null;
    return {
      id: c.id,
      from: ask ? ask.session : c.worker || 'master',
      kind: c.kind,
      request: clip(ask ? `${ask.tool}: ${ask.summary}` : c.title, 300),
      context: ask || brief || !c.detail ? c.context : [...c.context, c.detail],
      choices: c.options
        .filter((o) => o.id !== 'always')
        .map((o) => ({ id: o.id, label: saidOf(c, { kind: 'choose', option: o.id }).as === 'done' ? t('decision.msg.done') : o.label })),
    };
  }

  /** Still waits for an answer. */
  isOpen(id: number): boolean {
    const card = this.queue.get(id);
    return !!card && isActive(card);
  }

  /** An answer from the phone, checked before anything is asked of the user: the request waits, the call names it right. */
  remoteCheck(raw: unknown): RemoteCheck {
    const a = (raw && typeof raw === 'object' ? raw : {}) as { id?: unknown; choice?: unknown; from?: unknown; request?: unknown };
    const id = typeof a.id === 'number' && Number.isInteger(a.id) ? a.id : -1;
    const stored = this.queue.get(id);
    const card = stored && isActive(stored) ? this.remoteCard(stored) : null;
    if (!card) return { ok: false, error: t('remote.answer.gone', { id: String(a.id) }) };
    const choice = typeof a.choice === 'string' ? a.choice : '';
    if (!card.choices.some((o) => o.id === choice)) return { ok: false, error: t('remote.answer.choice', { id: String(id), choices: card.choices.map((o) => o.id).join(', ') }) };
    if (same(a.from) !== same(card.from) || same(a.request) !== same(card.request)) return { ok: false, error: t('remote.answer.mismatch', { id: String(id), from: card.from, request: card.request }) };
    return { ok: true, card, choice };
  }

  /** The answer the user confirmed on the phone: checked again, then given like a click on the card. */
  async answerRemote(raw: unknown): Promise<string> {
    const checked = this.remoteCheck(raw);
    if (!checked.ok) throw new Error(checked.error);
    const { card, choice } = checked;
    const stored = this.queue.get(card.id)!;
    if (stored.source === 'permission') this.answerPermission(stored, choice);
    else this.deliver([{ card: stored, answer: { kind: 'choose', option: choice } }], t('decision.note.phone'));
    const label = card.choices.find((o) => o.id === choice)?.label || choice;
    return t('remote.answer.done', { id: String(card.id), from: card.from, request: card.request, choice: label });
  }

  /**
   * The answers the user went through, confirmed at once: one message to the master, then the cards are settled. All or
   * nothing. An answer to a question that has gone or changed since stops the whole of it (`changed`), so that what the
   * user confirms is what leaves; a permission is never answered this way. A second call finds the cards settled.
   */
  submit(raw: unknown): DecisionSubmitResult {
    const given = parseGiven(raw);
    if (!given) return { ok: false, error: 'invalid' };
    const answers = given.flatMap(({ id, asked, answer }) => {
      const card = this.queue.get(id);
      return card && isActive(card) && card.source !== 'permission' && askedOf(card) === asked && takes(card, answer) ? [{ card, answer }] : [];
    });
    if (answers.length < given.length) return { ok: false, error: 'changed' };
    try {
      this.deliver(answers);
    } catch (e) {
      return { ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) };
    }
    return { ok: true };
  }

  /** The long form of a card and the stat of its git links. */
  async detail(id: unknown): Promise<DecisionDetail | null> {
    const card = typeof id === 'number' ? this.queue.get(id) : undefined;
    if (!card) return null;
    const links = await Promise.all(
      card.links.flatMap((link) => {
        if (link.kind !== 'diff' && link.kind !== 'commit') return [];
        const args = link.kind === 'diff' ? ['diff', '--stat', '--stat-width=100', link.ref, '--'] : ['show', '--stat', '--stat-width=100', '--date=short', '--format=%h %s%n%an, %ad', link.ref, '--'];
        return [
          this.host.git(link.cwd, args).then(
            (out) => ({ ref: link.ref, ok: true, text: out.trimEnd().slice(0, 4000) || t('decision.diff.empty') }),
            (e: unknown) => ({ ref: link.ref, ok: false, text: e instanceof Error ? e.message : String(e) }),
          ),
        ];
      }),
    );
    return { text: card.detail, links };
  }

  private topicFields(id: string): { topic: string; topicTitle: string } {
    const topic = id ? this.host.topics().find((o) => o.id === id) : undefined;
    return { topic: topic?.id ?? '', topicTitle: topic?.title ?? '' };
  }

  /** Answers to cards of the master, or to topics that wait: one message, then each decision in its topic's memory. */
  private deliver(answers: { card: StoredCard; answer: DecisionAnswer }[], note = ''): void {
    const down = this.host.masterDown();
    if (down) throw new Error(down);
    const answered = new Set(answers.map(({ card }) => card.id));
    // A topic whose own question was passed over still waits, unless a card answered here asks the same thing.
    const words = (topic: string, title: string) => `${topic}|${normalize(title)}`;
    const settled = new Set(answers.map(({ card }) => words(card.topic, card.title)));
    const asking = new Set(this.queue.active('topic').flatMap((c) => (answered.has(c.id) || settled.has(words(c.ref, c.title)) ? [] : [c.ref])));
    const known = new Set(this.host.topics().map((o) => o.id));
    const topics = [...new Set(answers.map(({ card }) => card.topic))].filter((id) => known.has(id) && !asking.has(id));
    const only = topics.length === 1 && answers.every(({ card }) => card.topic === topics[0]);
    const message = answersMessage(answers);
    this.queue.decide(answers, () => this.host.tellMaster(message.text, topics, only, message.file), note);
    for (const topic of known) {
      const mine = answers.filter(({ card }) => card.topic === topic);
      if (mine.length > 0) this.remember(topic, mine);
    }
  }

  /**
   * The choices, never what the user typed, as one entry: an entry each, and thirty answers would fill the topic's
   * memory. Those past `MEMORY_MAX` characters are only counted, and so is a title the memory would refuse.
   */
  private remember(topic: string, answers: Answers): void {
    const lines: string[] = [];
    let size = 0;
    for (const { card, answer } of answers) {
      const { as, label } = saidOf(card, answer);
      const choice = answer.kind === 'reply' ? t('decision.memory.reply') : label || t(`decision.msg.${as}` as 'decision.msg.yes');
      const line = t('decision.memory', { id: String(card.id), kind: kindLabel(card.kind), title: card.title, choice });
      if (!storable(line)) continue;
      size += line.length;
      if (lines.length > 0 && size > MEMORY_MAX) break;
      lines.push(line);
    }
    const ids = answers.map(({ card }) => card.id);
    const more = answers.length - lines.length;
    if (more > 0) lines.push(tn('decision.memory.more', more));
    try {
      this.host.remember(topic, lines.join('\n'), ids.length > 1 ? `decision#${ids[0]}-${ids.at(-1)}` : `decision#${ids[0]}`);
    } catch {
      /* a full memory, or a conflict, does not undo the decision */
    }
  }

  /** The request's own session gets the answer, and tells the queue (`permissionSettled`). */
  private answerPermission(card: StoredCard, option: string): void {
    if (!this.host.answerPermission(card.ref, { behavior: option === 'yes' ? 'allow' : 'deny' })) throw new Error(t('decision.gone'));
  }
}
