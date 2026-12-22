import {
  DECISION_LIMITS,
  DECISION_KINDS,
  isActive,
  optionsOf,
  parseAsk,
  sortCards,
  type DecisionAction,
  type DecisionCard,
  type DecisionLink,
} from '../shared/decisions';
import type { Topic } from '../shared/topics';
import type { DecisionActResult, DecisionDetail, PermissionDecision } from '../shared/types';
import { plainResult, DecisionQueue, type DecisionHandler, type StoredCard } from './decisions';
import { t } from './i18n';

/** What the desk needs of the hub: its sessions, its topics and its memory, and nothing of how they work. */
export interface DeskHost {
  /** Why the master cannot take a message now ("" when it can). */
  masterDown(): string;
  /** A message of the user to the master, filed in one of its topics ("" : none). */
  tellMaster(text: string, topic: string): void;
  /** A message to a worker, as the master would send it. Rejects when the worker cannot take it. */
  tellWorker(name: string, text: string): Promise<unknown>;
  /** A worker by its name: where it works and whether it still takes messages. */
  worker(name: string): { name: string; cwd: string; alive: boolean } | null;
  /** Answers a pending permission request; false when it no longer waits. */
  answerPermission(request: string, decision: PermissionDecision): boolean;
  topics(): Topic[];
  /** The topic a worker works for ("" : none). */
  topicOf(worker: string): string;
  /** The topic the master is on ("" : none). */
  currentTopic(): string;
  /** Main folder of the repo a folder belongs to ("" : none). */
  repoOf(cwd: string): string;
  /** A line in the master's conversation. */
  note(text: string): void;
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

const same = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** A long text as the lines of a card: at most three, cut at a space. */
function lines(text: string): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, ' ').trim();
  while (rest && out.length < DECISION_LIMITS.lines) {
    if (rest.length <= DECISION_LIMITS.line) {
      out.push(rest);
      break;
    }
    if (out.length === DECISION_LIMITS.lines - 1) {
      out.push(clip(rest, DECISION_LIMITS.line));
      break;
    }
    const cut = rest.lastIndexOf(' ', DECISION_LIMITS.line);
    const at = cut > DECISION_LIMITS.line / 2 ? cut : DECISION_LIMITS.line;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return out;
}

const kindLabel = (kind: string): string => ((DECISION_KINDS as readonly string[]).includes(kind) ? t(`decision.kind.${kind}` as 'decision.kind.question') : kind);

/** What the user chose, as the master or the worker reads it. */
function answerLine(card: StoredCard, action: Extract<DecisionAction, { kind: 'choose' | 'reply' }>): string {
  if (action.kind === 'reply') return t('decision.msg.reply', { text: action.text.trim() });
  const label = card.options.find((o) => o.id === action.option)?.label ?? action.option;
  const recommended = card.options.find((o) => o.id === card.recommended)?.label;
  const said = !recommended ? t('decision.msg.choice', { choice: label }) : card.recommended === action.option ? t('decision.msg.followed', { choice: label }) : t('decision.msg.against', { choice: label, recommended });
  return action.reply?.trim() ? `${said}\n${action.reply.trim()}` : said;
}

/**
 * The decisions desk: where cards come from (the master's `ask_decision`, a permission request, a topic that waits)
 * and where the user's answers go. The queue only knows generic actions; this is their translation.
 */
export class DecisionDesk {
  /** Answers held until the cards of one gesture all went through: one message per topic. */
  private outbox: { card: StoredCard; block: string; to: string; memory: string }[] = [];
  /** The permission requests that wait, as their sessions asked them: what the phone is shown of them. */
  private readonly asks = new Map<string, PermissionAsk>();

  constructor(
    private readonly queue: DecisionQueue,
    private readonly host: DeskHost,
  ) {
    const toMaster: DecisionHandler = { apply: (card, action) => this.answerMaster(card, action), flush: () => this.send() };
    queue.register('master', toMaster);
    queue.register('topic', toMaster);
    queue.register('permission', { apply: (card, action) => this.answerPermission(card, action) });
    // A permission request does not outlive the process that made it.
    queue.expire((c) => c.source === 'permission', t('decision.note.restart'));
  }

