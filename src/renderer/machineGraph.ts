import {
  autoTop,
  digitsFor,
  FLOOR,
  GAP_MS,
  KEEP_MS,
  unitFor,
  WINDOWS,
  type MachineHistoryView,
  type MachinePoint,
  type Measure,
  type WindowMinutes,
} from '../shared/machineHistory';
import { h, setHidden, setText } from './dom';
import { LANG, t, type Key } from './i18n';

// The machine's curves in the Services panel: one small chart per part of the computer, each with its own scale and unit
// (two scales on one chart read badly), all on the same stretch of time. The figure beside each name is the last one, or
// the one under the pointer: the cursor moves on every chart at once. What the computer cannot tell has no chart.

const SVG = 'http://www.w3.org/2000/svg';
/** The plot's own units: stretched to its box, whatever its size. */
const [W, H] = [1000, 100];
const STORE = 'machineWindow';

interface Series {
  /** What tells it from the other one of its chart; none when alone. */
  label?: Key;
  of: (p: MachinePoint) => number | null;
}
interface Spec {
  name: string;
  help: Key;
  measure: Measure;
  series: Series[];
  /** The top of the scale; else it follows the highest peak shown, and never under `floor` (in mega). */
  top?: number;
  floor?: number;
  /** Goes both ways around zero. */
  signed?: boolean;
}

const storedWindow = (): WindowMinutes => {
  try {
    return WINDOWS.find((n) => String(n) === localStorage.getItem(STORE)) ?? 5;
  } catch {
    return 5;
  }
};

function figure(measure: Measure, value: number, signed = false): string {
  const unit = unitFor(measure, value);
  const shown = value / unit.per;
  const digits = digitsFor(measure, shown);
  // Rounded first: a hair under zero is not "−0".
  const rounded = Number(shown.toFixed(digits)) || 0;
  const v = rounded.toLocaleString(LANG, { minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: signed ? 'exceptZero' : 'auto' });
  return t(`mg.unit.${unit.key}`, { v });
}

/** The end of a scale: a round figure, without the digit a reading has. */
function bound(measure: Measure, value: number, signed = false): string {
  const unit = unitFor(measure, value);
  return t(`mg.unit.${unit.key}`, { v: (value / unit.per).toLocaleString(LANG, { maximumFractionDigits: 1, signDisplay: signed ? 'exceptZero' : 'auto' }) });
}

const svg = (tag: string, cls: string) => {
  const el = document.createElementNS(SVG, tag);
  el.setAttribute('class', cls);
  return el;
};

class Chart {
  readonly el = h('div', 'mg-chart');
  readonly plot = h('div', 'mg-plot');
  private readonly name = h('span', 'mg-name');
  private readonly high = h('span');
  private readonly mid = h('span');
  private readonly low = h('span');
  private readonly cursor = h('div', 'mg-cursor');
  private readonly at = h('div', 'mg-at');
  private readonly drawn: { value: HTMLElement; line: SVGElement; area: SVGElement | null; dot: HTMLElement }[] = [];

  constructor(readonly spec: Spec) {
    const top = h('div', 'mg-top');
    const values = h('span', 'mg-values');
    const frame = h('div', 'mg-frame');
    const scale = h('div', 'mg-scale');
    const art = document.createElementNS(SVG, 'svg');
    art.setAttribute('viewBox', `0 0 ${W} ${H}`);
    art.setAttribute('preserveAspectRatio', 'none');
    art.setAttribute('aria-hidden', 'true');
    this.name.textContent = spec.name;
    this.name.title = t(spec.help);
    if (spec.signed) this.plot.classList.add('signed');
    this.plot.append(art, this.cursor);
    spec.series.forEach((s, i) => {
      const color = `var(--mg-${i + 1})`;
      const value = h('b');
      const cell = h('span', 'mg-value');
      if (s.label) cell.append(h('i', 'mg-key'), t(s.label));
      cell.append(value);
      const area = spec.series.length === 1 ? svg('path', 'mg-area') : null;
      const line = svg('path', 'mg-line');
      const dot = h('div', 'mg-dot');
      for (const el of [cell, line, dot, ...(area ? [area] : [])]) el.style.setProperty('--mg-c', color);
      if (area) art.append(area);
      art.append(line);
      values.append(cell);
      this.plot.append(dot);
      this.drawn.push({ value, line, area, dot });
    });
    this.plot.append(this.at);
    top.append(this.name, values);
    scale.append(this.high, ...(spec.signed ? [this.mid] : []), this.low);
    frame.append(scale, this.plot);
    this.el.append(top, frame);
  }

