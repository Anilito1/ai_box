import { faultWait, waitsOf, type FaultKind } from '../shared/providerFault';

/** What the outages keep of a session whose turns get cut. */
export interface CutSession {
  /** The outage it waits out; null when it waits for none. */
  outage: Outage<CutSession> | null;
  /** Cuts in a row that are its own: its provider answered since the one before. */
  ownFaults: number;
  cutAt: number;
  resumedAt: number;
  heardAt: number;
  /** Turns cut in a row, whoever's fault, and since when. */
  faults: number;
  cutSince: number;
}

/** A provider account that stopped answering, and the sessions that wait for it. */
export interface Outage<S> {
  key: string;
  kind: FaultKind;
  since: number;
  /** Tries that failed in a row. */
  tries: number;
  /** Next try (epoch ms); null while one is under way or the computer is offline. */
  at: number | null;
  waiting: S[];
  /** The one session that tries for all of them. */
  tester: S | null;
  /** Someone else was told of it. */
  told: boolean;
}

interface Open<S> extends Outage<S> {
  /** The provider answers again: the ones waiting go on, one after the other. */
  answers: boolean;
  /** The next session goes on no sooner than this. */
  next: number;
  spread: number;
  lastCut: number;
  models: Map<S, string>;
  timer: NodeJS.Timeout | null;
}

/** Tries go on for as long as the outage lasts, about this far apart at most. */
export const TRY_EVERY_MS = 5 * 60_000;
/** Cut for this long, this many times: the turn itself may be what the provider refuses. */
export const GIVE_UP_MS = 24 * 3_600_000;
const GIVE_UP_CUTS = 20;
/** A try still without an answer after this: the next session tries too. */
const TRY_LASTS_MS = 15 * 60_000;
const SPREAD_MS = 5_000;
/** When the network comes back, a cut turn is taken up after the new connection settles, sessions this far apart. */
const NET_SETTLE_MS = 2_000;
const NET_SPREAD_MS = 1_000;
/** A try due while the computer is offline is looked at again after this; the network's return comes first. */
const OFFLINE_RECHECK_MS = 30_000;
/** A session that worked this long since it went on starts its count of cuts again. */
const WORKED_MS = 10 * 60_000;

/**
 * Turns the providers cut. One outage per account: a single session tries for all the others, which wait instead of
 * failing one by one, and all go on once the provider answers. A session gives up on cuts of its own, those that come
 * while its provider answers, or after a whole day of cuts: alone on its account, nothing else tells the two apart.
 */
export class Outages<S extends CutSession> {
  private readonly all = new Map<string, Open<S>>();
  /** By account then model: when the last request that got an answer was sent. */
  private readonly answered = new Map<string, Map<string, number>>();

  constructor(
    private readonly opts: {
      /** Asks a session to take its cut turn up; false when it has none to take up any more. */
      resume: (s: S, kind: FaultKind) => boolean;
      online: () => boolean;
      /** What `at` says changed. */
      changed: () => void;
      random?: () => number;
    },
  ) {}

  /** A turn was cut: the session waits for its provider. Null: cut too many times while it answers, or for too long: the hub gives up. */
  cut(s: S, key: string, model: string, kind: FaultKind): Outage<S> | null {
    const now = Date.now();
    const waits = waitsOf(kind);
    if (s.ownFaults === 0 || s.heardAt - s.resumedAt > WORKED_MS) s.ownFaults = 1;
    else if (this.lastAnswer(key, model) > s.cutAt) s.ownFaults++;
    s.cutAt = now;
    const tried = this.all.get(key)?.tester === s;
    if (s.ownFaults > waits.length || (s.faults >= GIVE_UP_CUTS && now - s.cutSince > GIVE_UP_MS)) {
      this.leave(s);
      return null;
    }
    const o = this.all.get(key) ?? this.open(key, kind, now);
    o.kind = kind;
    o.lastCut = now;
    if (tried || o.answers || o.tries === 0) {
      if (o.answers) Object.assign(o, { answers: false, tries: 0, since: now, told: false });
      o.tries++;
      o.tester = null;
      o.next = now + this.wait(o.tries, waits);
    }
    if (s.outage && s.outage !== (o as unknown)) this.leave(s);
    if (!o.waiting.includes(s)) o.waiting.push(s);
    o.models.set(s, model);
    s.outage = o as unknown as Outage<CutSession>;
    this.schedule(o);
    return o;
  }