  list(): DecisionCard[] {
    return this.queue.list();
  }

  /** `ask_decision`: files one card and answers at once; the master goes on working. */
  ask(raw: unknown): string {
    const parsed = parseAsk(raw);
    if (!parsed.ok) throw new Error(t('decision.invalid', { error: parsed.error }));
    const call = parsed.call;
    const open = this.queue.active('master').length;
    if (open >= DECISION_LIMITS.openFromMaster) throw new Error(t('decision.full', { n: String(open) }));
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
      context: call.context,
      detail: '',
      options: optionsOf(call.options, t('decision.yes'), t('decision.no')),
      recommended: call.options.length === 0 ? (call.recommended === 1 ? 'yes' : 'no') : `o${call.recommended}`,
      reason: call.reason,
      links,
      items: [],
      declaredRisk: call.risk,
      topic: topic?.id ?? '',
      topicTitle: topic?.title ?? '',
      repo: (worker ? this.host.repoOf(worker.cwd) : '') || (topic?.repo ?? ''),
      worker: worker?.name ?? '',
      answerTo: worker ? call.answerTo : 'master',
    });
    if (duplicate) return t('decision.duplicate', { id: String(card.id) });
    // Out of speedrun mode nothing shows the queue: the conversation says a card waits.
    if (!this.host.speedrun()) this.host.note(t('notice.decisionFiled', { id: String(card.id), title: card.title }));
    return t('decision.created', { id: String(card.id), open: String(open + 1) });
  }

  /** `withdraw_decision`: the master takes back a card nobody answered yet. */
  withdraw(id: number, reason: string): string {
    const note = reason.trim() ? t('decision.note.byMaster', { reason: clip(reason, DECISION_LIMITS.line) }) : t('decision.note.byMasterPlain');
    if (this.queue.expire((c) => c.id === id && c.source === 'master', note) === 0) throw new Error(t('decision.notYours', { id: String(id) }));
    return t('decision.withdrawn', { id: String(id) });
  }

  /** A permission request waits: its card joins the queue. */
  permissionAsked(ask: PermissionAsk): void {
    this.asks.set(ask.id, ask);
    const yesNo = optionsOf([], t('decision.allow'), t('decision.deny'));
    this.queue.add({
      kind: 'permission',
      source: 'permission',
      ref: ask.id,
      title: clip(t('decision.perm.title', { session: ask.session, tool: ask.tool }), DECISION_LIMITS.title),
      context: lines([ask.summary, ask.reason].filter(Boolean).join(' — ')).slice(0, DECISION_LIMITS.lines),
      detail: ask.detail,
      options: ask.canAlways ? [...yesNo, { id: 'always', label: t('decision.always') }] : yesNo,
      recommended: '',
      reason: '',
      links: ask.worker ? [{ kind: 'report', worker: ask.session }] : [],
      items: [],
      declaredRisk: 'low',
      repo: this.host.repoOf(ask.cwd),
      worker: ask.worker ? ask.session : '',
      answerTo: 'worker',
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

  /** Topics that wait for the user have their card, unless the master already filed one; the others lose theirs. */
  syncTopics(): void {
    const topics = this.host.topics();
    const waiting = new Map(topics.filter((o) => o.awaiting).map((o) => [o.id, o]));
    const title = (o: Topic) => clip(o.question || o.title, DECISION_LIMITS.title);
    this.queue.expire((c) => c.source === 'topic' && (!waiting.has(c.ref) || title(waiting.get(c.ref)!) !== c.title), t('decision.note.answered'));
    const active = this.queue.active();
    for (const topic of waiting.values()) {
      if (active.some((c) => c.topic === topic.id && (c.source === 'master' || c.source === 'topic'))) continue;
      const question = topic.question.replace(/\s+/g, ' ').trim();
      this.queue.add({
        kind: 'question',
        source: 'topic',
        ref: topic.id,
        title: title(topic),
        context: [...(question.length > DECISION_LIMITS.title ? lines(question).slice(0, 2) : []), t('decision.topic.context', { title: clip(topic.title, 80) })],
        detail: '',
        options: optionsOf([], t('decision.yes'), t('decision.no')),
        recommended: '',
        reason: '',
        links: topic.workers.flatMap((name): DecisionLink[] => (this.host.worker(name) ? [{ kind: 'report', worker: name }] : [])).slice(-DECISION_LIMITS.links), // the latest: a topic keeps them all
        items: [],
        declaredRisk: 'low',
        topic: topic.id,
        topicTitle: topic.title,
        repo: topic.repo ?? '',
        worker: '',
        answerTo: 'master',
      });
    }
  }

  // ---------- answered from the phone, through the master (Remote Control) ----------

  /** The requests that wait for the user, the riskiest first. */
  remoteCards(): RemoteCard[] {
    return sortCards(this.queue.active()).flatMap((c) => {
      const card = this.remoteCard(c);
      return card ? [card] : [];
    });
  }

  private remoteCard(c: StoredCard): RemoteCard | null {
    const ask = c.source === 'permission' ? this.asks.get(c.ref) : undefined;
    if (c.source === 'permission' && !ask) return null;
    return {
      id: c.id,
      from: ask ? ask.session : c.worker || 'master',
      kind: c.kind,
      request: clip(ask ? `${ask.tool}: ${ask.summary}` : c.title, 300),
      context: c.context,
      choices: c.options.filter((o) => o.id !== 'always').map((o) => ({ id: o.id, label: o.label })),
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
    // The user saw the request in the confirmation, as a high-risk card asks.
    this.queue.viewed(card.id);
    const [result] = await this.queue.act([{ id: card.id, action: { kind: 'choose', option: choice } }]);
    if (!result?.ok) throw new Error(result && result.error === 'failed' ? t('remote.answer.failed', { id: String(card.id), why: result.detail ?? '' }) : t('remote.answer.gone', { id: String(card.id) }));
    const label = card.choices.find((o) => o.id === choice)?.label || choice;
    return t('remote.answer.done', { id: String(card.id), from: card.from, request: card.request, choice: label });
  }

  /** One gesture of the user, checked: what is not an action of the queue is dropped. */
  act(raw: unknown): Promise<DecisionActResult[]> {
    const targets: { id: number; action: DecisionAction }[] = [];
    for (const entry of Array.isArray(raw) ? raw.slice(0, 100) : []) {
      const { id, action } = (entry && typeof entry === 'object' ? entry : {}) as { id?: unknown; action?: Record<string, unknown> | null };
      if (typeof id !== 'number' || !Number.isInteger(id) || !action || typeof action !== 'object') continue;
      const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, DECISION_LIMITS.reply) : '');
      if (action.kind === 'choose' && typeof action.option === 'string') targets.push({ id, action: { kind: 'choose', option: action.option, ...(text(action.reply) ? { reply: text(action.reply) } : {}) } });
      else if (action.kind === 'reply') targets.push({ id, action: { kind: 'reply', text: text(action.text) } });
      else if (action.kind === 'later' || action.kind === 'reopen') targets.push({ id, action: { kind: action.kind } });
    }
    return this.queue.act(targets);
  }

  /** The long form of a card and the stat of its git links. Asking for it is having looked at it. */
  async detail(id: unknown): Promise<DecisionDetail | null> {
    const card = typeof id === 'number' ? this.queue.get(id) : undefined;
    if (!card) return null;
    const links = await Promise.all(
      card.links.flatMap((link) => {
        if (link.kind !== 'diff' && link.kind !== 'commit') return [];
        const args = link.kind === 'diff' ? ['diff', '--stat', '--stat-width=100', link.ref, '--'] : ['show', '--stat', '--stat-width=100', '--date=short', '--format=%h %s%n%an, %ad', link.ref, '--'];
        return [
          this.host.git(link.cwd, args).then(
            (out) => ({ ref: link.ref, ok: true, text: out.trim().slice(0, 4000) || t('decision.diff.empty') }),
            (e: unknown) => ({ ref: link.ref, ok: false, text: e instanceof Error ? e.message : String(e) }),
          ),
        ];
      }),
    );
    this.queue.viewed(card.id);
    return { text: card.detail, links };
  }

  private topicFields(id: string): { topic: string; topicTitle: string } {
    const topic = id ? this.host.topics().find((o) => o.id === id) : undefined;
    return { topic: topic?.id ?? '', topicTitle: topic?.title ?? '' };
  }

  /** An answer to a card of the master, or to a topic that waits: a message to the master, and to the worker it unblocks. */
  private answerMaster(card: StoredCard, action: DecisionAction) {
    if (action.kind === 'later' || action.kind === 'reopen') return plainResult(action);
    const down = this.host.masterDown();
    if (down) throw new Error(down);
    const to = card.answerTo === 'worker' && this.host.worker(card.worker)?.alive ? card.worker : '';
    const answer = answerLine(card, action);
    const head = t('decision.msg.head', { id: String(card.id), kind: kindLabel(card.kind), title: card.title });
    // The memory keeps the choice, never what the user typed.
    const choice = action.kind === 'reply' ? t('decision.memory.reply') : (card.options.find((o) => o.id === action.option)?.label ?? action.option);
    this.outbox.push({ card, block: `${head}\n${answer}`, to, memory: t('decision.memory', { id: String(card.id), kind: kindLabel(card.kind), title: card.title, choice }) });
    return { status: 'decided' as const, note: to ? t('decision.note.sent', { to }) : '' };
  }

  private async send(): Promise<void> {
    const outbox = this.outbox;
    this.outbox = [];
    const topics = new Set(this.host.topics().map((o) => o.id));
    const byTopic = new Map<string, typeof outbox>();
    for (const entry of outbox) {
      const topic = topics.has(entry.card.topic) ? entry.card.topic : '';
      byTopic.set(topic, [...(byTopic.get(topic) ?? []), entry]);
    }
    for (const [topic, entries] of byTopic) {
      const forwarded = new Map<string, boolean>();
      for (const worker of new Set(entries.map((e) => e.to).filter(Boolean))) {
        const text = entries.filter((e) => e.to === worker).map((e) => e.block).join('\n\n');
        forwarded.set(worker, await this.host.tellWorker(worker, text).then(() => true, () => false));
      }
      const blocks = entries.map((e) => (!e.to ? e.block : `${e.block}\n${t(forwarded.get(e.to) ? 'decision.msg.forwarded' : 'decision.msg.notForwarded', { worker: e.to })}`));
      try {
        this.host.tellMaster(blocks.join('\n\n'), topic);
      } catch {
        /* the master went away between the check and the send: the cards keep the answers */
      }
      for (const entry of entries) {
        if (!topic) continue;
        try {
          this.host.remember(topic, entry.memory, `decision#${entry.card.id}`);
        } catch {
          /* a memory that refuses the text (a secret, a conflict) does not undo the decision */
        }
      }
    }
  }

  private answerPermission(card: StoredCard, action: DecisionAction) {
    if (action.kind === 'later' || action.kind === 'reopen') return plainResult(action);
    const decision: PermissionDecision =
      action.kind === 'reply'
        ? { behavior: 'deny', message: action.text.trim() }
        : { behavior: action.option === 'yes' ? 'allow' : action.option === 'always' ? 'always' : 'deny', ...(action.reply?.trim() ? { message: action.reply.trim() } : {}) };
    if (!this.host.answerPermission(card.ref, decision)) throw new Error(t('decision.gone'));
    return { status: 'decided' as const };
  }
}
