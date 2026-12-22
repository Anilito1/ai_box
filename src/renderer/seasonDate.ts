import { CALM_BEATS } from './beat';

// December's decoration, the parts tested without a page: when it shows, and where its flakes are.

/** December in the user's own time zone. */
export const isDecember = (now: Date): boolean => now.getMonth() === 11;

export const seasonOn = (enabled: boolean, now: Date): boolean => enabled && isDecember(now);

/** Milliseconds to the next local midnight, when the month may turn. */
export function untilTomorrow(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

/** When to look at the date again: just after the next local midnight, or within the hour. */
export const nextLook = (now: Date): number => Math.min(untilTomorrow(now) + 1000, 3_600_000);

/** One flake: left (%), fall time (s), how far into its fall it starts (s), sway time (s), glyph, small or not. */
export type Flake = [left: number, fall: number, start: number, sway: number, glyph: '❅' | '❆', small?: true];

// Fourteen in all, spread so that no two fall in step: four over the sidebar, ten over the master's header, each at
// its own height from the first image.
export const SIDE: Flake[] = [
  [12, 9.5, 4.3, 3.4, '❅'],
  [38, 11, 10.5, 4.1, '❆', true],
  [63, 8.5, 1.7, 3, '❅', true],
  [88, 10.5, 7.4, 3.7, '❆'],
];
export const HEAD: Flake[] = [
  [4, 10, 0.5, 3.2, '❆', true],
  [13, 8.8, 4.8, 4, '❅'],
  [22, 11.5, 3.5, 3.5, '❅', true],
  [31, 9.2, 7.4, 2.9, '❆'],
  [42, 10.8, 1.6, 3.8, '❅', true],
  [51, 8.6, 5.6, 3.1, '❅'],
  [60, 11.2, 4.5, 4.3, '❆', true],
  [70, 9.6, 8.6, 3.3, '❅'],
  [80, 10.4, 2.6, 3.6, '❆', true],
  [91, 9, 6.8, 4.2, '❅'],
];

/** Images of snow a second, on the beat of the mascots so both share the window's images. A flake moves under 9 pixels a
 * second: from one image to the next, less than a pixel, smooth to the eye. */
export const SNOW_FPS = CALM_BEATS;

export const flakeSize = (flake: Flake): number => (flake[5] ? 8 : 11);

/** Where a flake is `t` seconds into the snow, in pixels from the band's top left (the glyph's centre), with its
 * opacity and its turn (radians): it falls from 12 pixels above the band to 44 below its top, fades in over the first
 * 15 % of its fall and out over the last 20 % (so it never pops in or out), and sways 5 pixels and 20 degrees either way. */
export function flakeAt(flake: Flake, t: number, width: number): { x: number; y: number; alpha: number; turn: number } {
  const [left, fall, start, sway] = flake;
  const p = ((t + start) % fall) / fall;
  const s = -Math.cos((Math.PI * t) / sway);
  const half = flakeSize(flake) / 2;
  return {
    x: (left / 100) * width + half + 5 * s,
    y: -12 + 56 * p + half,
    alpha: p < 0.15 ? (0.8 * p) / 0.15 : p < 0.8 ? 0.8 : (0.8 * (1 - p)) / 0.2,
    turn: (s * Math.PI) / 9,
  };
}
