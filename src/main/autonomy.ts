import { quietGap, type AutonomySettings, type AutonomyState } from '../shared/autonomy';

/** What the controller needs from the master, so it can be tested without a hub. */
export interface AutonomyHost {
  settings(): AutonomySettings;
  /** Whether something the master would act on changed since the last round it was given (true when there was none). */
  moved(): boolean;
  /** Delivers a round to the master now, or skips it (one was just done); false when none can go (master mid-turn, no network): the round then waits. */
  round(): boolean;
  /** Something the window shows of the rounds changed (whether they run, the next round's time). */
  onChanged?(): void;
}

/**
 * The autonomy check rounds (shared/autonomy.ts): while the setting is on, one round is delivered to the master every
 * `minutes` minutes. While nothing moves, the rounds space out (quietGap): the team is still looked at every `minutes`,
 * without waking the master, and a change brings the round back at once. A round that comes due while the master is in the middle of a turn waits for the end of that
 * turn, and at most one round is ever waiting (further ticks do not pile up). Turning the setting off cancels the
 * waiting round and stops the timer.
 */
export class AutonomyRounds {
  private timer: NodeJS.Timeout | null = null;
  /** Minutes the running timer was armed with; null when no timer runs. */
  private armed: number | null = null;
  /** The latest the next round goes out. */
  private due = 0;
  /** When the last round went out, null when none did since the rounds were turned on. */
  private sentAt: number | null = null;
  /** Rounds in a row that found nothing new. */
  private quiet = 0;
  private pending = false;
  private last: AutonomyState = { enabled: false, minutes: 0, nextAt: null, pending: false, latest: false };

  constructor(
    private readonly host: AutonomyHost,
    private readonly now: () => number = Date.now,
  ) {}

  /** Applies the current settings: starts the timer when on, stops it when off; a new interval re-arms from now. */
  sync(): void {
    const { enabled, minutes } = this.host.settings();
    if (!enabled) {
      this.stop();
    } else if (!this.pending && this.armed !== minutes) {
      this.sentAt = null;
      this.quiet = 0;
      this.arm(minutes);
    }
    this.changed();
  }

  /** A round waiting for the master's turn goes out now that it is free; nothing to do when none waits. */
  release(): void {
    if (!this.pending) return;
    this.pending = false;
    if (!this.host.settings().enabled) return this.changed();
    this.fire();
  }

  state(): AutonomyState {
    const { enabled, minutes } = this.host.settings();
    return { enabled, minutes, nextAt: enabled && this.timer ? this.due : null, pending: enabled && this.pending, latest: enabled && this.sentAt !== null && !this.pending };
  }

  /** Stops the timer and forgets the waiting round; the hub is closing. */
  stop(): void {
    this.clearTimer();
    this.pending = false;
    this.sentAt = null;
    this.quiet = 0;
  }

  private arm(minutes: number): void {
    this.clearTimer();
    this.armed = minutes;
    this.due = (this.sentAt ?? this.now()) + (this.sentAt === null ? minutes : quietGap(minutes, this.quiet)) * 60_000;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.armed = null;
      this.look();
    }, Math.min(minutes * 60_000, this.due - this.now()));
    this.timer.unref?.();
  }

  /** The interval is over: a round goes out if something moved, or if it has been long enough since the last one. */
  private look(): void {
    const { enabled, minutes } = this.host.settings();
    if (enabled && this.now() < this.due && !this.host.moved()) this.arm(minutes);
    else this.fire();
    this.changed();
  }

  private fire(): void {
    const settings = this.host.settings();
    if (!settings.enabled) return this.changed();
    const moved = this.host.moved();
    if (this.host.round()) {
      this.quiet = moved ? 0 : this.quiet + 1;
      this.sentAt = this.now();
      this.arm(settings.minutes);
      // Nothing can go now: the round waits. No timer runs meanwhile, so a second round never piles up.
    } else this.pending = true;
    this.changed();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.armed = null;
  }

  private changed(): void {
    const next = this.state();
    if (JSON.stringify(next) === JSON.stringify(this.last)) return;
    this.last = next;
    this.host.onChanged?.();
  }
}
