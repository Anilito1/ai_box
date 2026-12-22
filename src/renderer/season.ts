import { onBeat } from './beat';
import { h } from './dom';
import { lively, onPresence } from './presence';
import { type Flake, HEAD, SIDE, SNOW_FPS, flakeAt, flakeSize, nextLook, seasonOn } from './seasonDate';

// December's decoration: snow falling behind the top band of the window, a thin layer of it on the master's composer,
// a snowman at the foot of the topics' column. Out of December, or switched off in the settings, nothing of it is in
// the page. The snow is drawn on a canvas, on the shared beat (beat.ts): while a CSS animation runs, however slowly,
// Chromium makes a new image of the whole window at every refresh of the screen (up to 144 a second), and each image
// costs about the same whatever changed; a canvas makes one only when it is drawn.

// After CSSnowflakes (https://github.com/pajasevi/CSSnowflakes, MIT, © 2014 Pavel Ševčík): each flake a glyph that
// falls and sways, every flake with its own times. Rewritten for a 40-pixel band.
interface Sky {
  canvas: HTMLCanvasElement;
  flakes: Flake[];
  /** CSS pixels, from the last resize. */
  width: number;
}

function sky(flakes: Flake[]): Sky {
  const canvas = h('canvas', 'snowfall');
  canvas.setAttribute('aria-hidden', 'true');
  return { canvas, flakes, width: 0 };
}

const SVG = 'http://www.w3.org/2000/svg';

function svg(tag: string, attrs: Record<string, string | number>, cls = ''): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (cls) el.setAttribute('class', cls);
  return el;
}

/** Snow lit from above: white on top, a blue shade at the bottom. Its colours come from the CSS (light or dark). */
function shading(id: string): SVGElement {
  const defs = svg('defs', {});
  const lit = svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  lit.append(svg('stop', { offset: 0 }, 'snow-hi'), svg('stop', { offset: 0.55 }, 'snow-mid'), svg('stop', { offset: 1 }, 'snow-lo'));
  defs.append(lit);
  return defs;
}

/** A layer of snow: its body, then a thin glint along its top. `top` is the curve of its top edge, left to right. */
function bank(viewBox: string, body: string, top: string, fill: string, cls: string): SVGElement {
  const el = svg('svg', { viewBox, preserveAspectRatio: 'none' }, cls);
  el.append(svg('path', { d: body, fill: `url(#${fill})` }, 'snow-body'), svg('path', { d: top }, 'snow-glint'));
  return el;
}

// The composer's cap, in pixels. It lies on the box's top edge (y = 8 here), across the box's whole width: two ends of
// fixed size that follow the rounded corners (the box's 12-pixel radius, centre at 12, 20) down to where snow would
// slide off, and a stretch between them that only widens. Each piece has the same frame, so their edges and shading meet.
const END_TOP = 'M3.5 11.5C4.6 8.6 7 4.6 13 3.4 18 2.4 23 2.4 28 2.6';
const END = `${END_TOP}V8H12A12 12 0 0 0 3.5 11.5Z`;
// The glint stops before the thin tip, where it would show past the snow.
const END_GLINT = 'M8.5 4.6C10 3.9 11.4 3.6 13 3.4 18 2.4 23 2.4 28 2.6';
const SPAN_TOP = 'M0 2.6C20 2.4 30 1 52 1.2S84 3 104 2.8 136 0.6 160 0.8 190 2.6 214 2.4 246 0.4 270 0.6 300 2.8 322 2.6 356 1 376 1.4 394 2.5 400 2.6';
const SPAN = `${SPAN_TOP}V8H0Z`;
// A drip hanging over the box's border.
const DRIP = 'M0 0H6C5 1 4.6 1.8 4.4 3.2 4.2 5.4 1.8 5.4 1.6 3.2 1.4 1.8 1 1 0 0Z';

/** One piece of the cap: shaded body, then the edge and the glint along its top. */
function capPiece(viewBox: string, body: string, top: string, glint: string, cls: string, stretch: boolean): SVGElement {
  const el = svg('svg', { viewBox, ...(stretch ? { preserveAspectRatio: 'none' } : {}) }, cls);
  el.append(svg('path', { d: body, fill: 'url(#season-cap)' }, 'snow-fill'), svg('path', { d: top }, 'snow-edge'), svg('path', { d: glint }, 'snow-glint'));
  return el;
}

