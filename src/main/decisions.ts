import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import {
  DECISION_LIMITS,
  dedupeKey,
  isActive,
  needsLook,
  riskOf,
  sortCards,
  type DecisionAction,
  type DecisionCard,
  type DecisionDraft,
} from '../shared/decisions';
import type { DecisionActResult } from '../shared/types';

/** A card's row: without a permission's detail (a whole command, a file's content), whose card ends with the run anyway. */
const body = (card: Omit<StoredCard, 'id'>) => JSON.stringify(card.source === 'permission' ? { ...card, detail: '' } : card);

/** A card as the hub keeps it: with its long detail and the key that makes it unique while it is open. */
export interface StoredCard extends DecisionCard {
  detail: string;
  dedupe: string;
}

/** Closed cards kept at hand (the rest stays in the table until it is pruned). */
const RECENT = 30;
const KEEP_MS = 90 * 24 * 3600_000;

/**
 * The `decisions` table, in the topic memory's own file (docs/speedrun.md). Additive on purpose: the table is created
 * if it is missing and `user_version` is left alone, so an older app that reopens the file still reads its memory.
 * Without SQLite, or on a file from a newer schema, the queue lives in memory for the run and nothing is written.
 */
export class DecisionStore {
  private db: DatabaseSync | null = null;
  private readonly cards = new Map<number, StoredCard>();
  private next = 1;

  constructor(path: string | null, now: number = Date.now(), load: () => typeof import('node:sqlite') = () => createRequire(import.meta.url)('node:sqlite')) {
    if (!path) return;
    try {
      const db = new (load().DatabaseSync)(path);
      this.db = db;
      db.exec('PRAGMA busy_timeout=2000;');
      if (Number(db.prepare('PRAGMA user_version').get()?.user_version) > 2) throw new Error('newer schema');
      db.exec(`CREATE TABLE IF NOT EXISTS decisions(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL, source TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL,
          topic TEXT NOT NULL DEFAULT '', worker TEXT NOT NULL DEFAULT '',
          dedupe TEXT NOT NULL, risk INTEGER NOT NULL DEFAULT 0,
          body TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS decisions_status ON decisions(status, id);
        CREATE UNIQUE INDEX IF NOT EXISTS decisions_active ON decisions(dedupe) WHERE status IN ('open','deferred');`);
      db.prepare("DELETE FROM decisions WHERE status IN ('decided','expired') AND decided_at < ?").run(now - KEEP_MS);
      const rows = [
        ...db.prepare("SELECT id, status, body FROM decisions WHERE status IN ('open','deferred') ORDER BY id").all(),
        ...db.prepare("SELECT id, status, body FROM decisions WHERE status IN ('decided','expired') ORDER BY decided_at DESC, id DESC LIMIT ?").all(RECENT),
      ];
      for (const row of rows) {
        try {
          const card = { ...(JSON.parse(String(row.body)) as StoredCard), id: Number(row.id), status: String(row.status) as StoredCard['status'] };
          // A row cut short (a write that failed half way) is no card to show.
          if (typeof card.title !== 'string' || !Array.isArray(card.context) || !Array.isArray(card.options)) continue;
          this.cards.set(card.id, card);
        } catch {
          /* an unreadable row is left where it is */
        }
      }
    } catch {
      this.forget();
    }
  }

  /** Whether the cards outlive the run. */
  get persistent(): boolean {
    return this.db !== null;
  }

  all(): StoredCard[] {
    return [...this.cards.values()];
  }

  get(id: number): StoredCard | undefined {
    return this.cards.get(id);
  }

  insert(card: Omit<StoredCard, 'id'>): StoredCard {
    let id = 0;
    if (this.db) {
      try {
        const r = this.db
          .prepare('INSERT INTO decisions(kind, source, ref, status, topic, worker, dedupe, risk, body, created_at, decided_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(card.kind, card.source, card.ref, card.status, card.topic, card.worker, card.dedupe, card.riskScore, body(card), card.createdAt, card.decidedAt);
        id = Number(r.lastInsertRowid);
      } catch {
        this.forget();
      }
    }
    if (!id) id = Math.max(this.next, ...[...this.cards.keys()].map((k) => k + 1));
    this.next = id + 1;
    const stored: StoredCard = { ...card, id };
    this.cards.set(id, stored);
    return stored;
  }

  /** Saves a card that changed, and lets go of the oldest closed ones. */
  update(card: StoredCard): void {
    this.cards.set(card.id, card);
    this.write(card);
    const closed = this.all().filter((c) => !isActive(c));
    if (closed.length > RECENT) {
      closed.sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0) || b.id - a.id);
      for (const old of closed.slice(RECENT)) this.cards.delete(old.id);
    }
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      /* already closed */
    }
    this.db = null;
  }

  private write(card: StoredCard): void {
    if (!this.db) return;
    try {
      this.db.prepare('UPDATE decisions SET status=?, risk=?, body=?, decided_at=? WHERE id=?').run(card.status, card.riskScore, body(card), card.decidedAt, card.id);
    } catch {
      this.forget();
    }
  }

  /** The file cannot be trusted with the queue any more: the run goes on in memory, the file is left as it is. */
  private forget(): void {
    this.close();
  }
}

/** What an action became, in the terms of the card's source. */
export interface HandlerResult {
  status: 'decided' | 'deferred' | 'open';
  /** A word on how it went, kept on the card ("sent to hub-search"). */
  note?: string;
}

/**
 * A source of cards: it translates the queue's generic actions (choose, reply, later, reopen) into its own state.
 * `apply` may throw: the card then stays as it was and the user is told why.
 */
export interface DecisionHandler {
  apply(card: StoredCard, action: DecisionAction): HandlerResult | Promise<HandlerResult>;
  /** Called once after the cards of one gesture went through `apply`: what it held back goes out as one. */
  flush?(): void | Promise<void>;
}

