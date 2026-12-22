export const CRASHES_MAX = 3;
export const CRASH_WINDOW_MS = 5 * 60_000;

/** The window's page dying (out of memory, a crash): loaded again, until it dies three times in five minutes. */
export class PageCrashes {
  private times: number[] = [];
  /** The user put the reload off, and is still in front of the window or has left it since. */
  private putOff: 'no' | 'here' | 'away' = 'no';

  constructor(private readonly now: () => number = Date.now) {}

  /** One more: whether the page is worth loading again. */
  again(): boolean {
    const now = this.now();
    this.times = [...this.times.filter((at) => now - at < CRASH_WINDOW_MS), now];
    return this.times.length < CRASHES_MAX;
  }

  /** The user asked for another try. */
  reset(): void {
    this.times = [];
    this.putOff = 'no';
  }

  /** The user answered "later": the window stays empty. */
  later(): void {
    this.putOff = 'here';
  }

  /** They left the window: the next time they come back, it is offered again (not when the question itself closes). */
  left(): void {
    if (this.putOff === 'here') this.putOff = 'away';
  }

  /** They are back: whether to offer it again. `asked`: they opened the app again from its icon, having left or not. */
  back(asked = false): boolean {
    return this.putOff === 'away' || (asked && this.putOff === 'here');
  }
}
