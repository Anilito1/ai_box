// The sketch window's pure part: what was drawn (a list of operations, undone and redone), the curve through a freehand
// stroke, an arrow's head and the box the export is cropped to. The canvas work is in sketch.ts.

export type Point = { x: number; y: number };
export type Tool = 'pen' | 'eraser' | 'arrow' | 'rect' | 'ellipse';
export type Rect = { x: number; y: number; w: number; h: number };

export type Op =
  | { kind: 'stroke'; tool: 'pen' | 'eraser'; color: string; width: number; points: Point[] }
  | { kind: 'shape'; tool: 'arrow' | 'rect' | 'ellipse'; color: string; width: number; from: Point; to: Point }
  | { kind: 'image'; image: CanvasImageSource; rect: Rect }
  | { kind: 'clear' };

/** Operations kept, the last ones undone (lost at the next new one). */
export class History {
  private done: Op[] = [];
  private undone: Op[] = [];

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

  /** What shows: the operations since the last "clear all". */
  visible(): Op[] {
    const from = this.done.map((o) => o.kind).lastIndexOf('clear');
    return this.done.slice(from + 1);
  }

  /** Something drawn or pasted shows (an eraser alone draws nothing). */
  get hasContent(): boolean {
    return this.visible().some((o) => o.kind !== 'stroke' || o.tool !== 'eraser');
  }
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

/** The smallest box holding them all, or null for none. */
export function union(rects: (Rect | null)[]): Rect | null {
  const list = rects.filter((r): r is Rect => r !== null && r.w > 0 && r.h > 0);
  if (list.length === 0) return null;
  const x = Math.min(...list.map((r) => r.x));
  const y = Math.min(...list.map((r) => r.y));
  return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y };
}

/** The content with a margin around it, kept inside the canvas, in whole pixels. */
export function cropBox(content: Rect, margin: number, width: number, height: number): Rect {
  const x = Math.max(0, Math.floor(content.x - margin));
  const y = Math.max(0, Math.floor(content.y - margin));
  const right = Math.min(width, Math.ceil(content.x + content.w + margin));
  const bottom = Math.min(height, Math.ceil(content.y + content.h + margin));
  return { x, y, w: right - x, h: bottom - y };
}

/** Where a pasted picture goes: centred, shrunk to fit the canvas, never enlarged. */
export function fitImage(width: number, height: number, canvasW: number, canvasH: number): Rect {
  const scale = Math.min(1, canvasW / width, canvasH / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (canvasW - w) / 2, y: (canvasH - h) / 2, w, h };
}
