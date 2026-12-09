import { h } from './dom';
import { type Flake, FLURRY_EVERY, HEAD, SIDE, flurryLength, nextLook, seasonOn } from './seasonDate';

// December's decoration: snow falling behind the top band of the window, a thin layer of it on the master's composer,
// a snowman at the foot of the topics' column. CSS animations of transform and opacity only (the compositor runs them,
// no script per frame), in short flurries: while an animation runs the window redraws every frame, between flurries
// nothing moves. Out of December, or switched off in the settings, nothing of it is in the page.

// After CSSnowflakes (https://github.com/pajasevi/CSSnowflakes, MIT, © 2014 Pavel Ševčík): each flake a glyph that
// falls on one element and sways on the one inside it, every flake with its own times. Rewritten for a 40-pixel band.
function snowfall(flakes: Flake[]): HTMLElement {
  const sky = h('div', 'snowfall');
  sky.setAttribute('aria-hidden', 'true');
  for (const [left, fall, delay, sway, glyph, small] of flakes) {
    const flake = h('i', small ? 'flake small' : 'flake');
    flake.style.left = `${left}%`;
    flake.style.animationDuration = `${fall}s`;
    flake.style.animationDelay = `${delay}s`;
    const inner = h('b', '', glyph);
    inner.style.animationDuration = `${sway}s`;
    flake.append(inner);
    sky.append(flake);
  }
  return sky;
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

export class SeasonDecor {
  private enabled = false;
  private timer = 0;
  private flurryTimer = 0;
  private parts: HTMLElement[] = [];
  private skies: HTMLElement[] = [];

  constructor(private readonly hosts: Hosts) {}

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
    const box = master.querySelector<HTMLElement>('.composer-box');
    const pairs: [HTMLElement | null, HTMLElement][] = [[brand, snowfall(SIDE)], [head, snowfall(HEAD)], [master, snowman()], [box, composerCap()]];
    for (const [host, part] of pairs) {
      if (!host) continue;
      if (part.classList.contains('snowfall')) {
        host.classList.add('snow-host');
        this.skies.push(part);
      }
      host.append(part);
      this.parts.push(part);
    }
    document.documentElement.classList.add('season');
    this.flurry();
  }

  /** Snow falls for a few seconds, then nothing moves until the next flurry; none while the window is hidden, nobody
   * looks at it, or with reduced motion. */
  private flurry(): void {
    const away = document.hidden || document.documentElement.classList.contains('away');
    const still = away || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) {
      this.flurryTimer = window.setTimeout(() => this.flurry(), FLURRY_EVERY);
      return;
    }
    const length = flurryLength([...SIDE, ...HEAD]);
    for (const sky of this.skies) sky.classList.add('shower');
    this.flurryTimer = window.setTimeout(() => {
      for (const sky of this.skies) sky.classList.remove('shower');
      this.flurryTimer = window.setTimeout(() => this.flurry(), FLURRY_EVERY - length);
    }, length);
  }

  private unmount(): void {
    for (const part of this.parts) {
      part.parentElement?.classList.remove('snow-host');
      part.remove();
    }
    this.parts = [];
    this.skies = [];
    window.clearTimeout(this.flurryTimer);
    document.documentElement.classList.remove('season');
  }
}
