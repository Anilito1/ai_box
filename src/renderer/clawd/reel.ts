import { CALM_BEATS } from '../beat';
import { CLIPS, type Clip } from './state';

// A loop at work drawn once, all its frames side by side on one canvas that is then only slid under the mascot's box:
// sliding costs next to nothing, where a frame drawn anew costs a render, a copy to the page and a texture.

/** All the sheets together: those of a dozen workers going from one tool to another (about 24 MB). */
export const SHELF_PX = 6_000_000;

/**
 * The sheets that leave for one of `pixels`: the first of the shelf (unused for longest), never one in use. Null when
 * those in use leave no room: that loop is drawn live, or two mascots would take the last place from each other forever.
 */
export function leaving<S extends { pixels: number; used: boolean }>(shelf: S[], pixels: number): S[] | null {
  let room = SHELF_PX - pixels - shelf.reduce((sum, s) => sum + s.pixels, 0);
  const gone: S[] = [];
  for (const sheet of shelf) {
    if (room >= 0) break;
    if (sheet.used) continue;
    room += sheet.pixels;
    gone.push(sheet);
  }
  return room >= 0 ? gone : null;
}

/** Longer or larger than this, a loop is drawn frame by frame. */
const MAX_FRAMES = 60;
const MAX_PX = 2_000_000;
/** How far a loop may stray from the mascot's own pace to end on a whole frame. */
const PACE_SLACK = 0.04;
/** The sweat drop's own pace matters less: only that it falls. */
const SWEAT_SLACK = 0.13;

export interface Reel {
  frames: number;
  /** Seconds of the clip played by the whole reel: one loop, or as many as it takes to end on a whole frame. */
  seconds: number;
  /** Times the sweat drop falls meanwhile; 0 without it. */
  drops: number;
}

/** The shortest reel that loops without a seam at `speed`; null when it would be too long. */
export function reelOf(clip: Clip, speed: number, sweat: boolean): Reel | null {
  const { duration } = CLIPS[clip];
  for (let loops = 1; ; loops++) {
    const seconds = duration * loops;
    const exact = (seconds / speed) * CALM_BEATS;
    const frames = Math.round(exact);
    if (frames > MAX_FRAMES) return null;
    const falls = seconds / CLIPS.sweat_overlay.duration;
    const drops = sweat ? Math.max(1, Math.round(falls)) : 0;
    if (Math.abs(frames / exact - 1) <= PACE_SLACK && (!sweat || Math.abs(drops / falls - 1) <= SWEAT_SLACK)) return { frames, seconds, drops };
  }
}

/** Where the clip and the sweat drop are on a frame, in seconds of their own. */
export function momentOf(reel: Reel, clip: Clip, frame: number): { clip: number; sweat: number } {
  const at = frame / reel.frames;
  const sweat = CLIPS.sweat_overlay.duration;
  return { clip: (at * reel.seconds) % CLIPS[clip].duration, sweat: (at * reel.drops * sweat) % sweat };
}

/** How far apart two moments of a loop are, the short way round. */
const gap = (a: number, b: number, duration: number): number => Math.min(Math.abs(a - b), duration - Math.abs(a - b));

/** The frame a live mascot is on; of a reel of several loops, the one where the clip and the sweat drop move the least. */
export function frameAt(reel: Reel, clip: Clip, at: { clip: number; sweat: number }): number {
  const { duration } = CLIPS[clip];
  let best = 0;
  let least = Infinity;
  for (let from = 0; from < reel.seconds - 1e-6; from += duration) {
    const frame = Math.round(((from + at.clip) / reel.seconds) * reel.frames) % reel.frames;
    const there = momentOf(reel, clip, frame);
    const apart = gap(there.clip, at.clip, duration) + (reel.drops ? gap(there.sweat, at.sweat, CLIPS.sweat_overlay.duration) : 0);
    if (apart < least - 1e-6) [best, least] = [frame, apart];
  }
  return best;
}

/** Frames per row, for a sheet about as wide as it is high; null when it would be too large. */
export function columnsOf(frames: number, width: number, height: number): number | null {
  if (frames * width * height > MAX_PX) return null;
  return Math.min(frames, Math.max(1, Math.round(Math.sqrt((frames * height) / width))));
}