/** What an action is when its source has nothing of its own to do for it. */
export const plainResult = (action: DecisionAction): HandlerResult => ({ status: action.kind === 'later' ? 'deferred' : action.kind === 'reopen' ? 'open' : 'decided' });

/** Why an action was not taken. `failed`: the handler threw, `detail` says what. */
export type ActResult = DecisionActResult;
export type ActError = Extract<ActResult, { ok: false }>['error'];

export class DecisionQueue {
  private readonly handlers = new Map<string, DecisionHandler>();
  private readonly busy = new Set<number>();

  constructor(
    private readonly store: DecisionStore,
    private readonly changed: () => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  register(source: string, handler: DecisionHandler): void {
    this.handlers.set(source, handler);
  }

  /** Files a card, or gives back the open one that already asks the same thing. */
  add(draft: DecisionDraft): { card: StoredCard; duplicate: boolean } {
    const dedupe = dedupeKey(draft);
    const same = this.store.all().find((c) => isActive(c) && c.dedupe === dedupe);
    if (same) return { card: same, duplicate: true };
    const risk = riskOf(draft);
    const { declaredRisk: _declared, ...rest } = draft;
    const card = this.store.insert({
      ...rest,
      detail: draft.detail.slice(0, DECISION_LIMITS.detail),
      dedupe,
      status: 'open',
      risk: risk.level,
      riskScore: risk.score,
      riskWhy: risk.why,
      viewed: false,
      createdAt: this.now(),
      decidedAt: null,
      choice: '',
      reply: '',
      note: '',
    });
    this.changed();
    return { card, duplicate: false };
  }

  get(id: number): StoredCard | undefined {
    return this.store.get(id);
  }

  /** The active cards, optionally of one source. */
  active(source?: string): StoredCard[] {
    return this.store.all().filter((c) => isActive(c) && (!source || c.source === source));
  }

  /** The queue as the window shows it: every active card and the last closed ones, without their long detail. */
  list(closed = 15): DecisionCard[] {
    const sorted = sortCards(this.store.all());
    const live = sorted.filter(isActive);
    return [...live, ...sorted.filter((c) => !isActive(c)).slice(0, closed)].map(({ detail: _detail, dedupe: _dedupe, ...card }) => card);
  }

  /** The user opened the card's detail: a high-risk card can now be approved. */
  viewed(id: number): void {
    const card = this.store.get(id);
    if (!card || card.viewed) return;
    this.store.update({ ...card, viewed: true });
    this.changed();
  }

  /** One gesture of the user on one or several cards; each source sends what it has to once they all went through. */
  async act(targets: { id: number; action: DecisionAction }[]): Promise<ActResult[]> {
    const results: ActResult[] = [];
    const used = new Set<DecisionHandler>();
    for (const { id, action } of targets) {
      const refused = (error: ActError, detail?: string): ActResult => ({ id, ok: false, error, ...(detail ? { detail } : {}) });
      const card = this.store.get(id);
      const why = !card ? 'gone' : this.busy.has(id) ? 'busy' : this.refusal(card, action);
      if (!card || why) {
        results.push(refused(why ?? 'gone'));
        continue;
      }
      const handler = this.handlers.get(card.source);
      if (!handler) {
        results.push(refused('source'));
        continue;
      }
      this.busy.add(id);
      try {
        const done = await handler.apply(card, action);
        used.add(handler);
        // The card as it is now: its source may have closed it while it was answering.
        const current = this.store.get(id) ?? card;
        this.store.update({
          ...current,
          status: done.status,
          note: done.note ?? '',
          ...(done.status === 'decided'
            ? { decidedAt: this.now(), choice: action.kind === 'choose' ? action.option : '', reply: action.kind === 'reply' ? action.text.trim() : action.kind === 'choose' ? (action.reply ?? '').trim() : '' }
            : {}),
        });
        results.push({ id, ok: true });
      } catch (e) {
        results.push(refused('failed', e instanceof Error ? e.message : String(e)));
      } finally {
        this.busy.delete(id);
      }
    }
    for (const handler of used) {
      try {
        await handler.flush?.();
      } catch {
        /* the cards are settled; what could not be sent is the handler's to report */
      }
    }
    this.changed();
    return results;
  }

  /** Closes active cards nobody answered: the request went away, the topic moved on, the master withdrew it. */
  expire(which: (card: StoredCard) => boolean, note = ''): number {
    const gone = this.store.all().filter((c) => isActive(c) && which(c) && !this.busy.has(c.id));
    for (const card of gone) this.store.update({ ...card, status: 'expired', decidedAt: this.now(), note });
    if (gone.length > 0) this.changed();
    return gone.length;
  }

  /** A card its source settled by itself (a permission answered in the worker's own conversation). */
  settle(which: (card: StoredCard) => boolean, choice: string, note = ''): void {
    const done = this.store.all().filter((c) => isActive(c) && which(c) && !this.busy.has(c.id));
    for (const card of done) this.store.update({ ...card, status: 'decided', decidedAt: this.now(), choice: card.options.some((o) => o.id === choice) ? choice : '', note });
    if (done.length > 0) this.changed();
  }

  private refusal(card: StoredCard, action: DecisionAction): ActError | null {
    if (!isActive(card)) return 'closed';
    if (action.kind === 'choose') {
      if (!card.options.some((o) => o.id === action.option)) return 'option';
      if (needsLook(card, action.option)) return 'look';
    }
    if (action.kind === 'reply' && !action.text.trim()) return 'empty';
    if (action.kind === 'later' && card.status !== 'open') return 'closed';
    if (action.kind === 'reopen' && card.status !== 'deferred') return 'closed';
    return null;
  }
}
