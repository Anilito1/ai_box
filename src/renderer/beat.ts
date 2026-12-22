// One grid in time for what moves by itself (the mascots, December's snow, the working starburst, a reply being
// written). Whatever changed, each image composites the whole window again, in Chromium then in the desktop's
// compositor: parts drawn on the same beat share one image, parts with timers of their own add theirs up.

/** Every pace divides it, so a slow beat always falls on a fast one. */
export const BEATS = 24;
/** Decoration and small characters: enough for them to look alive. */
export const CALM_BEATS = 12;
/** Timers fire a little early or late: this close to a beat is on it. */
export const SLACK_MS = 4;

/**
 * The beat after the one `t` is on (performance clock), at `fps` beats a second. A timer that fires just before its
 * beat is on it: counted as before, the same image would be drawn twice.
 */
export function nextBeat(t: number, fps: number): number {
  const step = 1000 / fps;
  return (Math.floor((t + SLACK_MS) / step) + 1) * step;
}

/** How long from `t` to the beat: none just after one, for what comes a little late for it. */
export function untilBeat(t: number): number {
  const step = 1000 / BEATS;
  const past = t % step;
  return past < step / 4 ? 0 : step - past;
}

const due = new Map<() => void, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let timerAt = Infinity;

function plan(): void {
  const at = Math.min(...due.values());
  if (at === timerAt) return;
  clearTimeout(timer);
  timerAt = at;
  if (at !== Infinity) timer = setTimeout(play, Math.max(0, at - performance.now()));
}

function play(): void {
  timerAt = Infinity;
  const now = performance.now() + SLACK_MS;
  for (const [run, at] of [...due]) {
    // An earlier one of this beat may have dropped it.
    if (at > now || due.get(run) !== at) continue;
    due.delete(run);
    try {
      run();
    } catch (err) {
      console.error(err); // The others keep their beat.
    }
  }
  plan();
}

/**
 * Runs `run` once at `at` (performance clock), or sooner if it already waits for a sooner beat. One timer and one task
 * for all that a beat changes: with a timer each, a refresh of the screen can fall in between and make two images.
 */
export function atBeat(run: () => void, at: number): void {
  if ((due.get(run) ?? Infinity) <= at) return;
  due.set(run, at);
  plan();
}

export function offBeat(run: () => void): void {
  if (due.delete(run)) plan();
}

/** Calls `tick` on every beat until the returned function is called. */
export function onBeat(fps: number, tick: () => void): () => void {
  const run = () => {
    atBeat(run, nextBeat(performance.now(), fps));
    tick();
  };
  atBeat(run, nextBeat(performance.now(), fps));
  return () => offBeat(run);
}