  /** `read`: the point the figures are of (the last one without a cursor); `cursor`: where it is, 0..1; `timed`: its hour shown here. */
  draw(points: MachinePoint[], from: number, span: number, read: MachinePoint | null, cursor: number | null, timed: boolean): void {
    const { series, measure, signed = false, floor = 1 } = this.spec;
    const values = series.map((s) => points.map(s.of));
    const top = this.spec.top ?? autoTop(measure as 'bytes' | 'bits', values.flat().filter((v) => v !== null), floor);
    const zero = signed ? H / 2 : H;
    const y = (v: number) => zero - Math.min(1, Math.max(signed ? -1 : 0, v / top)) * zero;
    setText(this.high, bound(measure, top, signed));
    setText(this.mid, bound(measure, 0));
    setText(this.low, bound(measure, signed ? -top : 0, signed));
    series.forEach((s, i) => {
      const { value, line, area, dot } = this.drawn[i];
      // One stretch per run of readings: nothing is drawn across what was not read.
      const runs: string[][] = [];
      let last: MachinePoint | null = null;
      points.forEach((p, n) => {
        const v = values[i][n];
        if (v === null) return void (last = null);
        if (!last || p.at - last.at > GAP_MS) runs.push([]);
        runs[runs.length - 1].push(`${(((p.at - from) / span) * W).toFixed(1)} ${y(v).toFixed(1)}`);
        last = p;
      });
      // A reading alone is a dot: a line to itself, which its round ends show.
      line.setAttribute('d', runs.map((r) => `M${r.join('L')}${r.length === 1 ? `L${r[0]}` : ''}`).join(''));
      area?.setAttribute('d', runs.map((r) => `M${r[0].split(' ')[0]} ${zero}L${r.join('L')}L${r[r.length - 1].split(' ')[0]} ${zero}Z`).join(''));
      const v = read && s.of(read);
      setText(value, v === null ? '—' : figure(measure, v, signed));
      setHidden(dot, cursor === null || v === null);
      if (cursor !== null && v !== null) {
        dot.style.left = `${cursor * 100}%`;
        dot.style.top = `${y(v)}%`;
      }
    });
    setHidden(this.cursor, cursor === null);
    setHidden(this.at, cursor === null || !timed || !read);
    if (cursor === null) return;
    this.cursor.style.left = this.at.style.left = `${cursor * 100}%`;
    this.at.classList.toggle('left', cursor > 0.6);
    if (read) setText(this.at, new Date(read.at).toLocaleTimeString(LANG));
  }
}

export class MachineGraph {
  readonly el = h('section', 'mg');
  private readonly grid = h('div', 'mg-grid');
  private readonly ranges = h('div', 'segmented');
  private readonly help = h('div');
  private readonly starts: HTMLElement[] = [];
  private readonly axes: HTMLElement[] = [];
  private charts: Chart[] = [];
  private shape = '';
  private points: MachinePoint[] = [];
  private ramTotal = 0;
  private cards: MachineHistoryView['cards'] = [];
  private minutes = storedWindow();
  /** The pointer stays where it is while time goes by under it; the keyboard holds on to a moment. */
  private reading: { chart: Chart; share: number } | { at: number } | null = null;

  constructor() {
    const head = h('div', 'mg-head');
    head.append(h('span', 'mg-title', t('mg.title')), this.ranges);
    this.ranges.setAttribute('role', 'group');
    this.ranges.setAttribute('aria-label', t('mg.range'));
    for (const n of WINDOWS) {
      const b = h('button', 'seg', t('mg.min', { n }));
      b.type = 'button';
      b.dataset.track = 'services.graph-range';
      b.dataset.minutes = String(n);
      b.addEventListener('click', () => this.show(n));
      this.ranges.append(b);
    }
    this.grid.tabIndex = 0;
    this.grid.setAttribute('role', 'group');
    this.grid.setAttribute('aria-label', t('mg.keys'));
    this.grid.addEventListener('pointermove', (e) => this.point(e));
    this.grid.addEventListener('pointerleave', () => this.read(null));
    this.grid.addEventListener('keydown', (e) => this.step(e));
    this.grid.addEventListener('blur', () => this.read(null));
    // One under each column; the second goes with it when the panel is narrow.
    for (let i = 0; i < 2; i++) {
      const axis = h('div', 'mg-axis');
      const ends = h('div');
      const start = h('span');
      ends.append(start, h('span', '', t('mg.now')));
      axis.append(ends);
      this.starts.push(start);
      this.axes.push(axis);
    }
    const help = h('details', 'mg-help');
    const ask = h('summary', '', t('mg.help'));
    ask.dataset.track = 'services.graph-help';
    help.append(ask, this.help);
    this.el.setAttribute('aria-label', t('mg.title'));
    this.el.append(head, this.grid, help);
    document.addEventListener('visibilitychange', () => this.draw());
    this.show(this.minutes);
  }

  /** What the hub measured; `shown`: the panel is open. */
  add(m: MachineHistoryView, shown: boolean): void {
    const points = m.reset ? m.points : [...this.points, ...m.points];
    const end = points.at(-1)?.at ?? 0;
    this.points = points.filter((p) => end - p.at <= KEEP_MS);
    this.ramTotal = m.ramTotal;
    this.cards = m.cards;
    if (shown) this.draw();
  }

