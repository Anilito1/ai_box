import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface Provenance { actor: string; source: string; anonymized: true }
export interface Decision { id: string; text: string; provenance: Provenance; at: number; supersedes?: string }
export interface TopicState {
  topic: string; objective: string; summary: string; decisions: Decision[]; constraints: string[];
  tasks: string[]; blockers: string[]; artifacts: string[]; nextStep: string;
  version: number; summaryVersion: number; lastEvent: number; summaryEvent: number; createdAt: number; updatedAt: number; provenance: Provenance;
}
export interface MemoryLimits { warning: number; compact: number; hard: number; summaryTokens: number; packetTokens: number; recentMessages: number }
const DEFAULTS: MemoryLimits = { warning: 8000, compact: 12000, hard: 16000, summaryTokens: 1600, packetTokens: 4000, recentMessages: 4 };
// Conservative UTF-8 estimate, including non-Latin text. This is a budget, not provider token accounting.
export const estimateTokens = (value: unknown): number => Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8') / 3);
export const cleanId = (s: string) => { if (!/^[a-zA-Z0-9:_./-]{1,160}$/.test(s)) throw new Error('Invalid memory identifier'); return s; };
export function check(value: unknown, provenance: Provenance): void {
  if (provenance.anonymized !== true || !provenance.actor || !provenance.source) throw new Error('Anonymized content and provenance required');
  const raw = JSON.stringify({ value, provenance });
  if (Buffer.byteLength(raw) > 48_000) throw new Error('Memory entry too large');
  if (/-----BEGIN .*PRIVATE KEY|\bBearer\s+[\w.-]+|\bsk-[\w-]{12,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(raw)) throw new Error('Sensitive content rejected; anonymize before storing');
}

/** Local, topic-scoped short memory. No transcript ingestion, no network, no renderer dependency. */
export class TopicMemory {
  private db: DatabaseSync | null = null;
  private wal = false;
  readonly limits: MemoryLimits;
  readonly status: { mode: 'sqlite' | 'unavailable'; reason?: string };
  constructor(path: string, limits: Partial<MemoryLimits> = {}, load: () => typeof import('node:sqlite') = () => createRequire(import.meta.url)('node:sqlite')) {
    this.limits = { ...DEFAULTS, ...limits };
    if (Object.values(this.limits).some(n => !Number.isSafeInteger(n) || n < 1) || !(this.limits.warning < this.limits.compact && this.limits.compact < this.limits.hard) || this.limits.summaryTokens > 2000 || this.limits.packetTokens < 512) throw new Error('Invalid context memory limits');
    try {
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      this.db = new (load().DatabaseSync)(path);
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;');
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
      if (version > 2) throw new Error('Unsupported memory schema');
      // Every reply of every session counts an event here, on the main thread: with SQLite's default journal each count
      // waited for the disk several times, a quarter of the hub's time with a dozen sessions at work. In WAL a commit is an
      // append; only what is worth the wait asks for the disk (transaction). A disk that cannot do it keeps its journal.
      try { this.wal = this.db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode === 'wal'; } catch { /* locked for now */ }
      if (this.wal) this.db.exec('PRAGMA synchronous=NORMAL');
      this.db.exec(`BEGIN;
        CREATE TABLE IF NOT EXISTS states(topic TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(topic,version));
        CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY, topic TEXT NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS messages_topic ON messages(topic,seq);
        CREATE TABLE IF NOT EXISTS handoffs(topic TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(topic,version));
        CREATE TABLE IF NOT EXISTS events(topic TEXT PRIMARY KEY, seq INTEGER NOT NULL);
        PRAGMA user_version=2; COMMIT;`);
      this.status = { mode: 'sqlite' };
    } catch {
      try { this.db?.close(); } catch { /* preserve original database */ }
      this.db = null;
      this.status = { mode: 'unavailable', reason: 'Local memory unavailable (SQLite missing, database unreadable or unsupported). Existing data preserved.' };
    }
  }
  close(): void { this.db?.close(); this.db = null; }
  protected database(): DatabaseSync { if (!this.db) throw new Error(this.status.reason ?? 'Memory closed'); return this.db; }
  /** States, decisions and notes are on the disk when it returns, even through a power cut. */
  private transaction<T>(fn: () => T): T {
    const db = this.database();
    if (this.wal) db.exec('PRAGMA synchronous=FULL');
    try {
      db.exec('BEGIN IMMEDIATE');
      try { const out = fn(); db.exec('COMMIT'); return out; } catch (err) { db.exec('ROLLBACK'); throw err; }
    } finally { if (this.wal) db.exec('PRAGMA synchronous=NORMAL'); }
  }
  get(topic: string): TopicState | null {
    const row = this.database().prepare('SELECT body FROM states WHERE topic=? ORDER BY version DESC LIMIT 1').get(cleanId(topic));
    return row ? JSON.parse(String(row.body)) : null;
  }
  /** A monotonic watermark, without storing the event's contents. A power cut may lose the last counts, a crash none. */
  lastEvent(topic: string): number {
    return Number(this.database().prepare('SELECT seq FROM events WHERE topic=?').get(cleanId(topic))?.seq ?? 0);
  }
  trackEvent(topic: string): number {
    this.database().prepare('INSERT INTO events(topic,seq) VALUES(?,1) ON CONFLICT(topic) DO UPDATE SET seq=seq+1').run(cleanId(topic));
    return this.lastEvent(topic);
  }
  hasFreshSummary(topic: string): boolean {
    const state = this.get(topic);
    return !!state?.summary.trim() && state.summaryEvent !== undefined && state.summaryEvent === this.lastEvent(topic);
  }
  history(topic: string, limit = 10): TopicState[] {
    return this.database().prepare('SELECT body FROM states WHERE topic=? ORDER BY version DESC LIMIT ?').all(cleanId(topic), Math.min(50, Math.max(1, limit))).map(r => JSON.parse(String(r.body)));
  }
  update(topic: string, patch: Partial<Pick<TopicState, 'objective' | 'summary' | 'constraints' | 'tasks' | 'blockers' | 'artifacts' | 'nextStep'>>, provenance: Provenance, expectedVersion: number): TopicState {
    check(patch, provenance);
    const allowed = ['objective', 'summary', 'constraints', 'tasks', 'blockers', 'artifacts', 'nextStep'];
    if (Object.keys(patch).some(key => !allowed.includes(key))) throw new Error('Unsupported state field; decisions require append-only API');
    for (const [key, value] of Object.entries(patch)) {
      const list = ['constraints', 'tasks', 'blockers', 'artifacts'].includes(key);
      if (list ? !Array.isArray(value) || value.length > 30 || value.some(v => typeof v !== 'string') : typeof value !== 'string') throw new Error('Invalid state field');
    }
    return this.transaction(() => this.writeState(topic, patch, provenance, expectedVersion));
  }
  private writeState(topic: string, patch: Partial<TopicState>, provenance: Provenance, expectedVersion: number): TopicState {
    const old = this.get(topic), now = Date.now();
    if ((old?.version ?? 0) !== expectedVersion) throw new Error('Memory version conflict; retrieve latest state');
    // Writing a handoff covers the existing events; it is not itself new work to summarize.
    const substantive = Object.keys(patch).some(key => key !== 'summary' && key !== 'summaryVersion');
    const lastEvent = !old || substantive ? this.trackEvent(topic) : this.lastEvent(topic);
    const state: TopicState = { summaryEvent: -1, objective: '', summary: '', decisions: [], constraints: [], tasks: [], blockers: [], artifacts: [], nextStep: '', summaryVersion: 0, createdAt: now, ...old, ...patch, topic, lastEvent, ...(patch.summary !== undefined ? { summaryEvent: lastEvent } : {}), version: expectedVersion + 1, updatedAt: now, provenance };
    if (estimateTokens(state.summary) > this.limits.summaryTokens) throw new Error('Summary exceeds budget; shorten explicitly');
    if (estimateTokens(state) > Math.min(this.limits.packetTokens, this.limits.compact) - 256) throw new Error('Structured state exceeds packet budget; resolve tasks or compact constraints (decisions retained)');
    this.database().prepare('INSERT INTO states VALUES(?,?,?)').run(topic, state.version, JSON.stringify(state));
    return state;
  }
  decision(topic: string, text: string, provenance: Provenance, expectedVersion: number, supersedes?: string): TopicState {
    check(text, provenance);
    return this.transaction(() => {
      const state = this.get(topic);
      if (!state) throw new Error('Unknown topic');
      if (supersedes && !state.decisions.some(d => d.id === supersedes)) throw new Error('Unknown superseded decision');
      const decision: Decision = { id: randomUUID(), text, provenance, at: Date.now(), ...(supersedes ? { supersedes } : {}) };
      const next = this.writeState(topic, { decisions: [...state.decisions, decision] }, provenance, expectedVersion);
      return next;
    });
  }
  pressure(topic: string): { tokens: number; level: 'normal' | 'warning' | 'compact' | 'hard' } {
    let tokens = estimateTokens(this.get(topic) ?? {});
    for (const row of this.database().prepare('SELECT body FROM messages WHERE topic=?').all(topic)) tokens += estimateTokens(String(row.body));
    return { tokens, level: tokens >= this.limits.hard ? 'hard' : tokens >= this.limits.compact ? 'compact' : tokens >= this.limits.warning ? 'warning' : 'normal' };
  }
  remember(topic: string, text: string, provenance: Provenance): ReturnType<TopicMemory['pressure']> {
    check(text, provenance);
    return this.transaction(() => {
      if (!this.get(topic)) throw new Error('Unknown topic');
      // The note keeps its event: a handoff that covers an older one would miss it (noteAfter).
      const body = JSON.stringify({ text, provenance, at: Date.now(), event: this.lastEvent(topic) + 1 });
      if (this.pressure(topic).tokens + estimateTokens(body) >= this.limits.hard) throw new Error('Context hard limit: compact before adding more memory');
      this.database().prepare('INSERT INTO messages(topic,body) VALUES(?,?)').run(topic, body);
      this.trackEvent(topic);
      return this.pressure(topic);
    });
  }
  compact(topic: string, summary: string, provenance: Provenance, expectedVersion: number, coveredEvent = this.lastEvent(topic)): { state: TopicState; beforeTokens: number; afterTokens: number } {
    check(summary, provenance); if (!summary.trim()) throw new Error('A useful handoff summary is required');
    return this.transaction(() => {
      const beforeTokens = this.pressure(topic).tokens, old = this.get(topic);
      if (!old) throw new Error('Unknown topic');
      if (this.noteAfter(topic, coveredEvent)) throw new Error('Memory event conflict; retrieve latest packet before summarizing');
      const state = this.writeState(topic, { summary, summaryVersion: old.summaryVersion + 1 }, provenance, expectedVersion);
      const db = this.database();
      db.prepare('INSERT INTO handoffs VALUES(?,?,?)').run(topic, state.summaryVersion, JSON.stringify({ state, beforeTokens, at: Date.now() }));
      db.prepare('DELETE FROM messages WHERE topic=? AND seq NOT IN (SELECT seq FROM messages WHERE topic=? ORDER BY seq DESC LIMIT ?)').run(topic, topic, this.limits.recentMessages);
      // Large recent messages may still exceed the target. Their state is now in the explicit handoff.
      while (this.pressure(topic).tokens >= this.limits.compact) db.prepare('DELETE FROM messages WHERE seq=(SELECT seq FROM messages WHERE topic=? ORDER BY seq LIMIT 1)').run(topic);
      return { state, beforeTokens, afterTokens: this.pressure(topic).tokens };
    });
  }
  /**
   * Whether a note was stored after event `covered`: the only part of the packet a summary written from an older read
   * could miss (state changes go through the version). Other events count messages to the topic's sessions, which no
   * packet holds: re-reading would not show them, so they never make a handoff conflict. Notes from before events
   * were kept with them count as covered.
   */
  noteAfter(topic: string, covered: number): boolean {
    const row = this.database().prepare('SELECT body FROM messages WHERE topic=? ORDER BY seq DESC LIMIT 1').get(cleanId(topic));
    return !!row && Number(JSON.parse(String(row.body)).event ?? 0) > covered;
  }
  packet(topic: string): { state: TopicState; lastEvent: number; summary_stale: boolean; compaction_required: boolean; recent: unknown[]; estimatedTokens: number; truncated: boolean } {
    const stored = this.get(topic); if (!stored) throw new Error('Unknown topic');
    const lastEvent = this.lastEvent(topic);
    const summaryStale = stored.summaryEvent === undefined || stored.summaryEvent !== lastEvent;
    // Keep historical summaries on disk, but never present an outdated one as retrieved context.
    const state = summaryStale ? { ...stored, summary: '' } : stored;
    const recent = this.database().prepare('SELECT body FROM messages WHERE topic=? ORDER BY seq DESC LIMIT ?').all(topic, this.limits.recentMessages).reverse().map(r => JSON.parse(String(r.body)));
    const result = { state, lastEvent, summary_stale: summaryStale, compaction_required: summaryStale, recent, estimatedTokens: 0, truncated: false };
    while (estimateTokens(result) > this.limits.packetTokens) {
      result.truncated = true;
      if (recent.length) recent.shift();
      else throw new Error('State exceeds context packet budget');
    }
    result.estimatedTokens = estimateTokens(result) + 4; return result;
  }

  /** The seq of the newest stored note of a topic, 0 when none: what a delta packet counts from. */
  lastNoteSeq(topic: string): number {
    return Number(this.database().prepare('SELECT MAX(seq) AS seq FROM messages WHERE topic=?').get(cleanId(topic))?.seq ?? 0);
  }

  /** The last `limit` notes stored after `seq`, oldest first, but the reader's own: what a conversation that has the rest gets. */
  notesSince(topic: string, seq: number, reader = '', limit = this.limits.recentMessages): MemoryNote[] {
    return this.database().prepare('SELECT body FROM messages WHERE topic=? AND seq>? ORDER BY seq ASC').all(cleanId(topic), seq)
      .map(r => JSON.parse(String(r.body)) as MemoryNote).filter(n => n.provenance?.actor !== reader).slice(-limit);
  }
}

export interface MemoryNote { text: string; provenance: Provenance; at: number; event: number }

/**
 * The fields of a topic's state that changed since the one a conversation already has; empty when it has it all. A list
 * gives what came and what went when that is shorter than the list. A decision comes as its id and text.
 */
export function stateDelta(before: TopicState, after: TopicState): Record<string, unknown> {
  const delta: Record<string, unknown> = {};
  for (const field of ['objective', 'nextStep'] as const) if (after[field] !== before[field]) delta[field] = after[field];
  for (const field of ['constraints', 'tasks', 'blockers', 'artifacts'] as const) {
    if (JSON.stringify(after[field]) === JSON.stringify(before[field])) continue;
    const added = after[field].filter(x => !before[field].includes(x)), removed = before[field].filter(x => !after[field].includes(x));
    if (!added.length && !removed.length) continue;
    const changes = { ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}) };
    delta[field] = JSON.stringify(changes).length < JSON.stringify(after[field]).length ? changes : after[field];
  }
  const known = new Set(before.decisions.map(d => d.id));
  const added = after.decisions.filter(d => !known.has(d.id)).map(({ id, text, supersedes }) => ({ id, text, ...(supersedes ? { supersedes } : {}) }));
  if (added.length) delta.decisions = { added };
  return delta;
}

/** Workers default to their mission and may explicitly select another topic listing them. */
export function memoryTopicOf(role: string, linked: string | undefined, asked: string | undefined, listed?: (id: string) => boolean): string {
  if (role === 'worker') {
    if (asked && listed?.(asked)) return asked;
    if (!linked) throw new Error('No topic is linked to this worker');
    if (asked && asked !== linked) throw new Error(`Your topic is ${linked}: leave topic out or name a topic that lists you`);
    return linked;
  }
  if (!asked) throw new Error('Name the topic: its id, as the topic tool gives it');
  return asked;
}
