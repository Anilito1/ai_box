// December's decoration, the parts tested without a page: when it shows, and its flurries of snow.

/** December in the user's own time zone. */
export const isDecember = (now: Date): boolean => now.getMonth() === 11;

export const seasonOn = (enabled: boolean, now: Date): boolean => enabled && isDecember(now);

/** Milliseconds to the next local midnight, when the month may turn. */
export function untilTomorrow(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

/** When to look at the date again: just after the next local midnight, or within the hour. */
export const nextLook = (now: Date): number => Math.min(untilTomorrow(now) + 1000, 3_600_000);

/** One flake: left (%), fall time (s), delay in the flurry (s), sway time (s), glyph, small or not. */
export type Flake = [left: number, fall: number, delay: number, sway: number, glyph: '❅' | '❆', small?: true];

// Fourteen in all, spread so that no two fall in step: four over the sidebar, ten over the master's header.
export const SIDE: Flake[] = [
  [12, 9.5, 0.2, 3.4, '❅'],
  [38, 11, 1.55, 4.1, '❆', true],
  [63, 8.5, 0.9, 3, '❅', true],
  [88, 10.5, 2.3, 3.7, '❆'],
];
export const HEAD: Flake[] = [
  [4, 10, 1.1, 3.2, '❆', true],
  [13, 8.8, 0.15, 4, '❅'],
  [22, 11.5, 2.05, 3.5, '❅', true],
  [31, 9.2, 0.6, 2.9, '❆'],
  [42, 10.8, 1.7, 3.8, '❅', true],
  [51, 8.6, 0.4, 3.1, '❅'],
  [60, 11.2, 2.6, 4.3, '❆', true],
  [70, 9.6, 0.8, 3.3, '❅'],
  [80, 10.4, 1.9, 3.6, '❆', true],
  [91, 9, 0.05, 4.2, '❅'],
];

/** A flurry starts this often (ms): it lasts a sixth of it, and the window is still the rest of the time. */
export const FLURRY_EVERY = 90_000;

/** How long a flurry lasts (ms): until its last flake has fallen. */
export const flurryLength = (flakes: Flake[]): number => Math.round(Math.max(...flakes.map(([, fall, delay]) => fall + delay)) * 1000) + 200;
