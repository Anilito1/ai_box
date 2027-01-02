import { h, icon, ICONS } from './dom';
import { PLATFORM, t } from './i18n';
import type { CaptureError, CaptureResult, SketchClip, SketchPicture } from '../shared/types';
import { alphaBounds, arrowHead, cropBox, farEnough, fitPage, haloOf, History, lineHeight, strokePath, textPlace, wrapText, type Op, type Page, type Point, type Tool } from './sketchModel';
import { notePress } from './track';

// The sketch window: the user draws with the mouse, then the picture joins the draft like a pasted image. Three layers:
// the page (white, or a screenshot, which the eraser leaves alone), the ink committed so far (kept in an offscreen
// canvas, rebuilt only on undo, redo or clear) and the shown ink, redrawn once per frame while a line is drawn: the
// cache, then the line in progress. The pointer only adds points; nothing else runs per point.
// A screenshot is drawn on at its own size: the canvas takes its shape, shrunk to fit, and the operations are kept in
// its pixels, so the attached picture is the screenshot at full size with the drawing on it.
//
// The same window opens on a capture of the screen (capture.ts): the capture is then the page it starts on, and the
// message, the session it goes to and the Send button come below.

const COLORS = [
  ['black', '#1d1d1f'],
  ['red', '#e5484d'],
  ['blue', '#2f6fe4'],
  ['green', '#2b9a4a'],
  ['orange', '#f08a24'],
  ['purple', '#8e4ec6'],
  ['yellow', '#f5c518'],
  ['white', '#ffffff'],
] as const;
const SIZES = [
  ['thin', 2],
  ['medium', 4],
  ['thick', 8],
] as const;
/** The eraser is this many times wider than the pencil at the same thickness. */
const ERASER_SCALE = 4;
/** White space kept around the drawing in the picture, in CSS pixels. */
const MARGIN = 24;
/** A shape dragged less than this is a slip, not a shape. */
const MIN_SHAPE = 3;

const TOOLS: [Tool, string, string][] = [
  ['pen', 'p', 'M10.5 3l2.5 2.5l-7 7H3.5V10zM9 4.5l2.5 2.5'],
  ['eraser', 'e', 'M9.2 2.9l3.9 3.9-6 6H4.4l-1.6-1.6a1.1 1.1 0 0 1 0-1.6zM5.8 6.3l3.9 3.9M7.6 12.8h5.9'],
  ['arrow', 'a', 'M3.5 12.5l8.5-8.5M6.5 3.5h6v6'],
  ['rect', 'r', 'M2.5 4h11v8h-11z'],
  ['ellipse', 'o', 'M8 3.5c3 0 5.5 2 5.5 4.5S11 12.5 8 12.5 2.5 10.5 2.5 8 5 3.5 8 3.5z'],
  ['text', 't', 'M3.5 5V3.5h9V5M8 3.5v9M6.5 12.5h3'],
];
/** The letters' height, in CSS pixels, at each thickness. */
const LETTERS: Record<number, number> = { 2: 14, 4: 20, 8: 32 };
const REDO = 'M10.5 3.5l3 3-3 3M13.5 6.5h-7a3.5 3.5 0 0 0 0 7H9';
const CLIP = 'M5.5 3H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1.5M6 2h4v2H6zM5.5 11.5l2-2.5 1.5 1.5 1-1 1.5 2';
const BLANK = 'M4 2.5h5.5l3 3v8h-8.5zM9.5 2.5v3h3';
/** How often the clipboard is looked at while the window is open, for the new screenshot mark. */
const CLIP_EVERY = 2000;
const TRASH = 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5';

/** The last choices: the next sketch starts with them. */
const sketchPick: { tool: Tool; color: string; size: number } = { tool: 'pen', color: COLORS[0][1], size: SIZES[1][1] };
/** Those on a capture are its own: red shows on any application, and black ink may suit the next sketch. */
const capturePick: typeof sketchPick = { ...sketchPick, color: COLORS[1][1] };

/** One window at a time. */
let open = false;
export const sketchOpen = () => open;
/** The open window takes a capture as its page. */
let takeCapture: ((pic: SketchPicture) => void) | null = null;

