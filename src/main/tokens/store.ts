// The index of the journals (usage/token-index.sqlite): figures and a few safe words per action, never content.
// Everything in it can be rebuilt from the journals, but the journals go (Claude Code removes old ones): it keeps
// what it has read.

import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { Amount, Category } from '../../shared/tokens';
import type { LogEvents, ModelTotals } from './claudeLog';
import { SLOT, type Sink } from './engine';
import { priceName, priceOf, SEARCH_FEE, type Listed } from './prices';

/** Raised when the figures' meaning changes (a new price, another split): the index is built again. */
const VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, thread INTEGER NOT NULL, size INTEGER, mtime REAL, offset INTEGER, tail BLOB, state TEXT);
CREATE TABLE IF NOT EXISTS threads(id INTEGER PRIMARY KEY, source TEXT, session TEXT, name TEXT, folder TEXT, sub INTEGER, agent TEXT, first_at INTEGER, last_at INTEGER);
CREATE INDEX IF NOT EXISTS threads_session ON threads(session);
CREATE TABLE IF NOT EXISTS seen(key TEXT PRIMARY KEY, thread INTEGER) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS requests(thread INTEGER, seq INTEGER, at INTEGER, model TEXT, input REAL, write REAL, read REAL, output REAL,
  cum_units REAL, cum_count REAL, counted INTEGER, PRIMARY KEY(thread, seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS requests_at ON requests(at);
CREATE TABLE IF NOT EXISTS buckets(thread INTEGER, slot INTEGER, model TEXT, cat TEXT, detail TEXT, hidden INTEGER, input REAL, write REAL,
  read REAL, output REAL, units REAL, reread REAL, reread_units REAL, PRIMARY KEY(thread, slot, model, cat, detail, hidden)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS buckets_slot ON buckets(slot);
CREATE TABLE IF NOT EXISTS segments(thread INTEGER, id INTEGER, action TEXT, cat TEXT, detail TEXT, label TEXT, first INTEGER, last INTEGER,
  tokens REAL, at INTEGER, dtokens REAL, dunits REAL, PRIMARY KEY(thread, id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS segments_cat ON segments(cat, thread);
CREATE TABLE IF NOT EXISTS totals(thread INTEGER, at INTEGER, start INTEGER, models TEXT, PRIMARY KEY(thread, start, at)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS causes(thread INTEGER, at INTEGER, kind TEXT, tokens REAL);
CREATE INDEX IF NOT EXISTS causes_thread ON causes(thread);
`;
const TABLES = ['files', 'threads', 'seen', 'requests', 'buckets', 'segments', 'totals', 'causes'];

export interface FileRow {
  path: string;
  thread: number;
  size: number;
  mtime: number;
  offset: number;
  tail: Uint8Array;
  state: string;
}

export interface ThreadInfo {
  source: 'claude' | 'codex' | 'app';
  session: string;
  folder: string;
  sub: boolean;
  agent: string;
}

/** What one journal's lines add up to before they are written. */
export interface Writer extends Sink, LogEvents {
  flush(): void;
}

export class Store {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  /** Moves with every change of the figures: what a question keeps of them is kept until then. */
  revision = 0;

  constructor(path: string, readonly listed: Listed = {}) {
    const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    this.db = new sqlite.DatabaseSync(path);
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA temp_store = MEMORY; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=8000; PRAGMA cache_size=-32000; PRAGMA journal_size_limit=33554432;');
      this.db.exec(SCHEMA);
      if (this.meta('version') !== String(VERSION)) {
        for (const table of TABLES) this.db.exec(`DROP TABLE ${table}`);
        this.db.exec(SCHEMA);
        this.setMeta('version', String(VERSION));
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  sql(text: string): StatementSync {
    let s = this.statements.get(text);
    if (!s) this.statements.set(text, (s = this.db.prepare(text)));
    return s;
  }

  run(text: string, ...values: SQLInputValue[]): void {
    this.sql(text).run(...values);
  }

  all<T>(text: string, ...values: SQLInputValue[]): T[] {
    return this.sql(text).all(...values) as T[];
  }

  transaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  meta(key: string): string | undefined {
    return this.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;
  }

  setMeta(key: string, value: string): void {
    this.run('INSERT OR REPLACE INTO meta VALUES(?, ?)', key, value);
  }

  file(path: string): FileRow | undefined {
    return this.all<FileRow>('SELECT * FROM files WHERE path = ?', path)[0];
  }

  saveFile(f: FileRow): void {
    this.revision++;
    this.run('INSERT OR REPLACE INTO files VALUES(?, ?, ?, ?, ?, ?, ?)', f.path, f.thread, f.size, f.mtime, f.offset, f.tail, f.state);
  }

  newThread(info: ThreadInfo): number {
    return Number(this.sql('INSERT INTO threads(source, session, name, folder, sub, agent) VALUES(?, ?, \'\', ?, ?, ?)').run(info.source, info.session, info.folder, info.sub ? 1 : 0, info.agent).lastInsertRowid);
  }

  /** A journal rewritten or cut: what it gave is dropped before it is read again. */
  forget(path: string): void {
    const f = this.file(path);
    if (!f) return;
    this.revision++;
    for (const table of ['seen', 'requests', 'buckets', 'segments', 'totals', 'causes']) this.run(`DELETE FROM ${table} WHERE thread = ?`, f.thread);
    this.run('DELETE FROM threads WHERE id = ?', f.thread);
    this.run('DELETE FROM files WHERE path = ?', path);
  }

  /** The hub's own journal was rewritten: everything from it is read again. */
  forgetApp(): void {
    this.revision++;
    this.run('DELETE FROM buckets WHERE thread IN (SELECT id FROM threads WHERE source = \'app\')');
    this.run('DELETE FROM files WHERE thread = 0');
  }

  writer(thread: number): Writer {
    type Bucket = { slot: number; model: string; cat: Category; detail: string; amount: Amount };
    const buckets = new Map<string, Bucket>();
    const bucket = (at: number, raw: string, cat: Category, detail: string, a: Amount) => {
      const model = priceName(raw);
      const slot = Math.floor(at / SLOT) * SLOT;
      const key = `${slot}|${model}|${cat}|${detail}`;
      const b = buckets.get(key);
      if (!b) buckets.set(key, { slot, model, cat, detail, amount: { ...a } });
      else for (const k of Object.keys(a) as (keyof Amount)[]) b.amount[k] += a[k];
    };
    let first = Infinity;
    let last = 0;
    let name = '';
    return {
      bucket,
      segment: (s) => {
        this.run(
          `INSERT INTO segments VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
           ON CONFLICT(thread, id) DO UPDATE SET first = excluded.first, tokens = excluded.tokens, dtokens = dtokens + excluded.dtokens, dunits = dunits + excluded.dunits`,
          thread, s.id, s.action, s.cat, s.detail, s.label, s.first, s.tokens, s.at, s.directTokens, s.directUnits,
        );
      },
      end: (id, seq) => this.run('UPDATE segments SET last = ? WHERE thread = ? AND id = ?', seq, thread, id),
      request: (r) => {
        first = Math.min(first, r.at);
        last = Math.max(last, r.at);
        this.run('INSERT OR REPLACE INTO requests VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', thread, r.seq, r.at, r.model, r.input, r.write, r.read, r.output, r.cumUnits, r.cumCount, r.counted ? 1 : 0);
      },
      claim: (key) => {
        const owner = this.all<{ thread: number }>('SELECT thread FROM seen WHERE key = ?', key)[0];
        if (owner) return owner.thread === thread ? 'mine' : 'copy';
        this.run('INSERT INTO seen VALUES(?, ?)', key, thread);
        return 'new';
      },
      totals: (at, start, models) => this.run('INSERT OR REPLACE INTO totals VALUES(?, ?, ?, ?)', thread, at, start, JSON.stringify(models)),
      cause: (at, kind, tokens) => this.run('INSERT INTO causes VALUES(?, ?, ?, ?)', thread, at, kind, tokens),
      name: (n) => void (name = n),
      folder: (f) => this.run('UPDATE threads SET folder = ? WHERE id = ?', f, thread),
      flush: () => {
        for (const b of buckets.values()) this.addBucket(thread, b.slot, b.model, b.cat, b.detail, 0, b.amount);
        buckets.clear();
        if (name) this.run('UPDATE threads SET name = ? WHERE id = ?', name, thread);
        if (last) this.run('UPDATE threads SET first_at = MIN(COALESCE(first_at, ?), ?), last_at = MAX(COALESCE(last_at, 0), ?) WHERE id = ?', first, first, last, thread);
      },
    };
  }

  addBucket(thread: number, slot: number, model: string, cat: Category, detail: string, hidden: number, a: Amount): void {
    this.run(
      `INSERT INTO buckets VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET input = input + excluded.input, write = write + excluded.write, read = read + excluded.read, output = output + excluded.output,
         units = units + excluded.units, reread = reread + excluded.reread, reread_units = reread_units + excluded.reread_units`,
      thread, slot, model, cat, detail, hidden, a.input, a.write, a.read, a.output, a.units, a.reread, a.rereadUnits,
    );
  }

  /**
   * The model calls a conversation's journals do not list (web searches, page reads, summaries): the gap between
   * Claude Code's running totals and the answers listed up to the same point, given to what the gap happened for.
   */
  reconcile(session: string): void {
    this.revision++;
    const threads = this.all<{ id: number; sub: number }>('SELECT id, sub FROM threads WHERE session = ? AND source = \'claude\'', session);
    const main = threads.find((t) => !t.sub);
    if (!main) return;
    this.run('DELETE FROM buckets WHERE thread = ? AND hidden = 1', main.id);
    const snapshots = this.all<{ at: number; start: number; models: string }>('SELECT at, start, models FROM totals WHERE thread = ? ORDER BY at, start', main.id);
    if (!snapshots.length) return;
    const marks = threads.map(() => '?').join(',');
    const ids = threads.map((t) => t.id);
    const requests = this.all<{ at: number; model: string; input: number; write: number; read: number; output: number }>(
      `SELECT at, model, input, write, read, output FROM requests WHERE thread IN (${marks}) AND counted = 1 ORDER BY at`, ...ids);
    const causes = this.all<{ at: number; kind: string; tokens: number }>(`SELECT at, kind, tokens FROM causes WHERE thread IN (${marks})`, ...ids);

    type Gap = { input: number; output: number; read: number; write: number; searches: number };
    /** The totals minus `base`, minus what the journals list between `from` and `to`; null when they do not fit. */
    const gapOf = (now: ModelTotals, base: ModelTotals, from: number, to: number): Map<string, Gap> | null => {
      const gaps = new Map<string, Gap>();
      for (const [model, v] of Object.entries(now)) {
        const b = base[model];
        gaps.set(priceName(model), { input: v.input - (b?.input ?? 0), output: v.output - (b?.output ?? 0), read: v.read - (b?.read ?? 0), write: v.write - (b?.write ?? 0), searches: v.searches - (b?.searches ?? 0) });
      }
      for (const r of requests) {
        if (r.at <= from || r.at > to) continue;
        const g = gaps.get(priceName(r.model));
        if (!g) continue;
        g.input -= r.input;
        g.output -= r.output;
        g.read -= r.read;
        g.write -= r.write;
      }
      // Streaming leaves a few output tokens of difference; more than that means the base is wrong.
      return [...gaps.values()].some((g) => Math.min(g.input, g.read, g.write) < -200 || g.output < -2000) ? null : gaps;
    };
    const weight = (gaps: Map<string, Gap> | null) => (gaps ? [...gaps.values()].reduce((s, g) => s + Math.max(0, g.input) + Math.max(0, g.output) + Math.max(0, g.read) + Math.max(0, g.write), 0) : Infinity);

    let previous: { at: number; start: number; models: ModelTotals } | null = null;
    for (const snapshot of snapshots) {
      const now = JSON.parse(snapshot.models) as ModelTotals;
      const summaries = (from: number) => causes.filter((c) => c.kind === 'compaction' && c.at > from && c.at <= snapshot.at).reduce((n, c) => n + c.tokens, 0);
      // Side calls read no cache but a summary's: a gap made of cache reads is history the journals do not hold
      // (counters kept from elsewhere), not a call.
      const plausible = (gaps: Map<string, Gap> | null, from: number) => (gaps && [...gaps.values()].reduce((n, g) => n + Math.max(0, g.read), 0) <= summaries(from) * 1.5 + 100_000 ? gaps : null);
      // The totals go on from the last ones, start over with a new process, or start over without saying so.
      const restarted: boolean = !!previous && Object.entries(previous.models).some(([model, v]) => (now[model]?.read ?? 0) < v.read || (now[model]?.output ?? 0) < v.output);
      let from: number = previous?.at ?? 0;
      let gaps = plausible(gapOf(now, previous && !restarted ? previous.models : {}, from, snapshot.at), from);
      if (!gaps || (previous && previous.start !== snapshot.start)) {
        const fresh = plausible(gapOf(now, {}, snapshot.start - 1, snapshot.at), snapshot.start - 1);
        if (weight(fresh) < weight(gaps)) [gaps, from] = [fresh, snapshot.start - 1];
      }
      previous = { at: snapshot.at, start: snapshot.start, models: now };
      if (!gaps) continue;
      this.attribute(main.id, gaps, causes.filter((c) => c.at > from && c.at <= snapshot.at), requests.filter((r) => r.at > from && r.at <= snapshot.at), snapshot.at);
    }
  }

  private attribute(
    thread: number,
    gaps: Map<string, { input: number; output: number; read: number; write: number; searches: number }>,
    causes: { at: number; kind: string; tokens: number }[],
    listed: { model: string }[],
    end: number,
  ): void {
    const of = (kind: string) => causes.filter((c) => c.kind === kind);
    const [searches, fetches, summaries] = [of('websearch'), of('webfetch'), of('compaction')];
    for (const [model, gap] of gaps) {
      const g = { input: Math.max(0, gap.input), output: Math.max(0, gap.output), read: Math.max(0, gap.read), write: Math.max(0, gap.write) };
      const all = g.input + g.output + g.read + g.write;
      if (all <= 0 && gap.searches <= 0) continue;
      const small = model.includes('haiku');
      const price = priceOf(model, g.input + g.read + g.write, end, this.listed);
      const add = (cat: Category, detail: string, part: number, times: { at: number }[], fees: number) => {
        const at = times.length ? times : [{ at: end }];
        const share = part / at.length;
        const a = { input: g.input * share, write: g.write * share, read: g.read * share, output: g.output * share };
        const units = (price ? a.input * price.input + a.write * price.write5m + a.read * price.read + a.output * price.output : 0) + fees / at.length;
        for (const t of at) this.addBucket(thread, Math.floor(t.at / SLOT) * SLOT, model, cat, detail, 1, { ...a, units, reread: 0, rereadUnits: 0 });
      };
      const fees = Math.max(0, gap.searches) * SEARCH_FEE;
      // A summary reads the whole context it replaces: that much of the gap is its own.
      const summary = summaries.length && !small ? Math.min(1, gap.searches > 0 ? summaries.reduce((s, c) => s + c.tokens, 0) / (g.input + g.read + g.write || 1) : 1) : 0;
      if (summary > 0) add('compaction', 'call', summary, summaries, 0);
      const rest = 1 - summary;
      if (rest <= 0 && !fees) continue;
      // Only output missing for a model that answers here: its lines were written before the answer ended.
      if (!gap.searches && !g.input && !g.read && !g.write && listed.some((r) => priceName(r.model) === model)) add('answer', 'output', 1, [], 0);
      else if (gap.searches > 0) add('websearch', 'calls', rest, searches, fees);
      else if (small && fetches.length) add('webfetch', 'calls', rest, fetches, 0);
      else if (searches.length) add('websearch', 'calls', rest, searches, 0);
      else if (fetches.length) add('webfetch', 'calls', rest, fetches, 0);
      else add('unknown', 'internal', rest, [], 0);
    }
  }
}

/** SQLite's answer for a file that is damaged, or is no database at all. */
export const damaged = (err: unknown): boolean => [11, 26].includes(((err as { errcode?: number }).errcode ?? 0) & 0xff);

export function dropIndex(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
}

/** The index only repeats what the journals hold: a damaged one is built again. */
export function openStore(path: string, listed: Listed): Store {
  try {
    return new Store(path, listed);
  } catch (err) {
    if (!damaged(err)) throw err;
    dropIndex(path);
    return new Store(path, listed);
  }
}