  /** The session no longer waits nor tries (a message of the user, a stop); true when it waited. */
  leave(s: S): boolean {
    const waited = s.outage !== null;
    for (const o of this.all.values()) {
      if (o.tester !== s && !o.waiting.includes(s)) continue;
      if (o.tester === s) o.tester = null;
      o.waiting = o.waiting.filter((x) => x !== s);
      this.schedule(o);
    }
    s.outage = null;
    return waited;
  }

  /** The model answered a request of this session, sent at `askedAt`. */
  heard(s: S, key: string, model: string, askedAt: number): void {
    const models = this.answered.get(key) ?? new Map<string, number>();
    this.answered.set(key, models.set(model, Math.max(models.get(model) ?? 0, askedAt)));
    const o = this.all.get(key);
    if (!o || o.answers) return;
    // An answer to a request older than the last cut, or of another model, proves nothing for the ones waiting.
    const proves = o.tester === s || (askedAt > o.lastCut && (o.kind === 'network' || o.waiting.some((x) => same(o.models.get(x) ?? '', model))));
    if (!proves) return;
    this.release(o, SPREAD_MS, SPREAD_MS);
  }

  /** The network is back: the turns it cut are taken up now. */
  networkBack(): void {
    for (const o of this.all.values()) {
      if (o.kind !== 'network') continue;
      for (const s of o.waiting) s.cutAt = 0;
      this.release(o, NET_SETTLE_MS, NET_SPREAD_MS);
    }
  }

  stop(): void {
    for (const o of this.all.values()) if (o.timer) clearTimeout(o.timer);
    this.all.clear();
  }

  private open(key: string, kind: FaultKind, since: number): Open<S> {
    const o: Open<S> = { key, kind, since, tries: 0, at: null, waiting: [], tester: null, told: false, answers: false, next: 0, spread: 0, lastCut: since, models: new Map(), timer: null };
    this.all.set(key, o);
    return o;
  }

  private release(o: Open<S>, first: number, spread: number): void {
    Object.assign(o, { answers: true, tester: null, next: Date.now() + first, spread });
    this.schedule(o);
  }

  private lastAnswer(key: string, model: string): number {
    let at = 0;
    for (const [of, when] of this.answered.get(key) ?? []) if (same(of, model)) at = Math.max(at, when);
    return at;
  }

  private wait(tries: number, waits: number[]): number {
    return faultWait(1, (this.opts.random ?? Math.random)(), [Math.min(waits[tries - 1] ?? TRY_EVERY_MS, TRY_EVERY_MS)])!;
  }

  /**
   * Cut several times while its provider answers, a session waits longer each time, whatever the others do. `kind` is the
   * outage's last cut, maybe another session's: its waits may be fewer than the cuts counted here, the longest then counts.
   */
  private readyAt(s: S, kind: FaultKind): number {
    return s.ownFaults < 2 || s.cutAt === 0 ? 0 : s.cutAt + (waitsOf(kind)[s.ownFaults - 1] ?? waitsOf(kind).at(-1)!);
  }

  private schedule(o: Open<S>): void {
    if (o.timer) clearTimeout(o.timer);
    o.timer = null;
    o.at = null;
    if (o.waiting.length === 0) {
      if (!o.tester) this.all.delete(o.key);
      return this.opts.changed();
    }
    const now = Date.now();
    if (o.tester) {
      const s = o.tester;
      o.timer = setTimeout(() => {
        if (o.tester === s) o.tester = null;
        this.schedule(o);
      }, TRY_LASTS_MS);
    } else if (o.kind === 'network' && !this.opts.online()) {
      o.timer = setTimeout(() => this.schedule(o), OFFLINE_RECHECK_MS);
    } else {
      o.at = Math.max(now, o.next, Math.min(...o.waiting.map((s) => this.readyAt(s, o.kind))));
      o.timer = setTimeout(() => this.go(o), o.at - now);
    }
    this.opts.changed();
  }

  /** The next session takes its turn up: as the one that tries, or because the provider answers. */
  private go(o: Open<S>): void {
    const now = Date.now();
    const s = o.kind === 'network' && !this.opts.online() ? undefined : o.waiting.find((x) => this.readyAt(x, o.kind) <= now);
    if (s) {
      o.waiting = o.waiting.filter((x) => x !== s);
      s.outage = null;
      const went = this.opts.resume(s, o.kind);
      if (went) {
        s.resumedAt = now;
        if (o.answers) o.next = now + o.spread;
        else o.tester = s;
      }
    }
    this.schedule(o);
  }
}

/** A model not known yet may be any. */
const same = (a: string, b: string) => !a || !b || a === b;

