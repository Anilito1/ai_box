// From a zone dragged on a screen to the pixels of its picture, whatever the display scale and the number of screens.
// The selection window of each screen shows that screen's own picture, stretched over it: a zone is always read as a
// share of that window, never through the display scale, so a rounded size cannot shift it.

export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  x: number;
  y: number;
}
/** A point of the selection window, in its CSS pixels; outside it while the button is held past an edge. */
export interface At {
  x: number;
  y: number;
}
/** What a screen says of itself: its size in logical pixels and its scale (1.25 for 125 %). */
export interface ScreenLike {
  id: number;
  bounds: Size;
  scaleFactor: number;
}

/** A press released this close to where it started is a click (the whole screen), not a zone. */
const CLICK = 4;

/** The lengths screens really have: the first guess when the scale left a rounded one. */
const LENGTHS = new Set([600, 720, 768, 800, 864, 900, 960, 1024, 1050, 1080, 1152, 1200, 1280, 1360, 1366, 1400, 1440, 1504, 1536, 1600, 1664, 1680, 1800, 1824, 1864, 1920, 2048, 2160, 2256, 2400, 2560, 2736, 2880, 3000, 3072, 3200, 3240, 3440, 3456, 3840, 4096, 4320, 5120, 7680]);

/** How many times 2 divides it: screens are made in round numbers. */
const evenness = (n: number) => (n > 0 ? Math.log2(n & -n) : 0);

/**
 * A screen's real length in pixels, from its logical one, which the system rounds (2560 pixels at 150 % are 1706.67,
 * given as 1706 or 1707). A screen is pictured at the size asked for: one pixel off would resample it all, and blur it.
 */
export function pixelLength(logical: number, scale: number): number {
  const near = logical * scale;
  if (Number.isInteger(scale)) return Math.round(near);
  let best = Math.round(near);
  let rank = [-1, -1, -Infinity];
  for (let n = Math.floor((logical - 1) * scale) + 1; n < (logical + 1) * scale; n++) {
    const r = [LENGTHS.has(n) ? 1 : 0, evenness(n), -Math.abs(n - near)];
    const differs = r.findIndex((v, i) => v !== rank[i]);
    if (differs >= 0 && r[differs] > rank[differs]) [best, rank] = [n, r];
  }
  return best;
}

export const pixelSize = (s: ScreenLike): Size => ({ width: pixelLength(s.bounds.width, s.scaleFactor), height: pixelLength(s.bounds.height, s.scaleFactor) });

/** The sizes to picture the screens at, each once: every screen of one call is fitted to the same size. */
export function captureSizes(screens: ScreenLike[]): Size[] {
  const sizes = screens.map(pixelSize);
  return sizes.filter((a, i) => sizes.findIndex((b) => b.width === a.width && b.height === a.height) === i);
}

/**
 * The picture of a screen among those the system gives: the one that names it, else (some systems name none) the one at
 * its place in the list, when there are as many pictures as screens. Never a guess: null rather than another screen.
 */
export function sourceOf<T extends { display_id: string }>(screen: ScreenLike, screens: ScreenLike[], sources: T[]): T | null {
  const named = sources.find((s) => s.display_id === String(screen.id));
  if (named) return named;
  if (sources.length !== screens.length || sources.some((s) => s.display_id)) return null;
  return sources[screens.findIndex((s) => s.id === screen.id)] ?? null;
}

const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);

/** The zone between two points, cut to the window: a drag that goes on over another screen stops at the edge. */
export function dragBox(from: At, to: At, view: Size): Box {
  const [x1, x2] = [clamp(from.x, view.width), clamp(to.x, view.width)];
  const [y1, y2] = [clamp(from.y, view.height), clamp(to.y, view.height)];
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

/** A simple click, hand tremor included: it asks for the whole screen. */
export const isClick = (from: At, to: At): boolean => Math.abs(to.x - from.x) < CLICK && Math.abs(to.y - from.y) < CLICK;

const isLength = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A zone as the selection window sends it; anything else is refused. */
export const isBox = (v: unknown): v is Box => {
  const b = (v ?? {}) as Partial<Record<keyof Box, unknown>>;
  return isLength(b.x) && isLength(b.y) && isLength(b.width) && isLength(b.height) && b.width >= 0 && b.height >= 0;
};

/**
 * The zone in the picture's own whole pixels, kept inside it; null when none of it is on the picture. `view`: the size of
 * the window the zone was drawn in.
 */
export function toPixels(zone: Box, view: Size, picture: Size): Box | null {
  if (!(view.width > 0 && view.height > 0 && picture.width > 0 && picture.height > 0)) return null;
  const edge = (v: number, shown: number, real: number) => clamp(Math.round((v * real) / shown), real);
  if (zone.x >= view.width || zone.y >= view.height || zone.x + zone.width <= 0 || zone.y + zone.height <= 0) return null;
  const left = Math.min(edge(zone.x, view.width, picture.width), picture.width - 1);
  const top = Math.min(edge(zone.y, view.height, picture.height), picture.height - 1);
  // A zone thinner than a pixel still holds one.
  const right = Math.max(edge(zone.x + zone.width, view.width, picture.width), left + 1);
  const bottom = Math.max(edge(zone.y + zone.height, view.height, picture.height), top + 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * A picture with nothing on it: a game in exclusive full screen keeps the screen for itself, and the system gives black.
 * `data`: 4 bytes a pixel. Some of them only, never in columns, and any light one ends it: a dark desktop is a picture.
 */
export function isBlank(data: Uint8Array): boolean {
  const step = Math.max(1, Math.floor(data.length / 4 / 50_000)) * 4 + 4;
  for (let i = 0; i + 2 < data.length; i += step) if (data[i] > 2 || data[i + 1] > 2 || data[i + 2] > 2) return false;
  return true;
}