/** A capture of the screen, drawn on then sent. */
export interface CaptureEdit {
  /** Its page; the window closes it. */
  image: ImageBitmap;
  /** Under the picture: the message and the session it goes to. */
  rows: HTMLElement;
  message: HTMLTextAreaElement;
  /**
   * Sends the picture with the message, or puts both in the session's draft; a sentence when it could not, and the window
   * stays. `closed`: the user closed it meanwhile, nothing may leave nor join a draft.
   */
  send(file: File, closed: () => boolean): Promise<string | null>;
  attach(file: File, closed: () => boolean): Promise<string | null>;
}

/** Gives a capture to the window already open; false when there is none. */
export function captureInSketch(pic: SketchPicture): boolean {
  takeCapture?.(pic);
  return takeCapture !== null;
}

/** Why a capture gave no picture, in a line; '' when there is nothing to say (the user cancelled it). */
export const captureErrorText = (error: CaptureError): string => (error === 'cancelled' || error === 'busy' ? '' : t(`capture.error.${error}`));

/** Letters of `size` pixels in the app's own font. */
const letters = (size: number) => `600 ${size}px ${getComputedStyle(document.body).fontFamily}`;

function drawOp(ctx: CanvasRenderingContext2D, op: Op): void {
  if (op.kind === 'page' || op.kind === 'clear') return;
  ctx.save();
  ctx.globalCompositeOperation = op.kind === 'stroke' && op.tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = ctx.fillStyle = op.kind === 'stroke' && op.tool === 'eraser' ? '#000' : op.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (op.kind === 'text') {
    ctx.font = letters(op.size);
    ctx.lineWidth = op.size / 6;
    ctx.strokeStyle = haloOf(op.color);
    // Where the field the words were typed in put them: each line's letters in the middle of its height.
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText('x');
    const base = op.at.y + (lineHeight(op.size) - up - down) / 2 + up;
    op.lines.forEach((line, i) => ctx.strokeText(line, op.at.x, base + i * lineHeight(op.size)));
    op.lines.forEach((line, i) => ctx.fillText(line, op.at.x, base + i * lineHeight(op.size)));
    ctx.restore();
    return;
  }
  ctx.lineWidth = op.width;
  ctx.beginPath();
  if (op.kind === 'stroke') {
    const path = strokePath(op.points);
    if (path && op.points.length === 1) {
      ctx.arc(path.start.x, path.start.y, op.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (path) {
      ctx.moveTo(path.start.x, path.start.y);
      for (const q of path.quads) ctx.quadraticCurveTo(q.c.x, q.c.y, q.to.x, q.to.y);
      ctx.lineTo(path.end.x, path.end.y);
      ctx.stroke();
    }
  } else if (op.tool === 'arrow') {
    const [a, b] = arrowHead(op.from, op.to, op.width);
    // The line stops at the head's base: its round end would show past the tip.
    ctx.moveTo(op.from.x, op.from.y);
    ctx.lineTo((a.x + b.x) / 2, (a.y + b.y) / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(op.to.x, op.to.y);
    ctx.lineTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (op.tool === 'rect') {
    ctx.strokeRect(Math.min(op.from.x, op.to.x), Math.min(op.from.y, op.to.y), Math.abs(op.to.x - op.from.x), Math.abs(op.to.y - op.from.y));
  } else {
    const rx = Math.abs(op.to.x - op.from.x) / 2;
    const ry = Math.abs(op.to.y - op.from.y) / 2;
    ctx.ellipse((op.from.x + op.to.x) / 2, (op.from.y + op.to.y) / 2, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function toolButton(path: string, label: string): HTMLButtonElement {
  const btn = h('button', 'sketch-tool');
  btn.type = 'button';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.append(icon(path));
  return btn;
}

function group(label: string, ...items: HTMLElement[]): HTMLDivElement {
  const g = h('div', 'sketch-group');
  g.setAttribute('role', 'group');
  g.setAttribute('aria-label', label);
  g.append(...items);
  return g;
}

/**
 * Opens the window, on a white page or on a capture. `to`: who gets the PNG when the user attaches it (a sentence when
 * it is refused, and the window stays), or the capture and where it goes. False when the window is open already.
 */
export function openSketch(to: ((file: File, closed: () => boolean) => Promise<string | null>) | CaptureEdit): boolean {
  if (open) return false;
  open = true;
  const capture = typeof to === 'function' ? null : to;
  const pick = capture ? capturePick : sketchPick;
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const mod = PLATFORM === 'darwin' ? '⌘' : 'Ctrl';
  const dpr = window.devicePixelRatio || 1;
  /** What is not the page: the margins, the tools, the buttons, and below a capture its message and its session. */
  const around = capture ? 318 : 208;
  /** The room for the page in the app's window as it is now. A screenshot may use all of it. */
  const room = () => ({ w: Math.max(240, window.innerWidth - 112), h: Math.max(160, window.innerHeight - around) });
  const first = room();
  /** The white page: the window's canvas, in screen pixels. */
  const white: Page = { kind: 'page', image: null, w: Math.round(Math.min(720, first.w) * dpr), h: Math.round(Math.min(440, first.h) * dpr) };
  const history = new History(capture ? { kind: 'page', image: capture.image, w: capture.image.width, h: capture.image.height } : null);
  const page = () => history.page() ?? white;
  /** How the page shows: its size in CSS pixels and how many page pixels one covers. */
  let view = { w: 0, h: 0, scale: 1 };
  let laidOut: Page | null = null;
  let clip: SketchClip = 'none';
  const bitmaps: ImageBitmap[] = capture ? [capture.image] : [];
  let current: Op | null = null;
  /** Words being typed on the page: the field, and where it stands. */
  let typed: { box: HTMLTextAreaElement; at: Point; room: number } | null = null;
  /** The last change was in the message, not on the page: Ctrl+Z is the field's. */
  let wrote = false;
  /** The picture is being made and handed over. */
  let sending = false;
  let frame = 0;
  /** This window went (a paste or an export that ends later must not touch the next one). */
  let closed = false;

  const overlay = h('div', 'notes-overlay sketch-overlay');
  overlay.dataset.view = 'sketch';
  const card = h('div', 'notes-card sketch-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', t(capture ? 'capture.title' : 'sketch.title'));
  // The window holds the focus, or a capture's message, so Enter attaches or sends; a mouse click on a tool leaves it there.
  card.tabIndex = -1;
  card.addEventListener('mousedown', (e) => {
    if (e.target instanceof Element && (capture ? !e.target.closest('textarea, select, label') : e.target.closest('button'))) e.preventDefault();
  });

  const toolBtns = new Map<Tool, HTMLButtonElement>();
  // A letter alone is typed in the message: there, the tools' letters go with Alt.
  const toolLabel = (tool: Tool) => t(`sketch.${tool}`).replace(/\((\w)\)$/, capture ? `(${PLATFORM === 'darwin' ? '⌥' : 'Alt+'}$1)` : '($1)');
  for (const [tool, , path] of TOOLS) toolBtns.set(tool, toolButton(path, toolLabel(tool)));
  toolBtns.get('text')!.dataset.track = 'capture.tool-text';
  const colorBtns = COLORS.map(([name, color]) => {
    const btn = h('button', 'sketch-swatch');
    btn.type = 'button';
    btn.title = t(`sketch.color.${name}`);
    btn.setAttribute('aria-label', btn.title);
    btn.style.setProperty('--swatch', color);
    btn.dataset.color = color;
    return btn;
  });
  const sizeBtns = SIZES.map(([name, size]) => {
    const btn = toolButton('', t(`sketch.size.${name}`));
    btn.classList.add('sketch-size');
    const dot = h('span', 'sketch-dot');
    dot.style.setProperty('--dot', `${3 + size}px`);
    btn.replaceChildren(dot);
    btn.dataset.size = String(size);
    return btn;
  });
  const clipBtn = toolButton(CLIP, t('sketch.paste', { mod }));
  const clipMark = h('span', 'sketch-mark');
  clipMark.hidden = true;
  clipBtn.classList.add('sketch-clip');
  clipBtn.append(clipMark);
  const areaBtn = toolButton(ICONS.capture, t(capture ? 'capture.retake' : 'sketch.capture'));
  areaBtn.dataset.track = capture ? 'capture.retake' : 'capture.sketch';
  areaBtn.hidden = true;
  const blankBtn = toolButton(BLANK, t('sketch.blank'));
  const undoBtn = toolButton(ICONS.undo, t('sketch.undo', { mod }));
  const redoBtn = toolButton(REDO, t('sketch.redo', { mod }));
  const clearBtn = toolButton(TRASH, t('sketch.clear'));
  clipBtn.hidden = blankBtn.hidden = !!capture;
  const bar = h('div', 'sketch-bar');
  bar.append(
    group(t('sketch.background'), clipBtn, areaBtn, blankBtn),
    h('span', 'sketch-sep'),
    group(t('sketch.tools'), ...toolBtns.values()),
    h('span', 'sketch-sep'),
    group(t('sketch.colors'), ...colorBtns),
    h('span', 'sketch-sep'),
    group(t('sketch.sizes'), ...sizeBtns),
    h('span', 'spacer'),
    group(t('sketch.title'), undoBtn, redoBtn, clearBtn),
  );

  const stage = h('div', 'sketch-stage');
  const layer = (shown: boolean) => {
    const c = h('canvas');
    if (shown) stage.append(c);
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('canvas');
    return { c, ctx };
  };
  const bg = layer(true);
  const ink = layer(true);
  const cache = layer(false);
  ink.c.setAttribute('role', 'img');
  ink.c.setAttribute('aria-label', t('sketch.canvas'));
  const eraserRing = h('div', 'sketch-eraser');
  eraserRing.hidden = true;
  stage.append(eraserRing);

  const help = t(capture ? 'capture.keys' : 'sketch.hint', { mod });
  const hint = h('span', 'sketch-hint', help);
  hint.setAttribute('aria-live', 'polite');
  const cancel = h('button', 'btn ghost', t('sketch.cancel'));
  cancel.type = 'button';
  cancel.title = `${t('sketch.cancel')} (Esc)`;
  const attachBtn = h('button', capture ? 'btn' : 'btn primary', t(capture ? 'capture.attach' : 'sketch.attach'));
  attachBtn.type = 'button';
  attachBtn.title = capture ? t('capture.attachTitle') : `${t('sketch.attach')} (↵)`;
  const sendBtn = h('button', 'btn primary', t('capture.send'));
  sendBtn.type = 'button';
  sendBtn.title = `${t('capture.send')} (↵)`;
  /** What Enter does. */
  const primary = capture ? sendBtn : attachBtn;
  const foot = h('div', 'notes-foot sketch-foot');
  foot.append(hint, cancel, attachBtn);
  card.append(bar, stage, foot);
  if (capture) {
    cancel.dataset.track = 'capture.cancel';
    attachBtn.dataset.track = 'capture.attach';
    sendBtn.dataset.track = 'capture.send';
    foot.append(sendBtn);
    foot.before(capture.rows);
  }
  overlay.append(card);

  const wipe = (ctx: CanvasRenderingContext2D) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.restore();
  };
  /** The shown ink: what is committed, then the line being drawn. */
  const present = () => {
    wipe(ink.ctx);
    ink.ctx.save();
    ink.ctx.setTransform(1, 0, 0, 1, 0, 0);
    ink.ctx.drawImage(cache.c, 0, 0);
    ink.ctx.restore();
    if (current) drawOp(ink.ctx, current);
  };
  const schedule = () => {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        present();
      });
    }
  };
  const fitted = (p: Page) => {
    const max = room();
    return fitPage(p.w, p.h, dpr, max.w, max.h);
  };
  /** The canvases take the page's shape, shrunk to fit; they draw in its pixels. */
  const layout = (p: Page) => {
    laidOut = p;
    view = fitted(p);
    stage.style.width = `${view.w}px`;
    stage.style.height = `${view.h}px`;
    for (const { c, ctx } of [bg, ink, cache]) {
      c.width = Math.round(view.w * dpr);
      c.height = Math.round(view.h * dpr);
      c.style.width = `${view.w}px`;
      c.style.height = `${view.h}px`;
      ctx.setTransform(dpr / view.scale, 0, 0, dpr / view.scale, 0, 0);
      ctx.imageSmoothingQuality = 'high';
    }
  };
  /** Every layer from the operations shown (after an undo, a redo, a clear or a new page). */
  const rebuild = () => {
    const p = page();
    if (p !== laidOut) layout(p);
    bg.ctx.fillStyle = '#ffffff';
    bg.ctx.fillRect(0, 0, p.w, p.h);
    if (p.image) bg.ctx.drawImage(p.image, 0, 0, p.w, p.h);
    wipe(cache.ctx);
    for (const op of history.visible()) drawOp(cache.ctx, op);
    present();
    sync();
  };
  const sync = () => {
    for (const [tool, btn] of toolBtns) btn.setAttribute('aria-pressed', String(tool === pick.tool));
    for (const btn of colorBtns) btn.setAttribute('aria-pressed', String(btn.dataset.color === pick.color));
    for (const btn of sizeBtns) btn.setAttribute('aria-pressed', String(Number(btn.dataset.size) === pick.size));
    stage.classList.toggle('erasing', pick.tool === 'eraser');
    stage.classList.toggle('writing', pick.tool === 'text');
    const r = pick.size * ERASER_SCALE;
    eraserRing.style.width = eraserRing.style.height = `${r}px`;
    undoBtn.disabled = !history.canUndo;
    redoBtn.disabled = !history.canRedo;
    clearBtn.disabled = history.visible().length === 0;
    blankBtn.disabled = !page().image;
    attachBtn.disabled = sendBtn.disabled = sending || (!history.hasContent && !typed?.box.value.trim());
  };
  const syncClip = () => {
    clipMark.hidden = clip !== 'fresh';
    clipBtn.title = t(clip === 'fresh' ? 'sketch.pasteNew' : 'sketch.paste', { mod });
    clipBtn.setAttribute('aria-label', clipBtn.title);
  };
  const note = (text = '', error = text !== '') => {
    hint.textContent = hint.title = text || help;
    hint.classList.toggle('error', error);
  };
  const push = (op: Op) => {
    history.push(op);
    wrote = false;
  };

  // ---------- drawing ----------
  let box: DOMRect | null = null;
  const at = (e: PointerEvent): Point => {
    const b = box ?? ink.c.getBoundingClientRect();
    return { x: (e.clientX - b.left) * view.scale, y: (e.clientY - b.top) * view.scale };
  };
  const moveRing = (e: PointerEvent) => {
    if (pick.tool !== 'eraser') return;
    const p = at(e);
    const r = (pick.size * ERASER_SCALE) / 2;
    eraserRing.style.transform = `translate(${p.x / view.scale - r}px, ${p.y / view.scale - r}px)`;
  };
  ink.c.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || current) return;
    e.preventDefault();
    // Words being typed: a click beside them only ends them.
    if (typed) return void endText(true);
    try {
      ink.c.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the page made up (a test) cannot be captured; the line is drawn all the same.
    }
    if (pick.tool === 'text') return void (writing = true);
    box = ink.c.getBoundingClientRect();
    const p = at(e);
    const { color } = pick;
    const tool = pick.tool as Exclude<Tool, 'text'>;
    // A line looks as thick on a big screenshot shown small as on the white page.
    const size = pick.size * view.scale;
    current =
      tool === 'pen' || tool === 'eraser'
        ? { kind: 'stroke', tool, color, width: tool === 'eraser' ? size * ERASER_SCALE : size, points: [p] }
        : { kind: 'shape', tool, color, width: size, from: p, to: p };
    schedule();
  });
  ink.c.addEventListener('pointermove', (e) => {
    moveRing(e);
    if (!current) return;
    // The points the screen grouped between two frames: a quick stroke keeps its curve.
    const events = e.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e]) {
      const p = at(ev);
      if (current.kind === 'stroke') {
        if (farEnough(current.points[current.points.length - 1], p, view.scale)) current.points.push(p);
      } else if (current.kind === 'shape') current.to = p;
    }
    schedule();
  });
  const finish = () => {
    const op = current;
    current = null;
    box = null;
    if (!op) return;
    const slip = op.kind === 'shape' && Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y) < MIN_SHAPE * view.scale;
    if (!slip) {
      push(op);
      drawOp(cache.ctx, op);
      note();
    }
    cancelAnimationFrame(frame);
    frame = 0;
    present();
    sync();
  };
  // ---------- words ----------
  /** The button went down with the text tool: the field opens when it comes up, which no longer moves the focus. */
  let writing = false;
  const letterSize = () => LETTERS[pick.size] * view.scale;
  const styleText = () => {
    if (!typed) return;
    const { box: field, at: p, room } = typed;
    field.style.left = `${p.x / view.scale}px`;
    field.style.top = `${p.y / view.scale}px`;
    field.style.maxWidth = `${room / view.scale}px`;
    field.style.font = letters(LETTERS[pick.size]);
    field.style.lineHeight = String(lineHeight(1));
    field.style.color = pick.color;
    field.style.setProperty('--halo', haloOf(pick.color));
  };
  /** The app's window changed size: so does the page shown, or the buttons below it would be pushed out of sight. */
  const refit = () => {
    box = null;
    const { w, h: height } = fitted(page());
    if (w === view.w && height === view.h) return;
    laidOut = null;
    rebuild();
    if (typed) Object.assign(typed, textPlace(typed.at, letterSize(), page()));
    styleText();
  };
  const startText = (p: Point) => {
    const field = h('textarea', 'sketch-text');
    field.rows = 1;
    field.spellcheck = false;
    field.setAttribute('aria-label', t('sketch.textField'));
    typed = { box: field, ...textPlace(p, letterSize(), page()) };
    styleText();
    stage.append(field);
    field.addEventListener('input', sync);
    field.addEventListener('blur', () => typed?.box === field && endText(true, false));
    field.focus();
    note(t('sketch.textHint'), false);
  };
  /** The words join the page, or go (`keep` false). `refocus`: unless the focus went elsewhere on its own. */
  const endText = (keep: boolean, refocus = true) => {
    if (!typed) return;
    const { box: field, at: p, room } = typed;
    typed = null;
    field.remove();
    if (refocus) home();
    if (keep && field.value.trim()) {
      const size = letterSize();
      cache.ctx.save();
      cache.ctx.font = letters(size);
      const lines = wrapText(field.value, room, (s) => cache.ctx.measureText(s).width);
      cache.ctx.restore();
      const op: Op = { kind: 'text', color: pick.color, size, at: p, lines };
      push(op);
      drawOp(cache.ctx, op);
      present();
    }
    note();
    sync();
  };
  /** Where the focus stays: the message of a capture, else the window. */
  const home = () => (capture?.message ?? card).focus();

  ink.c.addEventListener('pointerup', (e) => {
    if (writing) {
      writing = false;
      box = null;
      return startText(at(e));
    }
    finish();
  });
  ink.c.addEventListener('pointercancel', () => {
    writing = false;
    finish();
  });
  ink.c.addEventListener('lostpointercapture', finish);
  ink.c.addEventListener('pointerenter', (e) => {
    eraserRing.hidden = false;
    moveRing(e);
  });
  ink.c.addEventListener('pointerleave', () => (eraserRing.hidden = true));

  // ---------- controls ----------
  const choose = (change: Partial<typeof pick>) => {
    // Another tool ends the words being typed; a colour or a thickness changes them.
    if (change.tool && change.tool !== 'text') endText(true);
    Object.assign(pick, change);
    if (typed) Object.assign(typed, textPlace(typed.at, letterSize(), page()));
    styleText();
    sync();
  };
  for (const [tool, btn] of toolBtns) btn.addEventListener('click', () => choose({ tool }));
  for (const btn of colorBtns) btn.addEventListener('click', () => choose({ color: btn.dataset.color, tool: pick.tool === 'eraser' ? 'pen' : pick.tool }));
  for (const btn of sizeBtns) btn.addEventListener('click', () => choose({ size: Number(btn.dataset.size) }));
  const undo = () => {
    endText(true);
    if (current === null && history.undo()) rebuild();
  };
  const redo = () => {
    endText(true);
    if (current === null && history.redo()) rebuild();
  };
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  clearBtn.addEventListener('click', () => {
    endText(true);
    if (history.visible().length === 0) return;
    push({ kind: 'clear' });
    rebuild();
  });
  blankBtn.addEventListener('click', () => {
    endText(true);
    if (!page().image || current) return;
    push(white);
    rebuild();
  });

  // ---------- screenshots ----------
  let pastedAt = 0;
  /** A screenshot on its way to the page: no other one starts meanwhile. */
  let loading = false;
  /** Clipboard reads so far: a look started before the last one is out of date. */
  let reads = 0;
  /** A screenshot becomes the page (undone like a stroke). Never in the middle of a line. */
  const addImage = async (pic: Blob | SketchPicture) => {
    loading = true;
    try {
      const bitmap = await createImageBitmap(pic instanceof Blob ? pic : new Blob([pic.bytes as Uint8Array<ArrayBuffer>], { type: pic.type }));
      if (closed) return bitmap.close();
      bitmaps.push(bitmap);
      finish();
      endText(true);
      push({ kind: 'page', image: bitmap, w: bitmap.width, h: bitmap.height });
      rebuild();
      note();
      if (!(pic instanceof Blob) && pic.hash) {
        window.hub.sketchTaken(pic.hash);
        reads++;
        clip = 'used';
        syncClip();
      }
    } catch {
      note(t(capture ? 'capture.error.failed' : 'sketch.pasteFailed'));
    } finally {
      loading = false;
    }
  };
  let peeking = false;
  /** The mark on the clipboard button: a screenshot not taken yet. The clipboard is only readable with the focus. */
  const peek = async () => {
    if (peeking || closed || !document.hasFocus()) return;
    peeking = true;
    const n = reads;
    const state = await window.hub.sketchPeek().catch((): SketchClip => 'none');
    peeking = false;
    if (closed || n !== reads) return;
    clip = state;
    syncClip();
  };
  const readClipboard = async () => {
    reads++;
    const pic = await window.hub.sketchTake(false).catch(() => null);
    if (closed) return;
    if (pic) await addImage(pic);
    else note(t('sketch.pasteFailed'));
  };
  let capturing = false;
  const busy = () => current !== null || loading || capturing;
  const paste = () => {
    if (busy() || Date.now() - pastedAt < 500) return;
    pastedAt = Date.now();
    void readClipboard();
  };
  // A Mac's Edit menu pastes on Cmd+V (a copied picture file too); the other systems only see the key, read below.
  const onPaste = (e: ClipboardEvent) => {
    if (typed) return;
    e.preventDefault();
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!file) return paste();
    if (busy() || Date.now() - pastedAt < 500) return;
    pastedAt = Date.now();
    void addImage(file);
  };
  /** The window steps aside while the user picks an area of the screen, then comes back with it as the page. */
  const captureArea = async () => {
    if (busy()) return;
    endText(true);
    capturing = true;
    overlay.style.visibility = 'hidden';
    await offScreen();
    const result = await window.hub.capture().catch((): CaptureResult => ({ ok: false, error: 'failed' }));
    capturing = false;
    if (closed) return;
    overlay.style.visibility = '';
    home();
    if (result.ok) await addImage(result.picture);
    else note(captureErrorText(result.error));
  };
  takeCapture = (pic) => void addImage(pic);
  clipBtn.addEventListener('click', paste);
  areaBtn.addEventListener('click', () => void captureArea());

  // ---------- attaching ----------
  /** The page at its own size with the drawing on it; on the white page, cropped to the drawing. */
  const picture = async (): Promise<File | null> => {
    const p = page();
    const inked = h('canvas');
    inked.width = p.w;
    inked.height = p.h;
    const inkCtx = inked.getContext('2d');
    if (!inkCtx) return null;
    for (const op of history.visible()) drawOp(inkCtx, op);
    let crop = { x: 0, y: 0, w: p.w, h: p.h };
    if (!p.image) {
      const content = alphaBounds(inkCtx.getImageData(0, 0, p.w, p.h).data, p.w, p.h);
      if (!content) return null;
      crop = cropBox(content, MARGIN * view.scale, p.w, p.h);
    }
    const out = h('canvas');
    out.width = crop.w;
    out.height = crop.h;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, crop.w, crop.h);
    if (p.image) ctx.drawImage(p.image, 0, 0);
    ctx.drawImage(inked, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
    return blob ? new File([blob], `${t(capture ? 'capture.file' : 'sketch.title').toLowerCase()}.png`, { type: 'image/png' }) : null;
  };
  const submit = (send: boolean) => {
    endText(true);
    if (!history.hasContent || current || loading || sending) return;
    sending = true;
    sync();
    void picture()
      .then(async (file) => {
        if (closed) return;
        if (!file) throw new Error('empty');
        const gone = () => closed;
        const refused = await (typeof to === 'function' ? to(file, gone) : send ? to.send(file, gone) : to.attach(file, gone));
        if (refused === null) return close();
        if (closed) return;
        sending = false;
        note(refused);
        sync();
        home();
      })
      .catch(() => {
        if (closed) return;
        // Everything drawn was erased, or the picture could not be made: the window stays, with the drawing.
        sending = false;
        sync();
        note(t(capture ? 'capture.error.failed' : 'sketch.empty'));
      });
  };

  // ---------- keys and closing ----------
  const isMod = (e: KeyboardEvent) => (PLATFORM === 'darwin' ? e.metaKey : e.ctrlKey);
  const onKey = (e: KeyboardEvent) => {
    // The app's own shortcuts wait while the window is open; a button still takes Space.
    e.stopPropagation();
    // Picking an area of the screen: the window is out of sight.
    if (capturing) return e.preventDefault();
    // Letters being composed: Enter and Escape are the input method's.
    if (e.isComposing) return;
    const focused = document.activeElement;
    const inText = typed !== null && focused === typed.box;
    const inField = inText || focused instanceof HTMLTextAreaElement || focused instanceof HTMLSelectElement;
    // A Mac's Option key types another letter: the key's own is read.
    const key = e.altKey && PLATFORM === 'darwin' ? e.code.replace(/^Key/, '').toLowerCase() : e.key.toLowerCase();
    /** Ctrl+Z in a field takes back what was typed there, in the message only when it is the last thing done. */
    const fieldUndoes = inText || (inField && wrote);
    if (e.key === 'Escape') {
      e.preventDefault();
      if (inText) endText(false);
      else close();
    } else if (e.key === 'Enter') {
      if (focused instanceof HTMLButtonElement || focused instanceof HTMLSelectElement || (inField && e.shiftKey)) return;
      e.preventDefault();
      if (e.repeat) return;
      if (inText) endText(true);
      // As a click, so that both ways are one.
      else if (!primary.disabled) {
        notePress(e, primary);
        primary.click();
      }
    } else if (isMod(e) && !e.altKey && (key === 'z' || key === 'y')) {
      if (fieldUndoes) return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo();
      else undo();
    } else if (isMod(e) && key === 'v' && !e.shiftKey && !inField) {
      e.preventDefault();
      if (!capture) paste();
    } else if (e.key === 'Tab') {
      const stops = [...card.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, select')].filter((el) => el.offsetParent !== null && el !== typed?.box);
      const i = stops.indexOf(focused as HTMLElement);
      e.preventDefault();
      stops[e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : (i + 1) % stops.length]?.focus();
    } else if (!e.ctrlKey && !e.metaKey && (e.altKey || !inField)) {
      const tool = TOOLS.find(([, k]) => k === key);
      if (!tool) return;
      e.preventDefault();
      choose({ tool: tool[0] });
    }
  };
  function close(): void {
    if (closed) return;
    closed = true;
    open = false;
    takeCapture = null;
    typed = null;
    cancelAnimationFrame(frame);
    current = null;
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('paste', onPaste, true);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('resize', refit);
    window.clearInterval(poll);
    for (const b of bitmaps) b.close();
    overlay.classList.add('closing');
    window.setTimeout(() => overlay.remove(), 240);
    // Unless the conversation the capture went to has taken it.
    if (returnFocus?.isConnected && (document.activeElement === document.body || overlay.contains(document.activeElement))) returnFocus.focus();
  }
  cancel.addEventListener('click', close);
  attachBtn.addEventListener('click', () => submit(false));
  sendBtn.addEventListener('click', () => submit(true));
  // Before the windows below this one, which listen on the document.
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', refit);
  const onFocus = () => void peek();
  let poll = 0;

  document.body.append(overlay);
  rebuild();
  home();
  void window.hub.captureState().then((can) => (areaBtn.hidden = !can.supported));
  if (capture) {
    capture.message.addEventListener('input', () => (wrote = true));
    return true;
  }
  document.addEventListener('paste', onPaste, true);
  window.addEventListener('focus', onFocus);
  // Nothing tells the page the clipboard changed (a screenshot taken with the window open): it is looked at now and then.
  poll = window.setInterval(onFocus, CLIP_EVERY);
  // A screenshot taken just before opening is the page, unless it was drawn on already or the user started drawing.
  void window.hub.sketchTake(true).then((pic) => {
    if (closed) return;
    if (pic && !history.canUndo && !current && !loading) void addImage(pic);
    void peek();
  });
  return true;
}

/** Lets what was just hidden leave the screen before it is pictured. */
export const offScreen = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));