  private show(minutes: WindowMinutes): void {
    this.minutes = minutes;
    try {
      localStorage.setItem(STORE, String(minutes));
    } catch {
      // Not kept: the default next time.
    }
    for (const b of this.ranges.querySelectorAll<HTMLElement>('.seg')) {
      const on = b.dataset.minutes === String(minutes);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    for (const s of this.starts) setText(s, t('mg.ago', { n: minutes }));
    this.draw();
  }

  /** The charts this computer has figures for. */
  private specs(): Spec[] {
    const has = (of: Series['of']) => this.points.some((p) => of(p) !== null);
    const list: Spec[] = [
      { name: t('mg.cpu'), help: 'mg.help.cpu', measure: 'share', top: 1, series: [{ of: (p) => p.cpu }] },
      { name: t('mg.ram'), help: 'mg.help.ram', measure: 'size', top: this.ramTotal || 1, series: [{ of: (p) => p.ram }] },
    ];
    this.cards.forEach((card, i) => {
      const named = (label: string) => (this.cards.length > 1 ? `${label} · ${card.name}` : label);
      list.push(
        { name: named(t('mg.gpu')), help: 'mg.help.gpu', measure: 'share', top: 1, series: [{ of: (p) => p.gpus?.[i]?.load ?? null }] },
        { name: named(t('mg.vram')), help: 'mg.help.vram', measure: 'size', top: card.vramTotal || 1, series: [{ of: (p) => p.gpus?.[i]?.vram ?? null }] },
      );
    });
    const pair = (name: Key, help: Key, measure: Measure, of: 'paging' | 'disk' | 'net', labels: [Key, Key]): Spec => ({
      name: t(name),
      help,
      measure,
      floor: FLOOR[of],
      series: labels.map((label, i) => ({ label, of: (p) => p[of]?.[i] ?? null })),
    });
    list.push(
      { name: t('mg.ramRate'), help: 'mg.help.ramRate', measure: 'bytes', floor: FLOOR.ramRate, signed: true, series: [{ of: (p) => p.ramRate }] },
      pair('mg.paging', 'mg.help.paging', 'bytes', 'paging', ['mg.read', 'mg.written']),
      pair('mg.disk', 'mg.help.disk', 'bytes', 'disk', ['mg.read', 'mg.written']),
      pair('mg.net', 'mg.help.net', 'bits', 'net', ['mg.down', 'mg.up']),
    );
    // The cores and the RAM are there from the start, before their first figure.
    return list.filter((s, i) => i < 2 || s.series.some((x) => has(x.of)));
  }

  private build(): void {
    const specs = this.specs();
    const shape = specs.map((s) => `${s.name}\t${s.top ?? ''}`).join('\n');
    if (shape === this.shape) return;
    this.shape = shape;
    this.reading = null;
    this.charts = specs.map((s) => new Chart(s));
    this.grid.replaceChildren(...this.charts.map((c) => c.el), ...this.axes);
    const seen = new Set<Key>();
    const lines = specs.flatMap((s) => {
      if (seen.has(s.help)) return [];
      seen.add(s.help);
      const p = h('p');
      p.append(h('b', '', s.name.split(' · ')[0]), ` · ${t(s.help)}`);
      return [p];
    });
    this.help.replaceChildren(...lines, h('p', '', t('mg.help.auto')), h('p', '', t('mg.help.noRam')));
  }

  /** Nothing is drawn for a window nobody sees: it is once it shows again. */
  private draw(): void {
    if (document.hidden) return;
    this.build();
    const end = this.points.at(-1)?.at ?? Date.now();
    const span = this.minutes * 60_000;
    const from = end - span;
    const shown = this.points.filter((p) => p.at >= from);
    const r = this.reading;
    const wanted = !r ? null : 'at' in r ? Math.max(from, r.at) : from + r.share * span;
    // The pointer where nothing was read yet has no figure, rather than the nearest one's.
    const near = wanted === null ? (shown.at(-1) ?? null) : shown.reduce<MachinePoint | null>((best, p) => (Math.abs(p.at - wanted) < Math.abs((best?.at ?? Infinity) - wanted) ? p : best), null);
    const read = near && (wanted === null || Math.abs(near.at - wanted) <= GAP_MS) ? near : null;
    const cursor = wanted === null ? null : ((read?.at ?? wanted) - from) / span;
    for (const c of this.charts) c.draw(shown, from, span, read, cursor, !!r && (!('chart' in r) || r.chart === c));
  }

  private read(reading: MachineGraph['reading']): void {
    if (!reading && !this.reading) return;
    this.reading = reading;
    this.draw();
  }

  private point(e: PointerEvent): void {
    const plot = (e.target as Element).closest('.mg-plot');
    const chart = this.charts.find((c) => c.plot === plot);
    if (!chart) return this.read(null);
    const box = chart.plot.getBoundingClientRect();
    this.read({ chart, share: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) });
  }

  private step(e: KeyboardEvent): void {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const end = this.points.at(-1);
    if (!by || !end || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const shown = this.points.filter((p) => end.at - p.at <= this.minutes * 60_000);
    const r = this.reading;
    const at = r && 'at' in r ? r.at : end.at;
    const now = shown.findIndex((p) => p.at >= at);
    const next = shown[(now < 0 ? shown.length - 1 : now) + by * (e.shiftKey ? 10 : 1)] ?? (by < 0 ? shown[0] : null);
    // Past the last one: back to live.
    this.read(next && next !== end ? { at: next.at } : null);
  }
}
