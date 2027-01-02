// The sketch window's pure part: what was drawn (a list of operations, undone and redone), the curve through a freehand
// stroke, an arrow's head, the size a page shows at and the box the export is cropped to. The canvas work is in
// sketch.ts. Points and widths are in the page's own pixels (a screenshot's pixels), whatever size it shows at.

export type Point = { x: number; y: number };
export type Tool = 'pen' | 'eraser' | 'arrow' | 'rect' | 'ellipse' | 'text';
export type Rect = { x: number; y: number; w: number; h: number };

export type Op =
  | { kind: 'stroke'; tool: 'pen' | 'eraser'; color: string; width: number; points: Point[] }
  | { kind: 'shape'; tool: 'arrow' | 'rect' | 'ellipse'; color: string; width: number; from: Point; to: Point }
  /** Words written on the page, cut into lines; `at`: the top left of the first one, `size`: the letters' height. */
  | { kind: 'text'; color: string; size: number; at: Point; lines: string[] }
  /** A new page, white or a screenshot, of that size: what was drawn before it is gone. */
  | { kind: 'page'; image: CanvasImageSource | null; w: number; h: number }
  /** The ink goes, the page stays. */
  | { kind: 'clear' };
export type Page = Extract<Op, { kind: 'page' }>;

/** Operations kept, the last ones undone (lost at the next new one). `base`: the page to start on, which nothing undoes. */
export class History {
  private done: Op[] = [];
  private undone: Op[] = [];

  constructor(private readonly base: Page | null = null) {}

  push(op: Op): void {
    this.done.push(op);
    this.undone = [];
  }

  undo(): boolean {
    const op = this.done.pop();
    if (op) this.undone.push(op);
    return op !== undefined;
  }

  redo(): boolean {
    const op = this.undone.pop();
    if (op) this.done.push(op);
    return op !== undefined;
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** The page drawn on, null for the first white one when there is no base. */
  page(): Page | null {
    for (let i = this.done.length - 1; i >= 0; i--) {
      const op = this.done[i];
      if (op.kind === 'page') return op;
    }
    return this.base;
  }

  /** The ink that shows: the strokes and shapes since the last page or "clear all". */
  visible(): Op[] {
    const from = this.done.map((o) => o.kind === 'clear' || o.kind === 'page').lastIndexOf(true);
    return this.done.slice(from + 1);
  }

  /** A screenshot or something drawn shows (an eraser alone draws nothing). */
  get hasContent(): boolean {
    return !!this.page()?.image || this.visible().some((o) => o.kind !== 'stroke' || o.tool !== 'eraser');
  }
}

/** The height of a line of text, for letters of `size`. */
export const lineHeight = (size: number) => size * 1.25;

/**
 * Where words clicked at `p` start and the width they may take: on the page whatever the place clicked, with room for a
 * line of a few letters (all the page is allowed, on one too small for that).
 */
export function textPlace(p: Point, size: number, page: { w: number; h: number }): { at: Point; room: number } {
  const x = Math.max(0, Math.min(p.x, page.w - size * 5));
  const y = Math.max(0, Math.min(p.y, page.h - lineHeight(size)));
  return { at: { x, y }, room: page.w - x };
}

/** Words cut into lines no wider than `room`: between words, inside one only when it is too long on its own. */
export function wrapText(text: string, room: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const typed of text.replace(/\r\n?/g, '\n').trimEnd().split('\n')) {
    let line = '';
    for (const part of typed.match(/\s+|\S+/g) ?? []) {
      if (measure(line + part) <= room) {
        line += part;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!part.trim()) continue; // The space the line was cut at.
      for (const letter of part) {
        if (line && measure(line + letter) > room) {
          lines.push(line);
          line = '';
        }
        line += letter;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** The edge drawn around letters of this colour ("#rrggbb"), dark or light, so that they read on any screenshot. */
export function haloOf(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#1d1d1f' : '#ffffff';
}

/** A point far enough from the last one to add to a stroke (closer ones only add noise to the curve). */
export const farEnough = (last: Point | undefined, p: Point, min = 1) => !last || Math.hypot(p.x - last.x, p.y - last.y) >= min;

/**
 * The smooth curve through a stroke's points: quadratic segments from midpoint to midpoint, each bent by the point
 * between them, so the line passes near every point without the corners of a polyline.
 */
export function strokePath(points: Point[]): { start: Point; quads: { c: Point; to: Point }[]; end: Point } | null {
  if (points.length === 0) return null;
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const start = points[0];
  const end = points[points.length - 1];
  const quads: { c: Point; to: Point }[] = [];
  for (let i = 1; i < points.length - 1; i++) quads.push({ c: points[i], to: mid(points[i], points[i + 1]) });
  return { start, quads, end };
}

/** The two back corners of an arrow's head at `to`, its size growing with the line's width. */
export function arrowHead(from: Point, to: Point, width: number): [Point, Point] {
  const len = Math.max(10, width * 4);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  const corner = (a: number): Point => ({ x: to.x - len * Math.cos(a), y: to.y - len * Math.sin(a) });
  return [corner(angle - spread), corner(angle + spread)];
}

/** The box of the pixels that are not fully transparent, or null when there are none. */
export function alphaBounds(data: Uint8ClampedArray, width: number, height: number): Rect | null {
  let top = -1;
  for (let y = 0; y < height && top < 0; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) top = y;
  if (top < 0) return null;
  let bottom = top;
  for (let y = height - 1; y > top; y--) {
    let hit = false;
    for (let x = 0; x < width && !hit; x++) hit = data[(y * width + x) * 4 + 3] > 0;
    if (hit) {
      bottom = y;
      break;
    }
  }
  let left = width;
  let right = 0;
  for (let y = top; y <= bottom; y++) {
    const row = y * width * 4;
    for (let x = 0; x < left; x++) if (data[row + x * 4 + 3]) left = x;
    for (let x = width - 1; x > right; x--) if (data[row + x * 4 + 3]) right = x;
  }
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** The content with a margin around it, kept inside the canvas, in whole pixels. */
export function cropBox(content: Rect, margin: number, width: number, height: number): Rect {
  const x = Math.max(0, Math.floor(content.x - margin));
  const y = Math.max(0, Math.floor(content.y - margin));
  const right = Math.min(width, Math.ceil(content.x + content.w + margin));
  const bottom = Math.min(height, Math.ceil(content.y + content.h + margin));
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * The size, in CSS pixels, a page of `w` x `h` pixels shows at: its own size on a screen of `dpr` pixels per CSS pixel,
 * shrunk to fit the box, never enlarged (a screenshot stays sharp), and how many page pixels one CSS pixel covers.
 */
export function fitPage(w: number, h: number, dpr: number, maxW: number, maxH: number): { w: number; h: number; scale: number } {
  const shown = Math.max(1, Math.round(Math.min(w / dpr, maxW, (maxH * w) / h)));
  const scale = w / shown;
  return { w: shown, h: Math.max(1, Math.round(h / scale)), scale };
}
