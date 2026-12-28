import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { accountSpend, addUsage, dayOf, decodeMission, decodeRecord, decodeReport, encodeMission, encodeRecord, encodeReport, quotaWeight, recordProvider, sumUsage, tokenCount, withQuotaAnchor, type AccountSpend, type DayCost, type MissionEvent, type MissionReport, type TurnRecord } from '../shared/costs';
import { calibratedRate } from '../shared/quotaFile';
import type { QuotaAnchor } from '../shared/types';
import type { RateLimits } from '../shared/types';

const FILE = /^turns-(\d{4})-(\d{2})\.jsonl$/;
const MISSIONS = /^missions-(\d{4})-(\d{2})\.jsonl$/;
const monthFile = (at: number, kind = 'turns') => {
  const d = new Date(at);
  return `${kind}-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`;
};
/** A reset time (epoch seconds) to the nearest minute. */
const minute = (s: number | null) => (s === null ? null : Math.round(s / 60) * 60);
/** A turn as the anchor count knows it: the same turn appended twice (a replayed log line) counts once. */
const recordKey = (r: TurnRecord) => `${r.at}:${r.id}:${r.name}:${tokenCount(sumUsage(r.models))}`;

/**
 * What every turn of every session spent, one JSON line per turn appended to a file per month (UTC) in
 * `<userData>/usage`. Written as turns end, read only when the cost panel or /cost asks: nothing runs at rest.
 */
