import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { DECISION_LIMITS, dedupeKey, isActive, pastOf, replyMark, riskOf, type ClosedDecision, type DecisionAnswer, type DecisionCard, type DecisionDraft, type DecisionStatus, type PastDecision } from '../shared/decisions';

/** A card's row: without a permission's detail (a whole command, a file's content), whose card ends with the run anyway. */
const body = (card: Omit<StoredCard, 'id'>) => JSON.stringify(card.source === 'permission' ? { ...card, detail: '' } : card);

/** A card as the hub keeps it: with its long detail and the key that makes it unique while it is open. */
export interface StoredCard extends DecisionCard {
  detail: string;
  dedupe: string;
}

/** "deferred" is an older version's: a card put off still waits. */
const statusOf = (raw: string): DecisionStatus => (raw === 'deferred' ? 'open' : (raw as DecisionStatus));

/**
 * Closed cards kept at hand (the rest stays in the table until it is pruned): well over what the user sends at once, or
 * the window would take a question they just answered for one that was withdrawn.
 */
const RECENT = 500;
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
          const card = { ...(JSON.parse(String(row.body)) as StoredCard), id: Number(row.id), status: statusOf(String(row.status)) };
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

  /** Saves the cards that changed, in one write to the disk, and lets go of the oldest closed ones. */
  update(cards: StoredCard[]): void {
    for (const card of cards) this.cards.set(card.id, card);
    this.write(cards);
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

  private write(cards: StoredCard[]): void {
    if (!this.db) return;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const save = this.db.prepare('UPDATE decisions SET status=?, risk=?, body=?, decided_at=? WHERE id=?');
      for (const card of cards) save.run(card.status, card.riskScore, body(card), card.decidedAt, card.id);
      this.db.exec('COMMIT');
    } catch {
      this.forget();
    }
  }

  /** The file cannot be trusted with the queue any more: the run goes on in memory, the file is left as it is. */
  private forget(): void {
    this.close();
  }
}

export class DecisionQueue {
  /** What the window is shown, the very same arrays until a card changes: only then do they travel again (snapshotWire). */
  private shown: { open: DecisionCard[]; closed: ClosedDecision[] } | null = null;

  constructor(
    private readonly store: DecisionStore,
    private readonly onChange: () => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  private changed(): void {
    this.shown = null;
    this.onChange();
  }

  private view(): { open: DecisionCard[]; closed: ClosedDecision[] } {
    return (this.shown ??= {
      open: this.active()
        .sort((a, b) => a.id - b.id)
        .map(({ detail: _detail, dedupe: _dedupe, ...card }) => card),
      closed: this.store.all().flatMap((c) => (isActive(c) ? [] : [{ id: c.id, status: c.status, note: c.note, choice: c.choice, reply: replyMark(c.reply) }])),
    });
  }

  /** What was decided, to read again (asked on demand: the words are long). */
  past(): PastDecision[] {
    return pastOf(this.store.all());
  }

  /** Files a card, or gives back the open one that already asks the same thing. */
  add(draft: DecisionDraft): { card: StoredCard; duplicate: boolean } {
    const dedupe = dedupeKey(draft);
    const same = this.store.all().find((c) => isActive(c) && c.dedupe === dedupe);
    if (same) return { card: same, duplicate: true };
    const risk = riskOf(draft);
    const { final: _final, ...rest } = draft;
    const card = this.store.insert({
      ...rest,
      detail: draft.detail.slice(0, DECISION_LIMITS.stored),
      dedupe,
      status: 'open',
      risk: risk.level,
      riskScore: risk.score,
      riskWhy: risk.why,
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

  /** The cards that wait, as the window shows them: without their long detail. */
  list(): DecisionCard[] {
    return this.view().open;
  }

  /** The last cards that closed. */
  closed(): ClosedDecision[] {
    return this.view().closed;
  }

  /**
   * The user's answers to several cards: `send` takes them away, all at once, then the cards are settled. When it
   * throws, no card has changed and no answer has left. One synchronous step: nothing closes a card in between.
   */
  decide(answers: { card: StoredCard; answer: DecisionAnswer }[], send: () => void, note = ''): void {
    send();
    this.store.update(
      answers.map(({ card, answer }) => {
        const given = answer.kind === 'choose' ? { choice: answer.option, reply: (answer.reply ?? '').trim() } : { choice: '', reply: answer.text.trim() };
        return { ...card, ...given, status: 'decided', decidedAt: this.now(), note };
      }),
    );
    this.changed();
  }

  /** Closes active cards nobody answered: the request went away, the topic moved on, the master withdrew it. */
  expire(which: (card: StoredCard) => boolean, note = ''): number {
    const gone = this.store.all().filter((c) => isActive(c) && which(c));
    if (gone.length > 0) {
      this.store.update(gone.map((card) => ({ ...card, status: 'expired', decidedAt: this.now(), note })));
      this.changed();
    }
    return gone.length;
  }

  /** A card its source settled by itself (a permission answered in the worker's own conversation). */
  settle(which: (card: StoredCard) => boolean, choice: string, note = ''): void {
    const done = this.store.all().filter((c) => isActive(c) && which(c));
    if (done.length === 0) return;
    this.store.update(done.map((card) => ({ ...card, status: 'decided', decidedAt: this.now(), choice: card.options.some((o) => o.id === choice) ? choice : '', note })));
    this.changed();
  }
}
