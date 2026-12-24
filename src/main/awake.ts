// Whether the computer may go to sleep while AI Box is open. Two reasons to hold it, which come and go on their own:
// the user's setting (the screens stay on too, so nothing sleeps) and a service marked long (the screens may go off).
// Here alone they become one blocker of the system's, so the end of one never lets go what the other still asks for.

export type BlockerType = 'prevent-display-sleep' | 'prevent-app-suspension';

/** Electron's powerSaveBlocker, or a stand-in in the tests. */
export interface PowerBlocker {
  start(type: BlockerType): number;
  stop(id: number): unknown;
}

export interface AwakeReasons {
  /** The user's setting « Keep the computer awake ». */
  setting: boolean;
  /** A service marked long runs. */
  longJob: boolean;
}

/** The one blocker these reasons ask for; null: the computer sleeps when its own settings say so. */
export function blockerFor({ setting, longJob }: AwakeReasons): BlockerType | null {
  if (setting) return 'prevent-display-sleep';
  return longJob ? 'prevent-app-suspension' : null;
}

export class StayAwake {
  private reasons: AwakeReasons = { setting: false, longJob: false };
  private held: { type: BlockerType; id: number } | null = null;
  private released = false;

  constructor(private readonly power: PowerBlocker) {}

  /** One reason or both changed; applied at once. */
  set(reasons: Partial<AwakeReasons>): void {
    if (this.released) return;
    this.reasons = { ...this.reasons, ...reasons };
    this.hold(blockerFor(this.reasons));
  }

  /** The app closes: nothing is held any more, whatever is still asked on the way out. */
  release(): void {
    this.released = true;
    this.hold(null);
  }

  private hold(type: BlockerType | null): void {
    const before = this.held;
    if ((before?.type ?? null) === type) return;
    // The new one first: no moment without any in between.
    this.held = type ? { type, id: this.power.start(type) } : null;
    if (before) this.power.stop(before.id);
  }
}