export class CostLog {
  private readonly dir: string;
  /** Appends in order, one at a time. */
  private tail: Promise<unknown> = Promise.resolve();
  /** When the log started: costs before it are not known by turn. */
  readonly since: number;
  /** The cost of the turns of today (local day), kept as they are appended: the status bar shows it. */
  private day: DayCost;
  /** Last plan-limit figures written, per account: a reading that changes nothing is not written again. */
  private readonly lastLimits = new Map<string, string>();
  /** One account's month spend: read from the log on the first ask of a month, then counted as turns are appended. */
  private readonly spend = new Map<string, { month: number; rec: AccountSpend; known?: (model: string) => string | undefined }>();
  /**
   * One account's turns since the moment its user read the plan's console (the quota anchor): read from the log when
   * the anchor changes, then counted as turns are appended. Older than a month read, it is read again.
   */
  private readonly anchorSpend = new Map<string, { at: number; readAt: number; tokens: number; weight: number; provider: string; known?: (model: string) => string | undefined; seen?: Set<string> }>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'usage');
    this.since = this.readSince();
    this.day = this.readDay(Date.now());
  }

  /** The month `at` falls in, as a Date at its local first day. */
  private static monthOf(at: number): Date {
    const d = new Date(at);
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }

  /**
   * What an account spent this calendar month (its turns under `provider`), for the status bar. The first ask of a
   * month reads the log; the turns that follow are counted as they are appended, so a busy hub does no repeated IO.
   * The subscription's own cycle (Alibaba resets on the subscription day) is not known to the hub: the month here
   * is the calendar one, said as such wherever it is shown.
   */
  async monthSpend(account: { id: string; name: string; provider: string }, now = Date.now(), known?: (model: string) => string | undefined): Promise<AccountSpend> {
    const start = CostLog.monthOf(now);
    const kept = this.spend.get(account.id);
    if (kept && kept.month === start.getTime() && kept.rec.name === account.name && kept.rec.provider === account.provider) {
      return { ...kept.rec, to: Math.max(kept.rec.to, now) };
    }
    // The month's own turns all count, even ones written before this run of the log started (`since` bounds the
    // cost panel's history, not a calendar month that has a start of its own).
    const from = start.getTime();
    const rec = { ...accountSpend(account, await this.read(from, now + 1), from, now + 1, known), to: now };
    this.spend.set(account.id, { month: start.getTime(), rec, known });
    return rec;
  }

  /**
   * The month spend with the plan reading the user pasted from the provider's console: the real tokens counted since
   * that reading, and the reset day it announces. The percent stays the console's, never derived from the tokens.
   */
  async spendWithAnchor(
    account: { id: string; name: string; provider: string },
    anchor: QuotaAnchor | null | undefined,
    consoleUrl: string | undefined,
    now = Date.now(),
    known?: (model: string) => string | undefined,
  ): Promise<AccountSpend> {
    const rec = await this.monthSpend(account, now, known);
    if (!anchor) return withQuotaAnchor(rec, null, consoleUrl, { tokens: 0, weight: 0 }, now);
    let kept = this.anchorSpend.get(account.id);
    if (!kept || kept.at !== anchor.at || kept.provider !== account.provider || now - kept.readAt > 30 * 86_400_000) {
      const records = await this.read(anchor.at + 1, now + 1);
      const mine = records.filter((r) => recordProvider(r, known) === account.provider);
      const tokens = mine.reduce((n, r) => n + tokenCount(sumUsage(r.models)), 0);
      kept = { at: anchor.at, readAt: now, tokens, weight: quotaWeight(mine), provider: account.provider, known, seen: new Set(records.map(recordKey)) };
      this.anchorSpend.set(account.id, kept);
    }
    return withQuotaAnchor(rec, anchor, consoleUrl, kept, now);
  }

  /** One provider's turns in [from, to) weighed as its plan bills them (quotaWeight): what its percent moves with. */
  async quotaWeightOf(provider: string, from: number, to: number, known?: (model: string) => string | undefined): Promise<number> {
    const records = await this.read(from, to);
    return quotaWeight(records.filter((r) => r.at >= from && r.at < to && recordProvider(r, known) === provider));
  }

  /**
   * A plan reading the user pasted, with the rate it calibrates against the previous one (the turns spent between
   * them, weighed as the plan bills them), else the rate already known.
   */
  async calibrate(prev: QuotaAnchor | undefined, quota: QuotaAnchor, provider: string, known?: (model: string) => string | undefined): Promise<QuotaAnchor> {
    const next: QuotaAnchor = { pct: quota.pct, at: quota.at, resetDay: quota.resetDay, ...(quota.planEnd ? { planEnd: quota.planEnd } : {}) };
    if (!prev) return next;
    const same = prev.pct === next.pct && prev.at === next.at && prev.resetDay === next.resetDay;
    const weight = same ? 0 : await this.quotaWeightOf(provider, prev.at + 1, next.at + 1, known).catch(() => 0);
    const weightedRate = same ? prev.weightedRate : calibratedRate(prev, next, weight);
    return weightedRate ? { ...next, weightedRate } : next;
  }

  /** A turn just logged counts into the month spend already read, when it belongs to it: no re-read of the log. */
  private countSpend(r: TurnRecord): void {
    for (const kept of this.anchorSpend.values()) {
      // Turns after the reading, each counted once: one spent before the count was first read but logged after it
      // (a turn still under way when the user read the console) must not slip through the gap.
      const key = recordKey(r);
      if (r.at <= kept.at || kept.seen?.has(key) || recordProvider(r, kept.known) !== kept.provider) continue;
      kept.seen?.add(key);
      kept.tokens += tokenCount(sumUsage(r.models));
      kept.weight += quotaWeight([r]);
    }
    for (const kept of this.spend.values()) {
      const rec = kept.rec;
      if (CostLog.monthOf(r.at).getTime() !== kept.month || r.at < rec.from) continue;
      if (recordProvider(r, kept.known) !== rec.provider) continue;
      const unpriced = new Set(r.unpriced ?? []);
      let unpricedTokens = 0;
      for (const [model, u] of Object.entries(r.models)) if (unpriced.has(model)) unpricedTokens += tokenCount(u);
      kept.rec = {
        ...rec,
        to: Math.max(rec.to, r.at),
        usage: addUsage(rec.usage, sumUsage(r.models)),
        turns: rec.turns + (r.kind ? 0 : 1),
        unpricedTokens: rec.unpricedTokens + unpricedTokens,
        priced: rec.priced && unpricedTokens === 0,
      };
    }
  }

  /** Today's cost, and how many of its turns have a part without a known price; 0 from midnight on. */
  today(now = Date.now()): DayCost {
    const day = dayOf(now);
    if (this.day.day !== day) this.day = { day, cost: 0, unpriced: 0 };
    return this.day;
  }

  /** Read once at start, from the files of the UTC months the local day touches. */
  private readDay(now: number): DayCost {
    const day = dayOf(now);
    const end = dayOf(day + 36 * 3_600_000);
    let cost = 0;
    let unpriced = 0;
    for (const name of new Set([monthFile(day), monthFile(end - 1)])) {
      let text: string;
      try {
        text = readFileSync(join(this.dir, name), 'utf8');
      } catch {
        continue; // No turn that month yet.
      }
      for (const line of text.split('\n')) {
        const r = line ? decodeRecord(line) : null;
        if (!r || r.at < day || r.at >= end) continue;
        cost += sumUsage(r.models).cost;
        if (r.unpriced?.length) unpriced++;
      }
    }
    return { day, cost, unpriced };
  }

  private readSince(): number {
    const file = join(this.dir, 'since.json');
    try {
      const at = (JSON.parse(readFileSync(file, 'utf8')) as { since?: unknown }).since;
      if (typeof at === 'number' && Number.isFinite(at)) return at;
    } catch {
      // First start with the log: it starts now.
    }
    const now = Date.now();
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ since: now }));
    } catch {
      // Not writable: the panel says "since now" until it is.
    }
    return now;
  }

  append(record: TurnRecord): void {
    const line = `${encodeRecord(record)}\n`;
    const today = this.today();
    if (dayOf(record.at) === today.day) this.day = { day: today.day, cost: today.cost + sumUsage(record.models).cost, unpriced: (today.unpriced ?? 0) + (record.unpriced?.length ? 1 : 0) };
    this.countSpend(record);
    this.tail = this.tail
      .then(async () => {
        await mkdir(this.dir, { recursive: true });
        await appendFile(join(this.dir, monthFile(record.at)), line, 'utf8');
      })
      .catch(() => undefined); // Disk full or locked: this turn is missing from the history, the next ones are not.
  }

  /**
   * A plan-limit reading (5 h, 7 days, Fable), written to `limits-YYYY-MM.jsonl` when one of its figures changes. Set
   * against the turns of the same hours, these readings show how the plan counts each kind of token (cache reads and
   * writes included), which the plan's own pages do not say.
   */
  limits(at: number, account: string, l: RateLimits): void {
    // The server gives the same reset a few tenths of a second apart from one reading to the next (06:59:59.8, 07:00:00.3).
    const r5 = minute(l.fiveHourResetsAt);
    const r7 = minute(l.sevenDayResetsAt);
    const key = JSON.stringify([l.fiveHourPct, l.sevenDayPct, l.fablePct ?? null, r5, r7]);
    if (this.lastLimits.get(account) === key) return;
    this.lastLimits.set(account, key);
    const line = `${JSON.stringify({ t: at, a: account, h5: l.fiveHourPct, r5, d7: l.sevenDayPct, r7, ...(l.fablePct == null ? {} : { fb: l.fablePct }) })}\n`;
    this.tail = this.tail
      .then(async () => {
        await mkdir(this.dir, { recursive: true });
        await appendFile(join(this.dir, monthFile(at, 'limits')), line, 'utf8');
      })
      .catch(() => undefined); // Disk full or locked: one reading less, the next change is written.
  }

  /** A mission handed out (missions-YYYY-MM.jsonl): its turns carry its id, the cost panel puts them together. */
  mission(e: MissionEvent | MissionReport): void {
    const line = `${e.kind === 'report' ? encodeReport(e) : encodeMission(e)}\n`;
    this.tail = this.tail
      .then(async () => {
        await mkdir(this.dir, { recursive: true });
        await appendFile(join(this.dir, monthFile(e.at, 'missions')), line, 'utf8');
      })
      .catch(() => undefined); // Disk full or locked: this mission's turns go uncounted as a mission, not lost as turns.
  }

  /** Mission events in [from, to), oldest first, from the months the range touches and the one before (a mission may start earlier). */
  async readMissions(from: number, to: number): Promise<{ events: MissionEvent[]; reports: MissionReport[] }> {
    await this.tail;
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return { events: [], reports: [] };
    }
    const events: MissionEvent[] = [];
    const reports: MissionReport[] = [];
    for (const name of names) {
      const m = MISSIONS.exec(name);
      if (!m) continue;
      const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, 1);
      const end = Date.UTC(Number(m[1]), Number(m[2]), 1);
      if (end <= from - 31 * 86_400_000 || start >= to) continue;
      const text = await readFile(join(this.dir, name), 'utf8').catch(() => '');
      for (const line of text.split('\n')) {
        const e = line ? decodeMission(line) : null;
        if (e && e.at < to) events.push(e);
        const r = line && !e ? decodeReport(line) : null;
        if (r && r.at < to) reports.push(r);
      }
    }
    return { events: events.sort((a, b) => a.at - b.at), reports };
  }

  /** Each session's current mission, from this month's and last month's log: read once at start, so a restart keeps it. */
  lastMissions(now = Date.now()): Map<string, string> {
    const out = new Map<string, string>();
    const d = new Date(now);
    for (const at of [Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15), now]) {
      let text = '';
      try {
        text = readFileSync(join(this.dir, monthFile(at, 'missions')), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        const e = line ? decodeMission(line) : null;
        if (e) out.set(e.id, e.mission);
      }
    }
    return out;
  }

  /** Turns in [from, to), oldest first; only the months the range touches are read. */
  async read(from: number, to: number): Promise<TurnRecord[]> {
    await this.tail; // Turns just written are included.
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const out: TurnRecord[] = [];
    for (const name of names) {
      const m = FILE.exec(name);
      if (!m) continue;
      const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, 1);
      const end = Date.UTC(Number(m[1]), Number(m[2]), 1);
      if (end <= from || start >= to) continue;
      let text: string;
      try {
        text = await readFile(join(this.dir, name), 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        const r = line ? decodeRecord(line) : null;
        if (r && r.at >= from && r.at < to) out.push(r);
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
}
