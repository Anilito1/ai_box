import type { CostRole } from './costs';
import { KEEP_ALIVE_MAX_PINGS } from './keepAlive';

// The timers of a session's life the user may set (Settings › Sessions): when an idle worker sleeps or closes, and how
// long a paused conversation's prompt cache is kept warm. No Node and no DOM: the settings screen checks the values
// with the same rules as the main process.

export interface LifecycleSettings {
  /** A permanent worker idle this many minutes falls asleep; a post may set its own (TeamRole.sleepMin). */
  sleepMin: number;
  /** An ad-hoc worker idle this many minutes (no turn, no background task) is closed. */
  closeMin: number;
  /** Hours without any message after which a worker sleeps anyway, whatever keeps it awake. */
  staleHours: number;
  /** Keep-alive pings in a row without a real reply: the master, an ad-hoc worker, a post or one of its instances. 0 = none. */
  keepAlive: { master: number; worker: number; post: number };
  /** The master's cache is only kept warm while the user wrote to it within the hour. */
  masterKeepAliveRecent: boolean;
}

export const LIFECYCLE_DEFAULTS: LifecycleSettings = {
  sleepMin: 5,
  closeMin: 15,
  staleHours: 4,
  keepAlive: { master: KEEP_ALIVE_MAX_PINGS.master, worker: KEEP_ALIVE_MAX_PINGS.worker, post: KEEP_ALIVE_MAX_PINGS.post },
  masterKeepAliveRecent: false,
};

export const LIFECYCLE_LIMITS = {
  sleepMin: { min: 1, max: 240 },
  closeMin: { min: 1, max: 480 },
  staleHours: { min: 1, max: 48 },
  pings: { min: 0, max: 20 },
} as const;

type Range = { min: number; max: number };
export const inRange = (v: unknown, r: Range): v is number => Number.isInteger(v) && (v as number) >= r.min && (v as number) <= r.max;

export const isLifecycle = (v: unknown): v is LifecycleSettings => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const k = (o.keepAlive && typeof o.keepAlive === 'object' ? o.keepAlive : {}) as Record<string, unknown>;
  return (
    inRange(o.sleepMin, LIFECYCLE_LIMITS.sleepMin) &&
    inRange(o.closeMin, LIFECYCLE_LIMITS.closeMin) &&
    inRange(o.staleHours, LIFECYCLE_LIMITS.staleHours) &&
    inRange(k.master, LIFECYCLE_LIMITS.pings) &&
    inRange(k.worker, LIFECYCLE_LIMITS.pings) &&
    inRange(k.post, LIFECYCLE_LIMITS.pings) &&
    typeof o.masterKeepAliveRecent === 'boolean'
  );
};

/** The pings a conversation of this role gets: an instance of a post counts as its post. */
export const pingCap = (l: LifecycleSettings, role: CostRole): number => l.keepAlive[role === 'instance' ? 'post' : role];

/** Minutes of idleness before a post sleeps: its own figure when it has a valid one, else the setting. */
export const sleepMinOf = (l: LifecycleSettings, post?: { sleepMin?: number } | null): number =>
  inRange(post?.sleepMin, LIFECYCLE_LIMITS.sleepMin) ? post.sleepMin : l.sleepMin;
