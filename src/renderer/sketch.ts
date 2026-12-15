import { h, icon, ICONS } from './dom';
import { PLATFORM, t } from './i18n';
import { alphaBounds, arrowHead, cropBox, farEnough, fitImage, History, strokePath, union, type Op, type Point, type Tool } from './sketchModel';

// The sketch window: the user draws with the mouse, then the picture joins the draft like a pasted image. Three layers:
// the background (white, and pasted screenshots, which the eraser leaves alone), the ink committed so far (kept in an
// offscreen canvas, rebuilt only on undo, redo or clear) and the shown ink, redrawn once per frame while a line is
// drawn: the cache, then the line in progress. The pointer only adds points; nothing else runs per point.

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
];
const REDO = 'M10.5 3.5l3 3-3 3M13.5 6.5h-7a3.5 3.5 0 0 0 0 7H9';
const TRASH = 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5';

/** The last choices: the next sketch starts with them. */
const pick: { tool: Tool; color: string; size: number } = { tool: 'pen', color: COLORS[0][1], size: SIZES[1][1] };

/** One window at a time. */
let open = false;

function drawOp(ctx: CanvasRenderingContext2D, op: Op): void {
  if (op.kind === 'image') {
    ctx.drawImage(op.image, op.rect.x, op.rect.y, op.rect.w, op.rect.h);
    return;
  }
  if (op.kind === 'clear') return;
  ctx.save();
  ctx.globalCompositeOperation = op.kind === 'stroke' && op.tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = ctx.fillStyle = op.kind === 'stroke' && op.tool === 'eraser' ? '#000' : op.color;
  ctx.lineWidth = op.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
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

/** Opens the window; `attach` gets the PNG when the user attaches it, after the window closed. */
export function openSketch(attach: (file: File) => void): void {
  if (open) return;
  open = true;
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const mod = PLATFORM === 'darwin' ? '⌘' : 'Ctrl';
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(240, Math.min(720, window.innerWidth - 112));
  const cssH = Math.max(160, Math.min(440, window.innerHeight - 208));
  const history = new History();
  const bitmaps: ImageBitmap[] = [];
  let current: Op | null = null;
  let frame = 0;
  /** This window went (a paste or an export that ends later must not touch the next one). */
  let closed = false;

  const overlay = h('div', 'notes-overlay sketch-overlay');
  const card = h('div', 'notes-card sketch-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', t('sketch.title'));
  // The window holds the focus, so Enter attaches; a mouse click on a tool leaves it there.
  card.tabIndex = -1;
  card.addEventListener('mousedown', (e) => {
    if (e.target instanceof Element && e.target.closest('button')) e.preventDefault();
  });

  const toolBtns = new Map<Tool, HTMLButtonElement>();
  for (const [tool, , path] of TOOLS) toolBtns.set(tool, toolButton(path, t(`sketch.${tool}`)));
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
  const undoBtn = toolButton(ICONS.undo, t('sketch.undo', { mod }));
  const redoBtn = toolButton(REDO, t('sketch.redo', { mod }));
  const clearBtn = toolButton(TRASH, t('sketch.clear'));
  const bar = h('div', 'sketch-bar');
  bar.append(
    group(t('sketch.tools'), ...toolBtns.values()),
    h('span', 'sketch-sep'),
    group(t('sketch.colors'), ...colorBtns),
    h('span', 'sketch-sep'),
    group(t('sketch.sizes'), ...sizeBtns),
    h('span', 'spacer'),
    group(t('sketch.title'), undoBtn, redoBtn, clearBtn),
  );

  const stage = h('div', 'sketch-stage');
  stage.style.width = `${cssW}px`;
  stage.style.height = `${cssH}px`;
  const layer = (shown: boolean) => {
    const c = h('canvas');
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
    if (shown) {
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
      stage.append(c);
    }
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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

  const hint = h('span', 'sketch-hint', t('sketch.hint', { mod }));
  hint.setAttribute('aria-live', 'polite');
  const cancel = h('button', 'btn ghost', t('sketch.cancel'));
  cancel.type = 'button';
  cancel.title = `${t('sketch.cancel')} (Esc)`;
  const attachBtn = h('button', 'btn primary', t('sketch.attach'));
  attachBtn.type = 'button';
  attachBtn.title = `${t('sketch.attach')} (↵)`;
  const foot = h('div', 'notes-foot sketch-foot');
  foot.append(hint, cancel, attachBtn);
  card.append(bar, stage, foot);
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
  /** Every layer from the operations shown (after an undo, a redo, a clear or a paste). */
  const rebuild = () => {
    const ops = history.visible();
    bg.ctx.fillStyle = '#ffffff';
    bg.ctx.fillRect(0, 0, cssW, cssH);
    wipe(cache.ctx);
    for (const op of ops) drawOp(op.kind === 'image' ? bg.ctx : cache.ctx, op);
    present();
    sync();
  };
  const sync = () => {
    for (const [tool, btn] of toolBtns) btn.setAttribute('aria-pressed', String(tool === pick.tool));
    for (const btn of colorBtns) btn.setAttribute('aria-pressed', String(btn.dataset.color === pick.color));
    for (const btn of sizeBtns) btn.setAttribute('aria-pressed', String(Number(btn.dataset.size) === pick.size));
    stage.classList.toggle('erasing', pick.tool === 'eraser');
    const r = pick.size * ERASER_SCALE;
    eraserRing.style.width = eraserRing.style.height = `${r}px`;
    undoBtn.disabled = !history.canUndo;
    redoBtn.disabled = !history.canRedo;
    clearBtn.disabled = history.visible().length === 0;
    attachBtn.disabled = !history.hasContent;
  };
  const note = (text = '') => {
    hint.textContent = text || t('sketch.hint', { mod });
    hint.classList.toggle('error', text !== '');
  };

  // ---------- drawing ----------
  let box: DOMRect | null = null;
  const at = (e: PointerEvent): Point => {
    const b = box ?? ink.c.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const moveRing = (e: PointerEvent) => {
    if (pick.tool !== 'eraser') return;
    const p = at(e);
    const r = (pick.size * ERASER_SCALE) / 2;
    eraserRing.style.transform = `translate(${p.x - r}px, ${p.y - r}px)`;
  };
  ink.c.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || current) return;
    e.preventDefault();
    try {
      ink.c.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the page made up (a test) cannot be captured; the line is drawn all the same.
    }
    box = ink.c.getBoundingClientRect();
    const p = at(e);
    const { tool, color, size } = pick;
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
        if (farEnough(current.points[current.points.length - 1], p)) current.points.push(p);
      } else if (current.kind === 'shape') current.to = p;
    }
    schedule();
  });
  const finish = () => {
    const op = current;
    current = null;
    box = null;
    if (!op) return;
    const slip = op.kind === 'shape' && Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y) < MIN_SHAPE;
    if (!slip) {
      history.push(op);
      drawOp(cache.ctx, op);
      note();
    }
    cancelAnimationFrame(frame);
    frame = 0;
    present();
    sync();
  };
  ink.c.addEventListener('pointerup', finish);
  ink.c.addEventListener('pointercancel', finish);
  ink.c.addEventListener('lostpointercapture', finish);
  ink.c.addEventListener('pointerenter', (e) => {
    eraserRing.hidden = false;
    moveRing(e);
  });
  ink.c.addEventListener('pointerleave', () => (eraserRing.hidden = true));

  // ---------- controls ----------
  const choose = (change: Partial<typeof pick>) => {
    Object.assign(pick, change);
    sync();
  };
  for (const [tool, btn] of toolBtns) btn.addEventListener('click', () => choose({ tool }));
  for (const btn of colorBtns) btn.addEventListener('click', () => choose({ color: btn.dataset.color, tool: pick.tool === 'eraser' ? 'pen' : pick.tool }));
  for (const btn of sizeBtns) btn.addEventListener('click', () => choose({ size: Number(btn.dataset.size) }));
  const undo = () => current === null && history.undo() && rebuild();
  const redo = () => current === null && history.redo() && rebuild();
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  clearBtn.addEventListener('click', () => {
    if (history.visible().length === 0) return;
    history.push({ kind: 'clear' });
    rebuild();
  });

  // ---------- pasting a screenshot ----------
  let pastedAt = 0;
  const addImage = async (blob: Blob) => {
    try {
      const bitmap = await createImageBitmap(blob);
      if (closed) return bitmap.close();
      bitmaps.push(bitmap);
      history.push({ kind: 'image', image: bitmap, rect: fitImage(bitmap.width / dpr, bitmap.height / dpr, cssW, cssH) });
      rebuild();
      note();
    } catch {
      note(t('sketch.pasteFailed'));
    }
  };
  const readClipboard = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((x) => x.startsWith('image/'));
        if (type) return void (await addImage(await item.getType(type)));
      }
    } catch {
      // No access, or nothing readable: said below.
    }
    note(t('sketch.pasteFailed'));
  };
  // A Mac's Edit menu pastes on Cmd+V; the other systems only see the key, read below.
  const onPaste = (e: ClipboardEvent) => {
    e.preventDefault();
    if (Date.now() - pastedAt < 500) return;
    pastedAt = Date.now();
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (file) void addImage(file);
    else note(t('sketch.pasteFailed'));
  };

  // ---------- attaching ----------
  const picture = async (): Promise<File | null> => {
    const W = bg.c.width;
    const H = bg.c.height;
    const images = history.visible().flatMap((op) => (op.kind === 'image' ? [{ x: op.rect.x * dpr, y: op.rect.y * dpr, w: op.rect.w * dpr, h: op.rect.h * dpr }] : []));
    const content = union([alphaBounds(cache.ctx.getImageData(0, 0, W, H).data, W, H), ...images]);
    if (!content) return null;
    const crop = cropBox(content, MARGIN * dpr, W, H);
    const out = h('canvas');
    out.width = crop.w;
    out.height = crop.h;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    for (const layerCanvas of [bg.c, cache.c]) ctx.drawImage(layerCanvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
    return blob ? new File([blob], `${t('sketch.title').toLowerCase()}.png`, { type: 'image/png' }) : null;
  };
  const submit = () => {
    if (!history.hasContent || current || attachBtn.disabled) return;
    attachBtn.disabled = true;
    void picture()
      .then((file) => {
        if (closed) return;
        if (!file) throw new Error('empty');
        close();
        attach(file);
      })
      .catch(() => {
        if (closed) return;
        // Everything drawn was erased, or the picture could not be made: the window stays, with the drawing.
        attachBtn.disabled = false;
        note(t('sketch.empty'));
      });
  };

  // ---------- keys and closing ----------
  const isMod = (e: KeyboardEvent) => (PLATFORM === 'darwin' ? e.metaKey : e.ctrlKey);
  const onKey = (e: KeyboardEvent) => {
    // The app's own shortcuts wait while the window is open; a button still takes Space.
    e.stopPropagation();
    const key = e.key.toLowerCase();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && !e.repeat && !(document.activeElement instanceof HTMLButtonElement && document.activeElement !== attachBtn)) {
      e.preventDefault();
      submit();
    } else if (isMod(e) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (isMod(e) && key === 'y') {
      e.preventDefault();
      redo();
    } else if (isMod(e) && key === 'v' && !e.shiftKey) {
      e.preventDefault();
      if (Date.now() - pastedAt < 500) return;
      pastedAt = Date.now();
      void readClipboard();
    } else if (e.key === 'Tab') {
      const stops = [...card.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const i = stops.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      stops[e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : (i + 1) % stops.length]?.focus();
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const tool = TOOLS.find(([, k]) => k === key);
      if (tool) choose({ tool: tool[0] });
    }
  };
  function close(): void {
    if (closed) return;
    closed = true;
    open = false;
    cancelAnimationFrame(frame);
    current = null;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('paste', onPaste, true);
    for (const b of bitmaps) b.close();
    overlay.classList.add('closing');
    window.setTimeout(() => overlay.remove(), 240);
    if (returnFocus?.isConnected) returnFocus.focus();
  }
  cancel.addEventListener('click', close);
  attachBtn.addEventListener('click', submit);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('paste', onPaste, true);

  document.body.append(overlay);
  rebuild();
  card.focus();
}