/** The layer of snow lying on the master's composer, with three drips over its border. */
function composerCap(): HTMLElement {
  const cap = h('div', 'snow-cap');
  cap.setAttribute('aria-hidden', 'true');
  const left = capPiece('0 0 28 20', END, END_TOP, END_GLINT, 'snow-end', false);
  // Lit the same way from top to bottom in every piece, whatever its own size.
  const defs = svg('defs', {});
  const lit = svg('linearGradient', { id: 'season-cap', gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: 8 });
  lit.append(svg('stop', { offset: 0 }, 'snow-hi'), svg('stop', { offset: 0.55 }, 'snow-mid'), svg('stop', { offset: 1 }, 'snow-lo'));
  defs.append(lit);
  left.prepend(defs);
  cap.append(left, capPiece('0 0 400 20', SPAN, SPAN_TOP, SPAN_TOP, 'snow-span', true), capPiece('0 0 28 20', END, END_TOP, END_GLINT, 'snow-end right', false));
  for (const [where, size] of [[17, 6], [58, 4.5], [81, 5.4]] as const) {
    const drip = svg('svg', { viewBox: '0 0 6 6' }, 'snow-drip');
    drip.setAttribute('style', `left: ${where}%; width: ${size}px; height: ${size}px`);
    drip.append(svg('path', { d: DRIP }, 'snow-drip-fill'));
    cap.append(drip);
  }
  return cap;
}

// The ground: a bank across the topics' column, rising into a mound where the snowman stands (about two thirds along).
const GROUND_TOP = 'M0 9.5C14 8.4 26 7 44 7.4S78 9.6 98 8.6 122 4.4 132 4.2 148 5.6 160 7.2 176 8.6 184 8.4';
const GROUND = `${GROUND_TOP}V16H0Z`;

/** The snowman with his Santa hat and carrot nose, on a bank of snow the width of the topics' column. */
function snowman(): HTMLElement {
  const spot = h('div', 'snowman-spot');
  spot.setAttribute('aria-hidden', 'true');
  const ground = bank('0 0 184 16', GROUND, GROUND_TOP, 'season-ground', 'snow-ground');
  ground.prepend(shading('season-ground'));
  const man = svg('svg', { viewBox: '0 0 28 46' }, 'snowman');
  const defs = svg('defs', {});
  const ball = svg('radialGradient', { id: 'season-ball', cx: 0.38, cy: 0.32, r: 0.78 });
  ball.append(svg('stop', { offset: 0 }, 'snow-hi'), svg('stop', { offset: 0.6 }, 'snow-mid'), svg('stop', { offset: 1 }, 'snow-lo'));
  defs.append(ball);
  man.append(
    defs,
    svg('circle', { cx: 14, cy: 35.5, r: 9, fill: 'url(#season-ball)' }, 'snow-body'),
    svg('circle', { cx: 14, cy: 21.5, r: 6.5, fill: 'url(#season-ball)' }, 'snow-body'),
    svg('circle', { cx: 14, cy: 32, r: 0.9 }, 'coal'),
    svg('circle', { cx: 14, cy: 36.5, r: 0.9 }, 'coal'),
    svg('circle', { cx: 11.8, cy: 20.6, r: 0.85 }, 'coal'),
    svg('circle', { cx: 16.2, cy: 20.6, r: 0.85 }, 'coal'),
    svg('path', { d: 'M14 22.4 19.6 23.3 14 24.2Z' }, 'carrot'),
    svg('path', { d: 'M8.2 17.2C9 11.5 12.6 7.4 19.4 5.2 18 8.6 18.6 12.6 19.9 17.2Z' }, 'hat'),
    svg('rect', { x: 7.2, y: 15.8, width: 13.6, height: 3, rx: 1.5, fill: 'url(#season-ball)' }, 'snow-body'),
    svg('circle', { cx: 19.6, cy: 5, r: 1.9, fill: 'url(#season-ball)' }, 'snow-body'),
  );
  spot.append(ground, man);
  return spot;
}

/** Where the decoration goes: the two halves of the top band, and the master's pane. */
interface Hosts {
  brand: HTMLElement;
  head: HTMLElement | null;
  master: HTMLElement;
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

export class SeasonDecor {
  private enabled = false;
  private timer = 0;
  private parts: HTMLElement[] = [];
  private skies: Sky[] = [];
  /** Stops the snow; null while it holds still. */
  private stopSnow: (() => void) | null = null;
  /** The snow's own clock (s): it stops while the snow holds still, and the flakes go on from where they were. */
  private elapsed = 0;
  private since = 0;
  private color = '';
  private readonly sizes = new ResizeObserver((entries) => this.resized(entries));

