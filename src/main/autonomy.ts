import type { AutonomySettings, AutonomyState } from '../shared/autonomy';

/** What the controller needs from the master, so it can be tested without a hub. */
export interface AutonomyHost {
  settings(): AutonomySettings;
  /** Delivers a round to the master now, or skips it (one was just done); false when the master is mid-turn (the round then waits for the end of its turn). */
  round(): boolean;
  /** Something the window shows of the rounds changed (whether they run, the next round's time). */
  onChanged?(): void;
}

/**
 * The autonomy check rounds (shared/autonomy.ts): while the setting is on, one round is delivered to the master every
 * `minutes` minutes. A round that comes due while the master is in the middle of a turn waits for the end of that
 * turn, and at most one round is ever waiting (further ticks do not pile up). Turning the setting off cancels the
 * waiting round and stops the timer.
 */
export class AutonomyRounds {
  private timer: NodeJS.Timeout | null = null;
  /** Minutes the running timer was armed with; null when no timer runs. */
  private armed: number | null = null;
  private due = 0;
  private pending = false;
  private last: AutonomyState = { enabled: false, minutes: 0, nextAt: null, pending: false };

  constructor(
    private readonly host: AutonomyHost,
    private readonly now: () => number = Date.now,
  ) {}

  /** Applies the current settings: starts the timer when on, stops it when off; a new interval re-arms from now. */
  sync(): void {
    const { enabled, minutes } = this.host.settings();
    if (!enabled) {
      this.clearTimer();
      this.pending = false;
    } else if (!this.pending && this.armed !== minutes) {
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
    return { enabled, minutes, nextAt: enabled && this.timer ? this.due : null, pending: enabled && this.pending };
  }

  /** Stops the timer and forgets the waiting round; the hub is closing. */
  stop(): void {
    this.clearTimer();
    this.pending = false;
  }

  private arm(minutes: number): void {
    this.clearTimer();
    const wait = minutes * 60_000;
    this.armed = minutes;
    this.due = this.now() + wait;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.armed = null;
      this.fire();
    }, wait);
    this.timer.unref?.();
  }

  private fire(): void {
    const settings = this.host.settings();
    if (!settings.enabled) return this.changed();
    const sent = this.host.round();
    if (sent) this.arm(settings.minutes);
    // Mid-turn: the round waits for the end of the turn. No timer runs meanwhile, so a second round never piles up.
    else this.pending = true;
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