  constructor(private readonly hosts: Hosts) {
    onPresence(() => this.run());
    document.addEventListener('visibilitychange', () => this.run());
    reducedMotion.addEventListener('change', () => this.run());
    // The flakes' colour comes from the theme: read again when the system's or the window's colour changes.
    const recolour = () => {
      this.color = '';
      this.draw();
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);
    window.addEventListener('hub-background', recolour);
  }

  set(enabled: boolean): void {
    this.enabled = enabled;
    this.apply();
  }

  private apply(): void {
    window.clearTimeout(this.timer);
    const on = seasonOn(this.enabled, new Date());
    if (on && this.parts.length === 0) this.mount();
    else if (!on && this.parts.length > 0) this.unmount();
    // Switched on: looked at again at midnight, when December may begin or end, and at least every hour, since a
    // timer does not count the time the machine sleeps.
    if (this.enabled) this.timer = window.setTimeout(() => this.apply(), nextLook(new Date()));
  }

  private mount(): void {
    const { brand, head, master } = this.hosts;
    for (const [host, flakes] of [[brand, SIDE], [head, HEAD]] as const) {
      if (!host) continue;
      const one = sky(flakes);
      host.classList.add('snow-host');
      // First: it inherits the band's drag area, and a later one would cover the buttons' no-drag areas (no more clicks).
      host.prepend(one.canvas);
      this.parts.push(one.canvas);
      this.skies.push(one);
      // Device pixels: the flakes stay sharp at any zoom or screen scale, and a change of either redraws them.
      this.sizes.observe(one.canvas, { box: 'device-pixel-content-box' });
    }
    const box = master.querySelector<HTMLElement>('.composer-box');
    for (const [host, part] of [[master, snowman()], [box, composerCap()]] as const) {
      if (!host) continue;
      host.append(part);
      this.parts.push(part);
    }
    document.documentElement.classList.add('season');
    this.run();
  }

  /** Snow falls while someone is at the window; hidden, out of focus, untouched for a while, on battery or with reduced
   * motion, it holds still (the last image stays) and costs nothing. */
  private run(): void {
    const falling = this.skies.length > 0 && !document.hidden && lively() && !reducedMotion.matches;
    if (falling === (this.stopSnow !== null)) return;
    if (falling) {
      this.since = performance.now() - this.elapsed * 1000;
      this.stopSnow = onBeat(SNOW_FPS, () => this.draw());
    } else {
      this.elapsed = this.clock();
      this.stopSnow?.();
      this.stopSnow = null;
    }
  }

  private clock(): number {
    return this.stopSnow ? (performance.now() - this.since) / 1000 : this.elapsed;
  }

  private resized(entries: ResizeObserverEntry[]): void {
    for (const entry of entries) {
      const one = this.skies.find((s) => s.canvas === entry.target);
      const [px] = entry.devicePixelContentBoxSize;
      if (!one || !px) continue;
      one.width = entry.contentRect.width;
      one.canvas.width = px.inlineSize;
      one.canvas.height = px.blockSize;
    }
    this.draw();
  }

  /** One image: no layout read, so a timer tick never makes the page lay itself out again. */
  private draw(): void {
    if (this.skies.length === 0) return;
    this.color ||= getComputedStyle(this.skies[0].canvas).color;
    const t = this.clock();
    for (const { canvas, flakes, width } of this.skies) {
      const ctx = canvas.getContext('2d');
      if (!ctx || width === 0) continue;
      const scale = canvas.width / width;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = this.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const flake of flakes) {
        const { x, y, alpha, turn } = flakeAt(flake, t, width);
        ctx.globalAlpha = alpha;
        ctx.font = `400 ${flakeSize(flake)}px system-ui, sans-serif`;
        ctx.setTransform(scale, 0, 0, scale, x * scale, y * scale);
        ctx.rotate(turn);
        ctx.fillText(flake[4], 0, 0);
      }
    }
  }

  private unmount(): void {
    for (const part of this.parts) {
      part.parentElement?.classList.remove('snow-host');
      part.remove();
    }
    this.parts = [];
    this.skies = [];
    this.sizes.disconnect();
    this.run();
    document.documentElement.classList.remove('season');
  }
}
