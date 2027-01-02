// The machine over time: what main/machineHistory.ts records and the Services panel draws (renderer/machineGraph.ts).
// Pure: the bounded history, the rates between two readings of counters, the scales and the units. No Node, no DOM.

import { GB } from './services';

/** One reading every this often. */
export const SAMPLE_MS = 2_000;
/** The windows of time offered, in minutes; the history holds the longest. */
export const WINDOWS = [1, 5, 15] as const;
export type WindowMinutes = (typeof WINDOWS)[number];
export const KEEP_MS = WINDOWS[WINDOWS.length - 1] * 60_000;
export const KEEP_POINTS = KEEP_MS / SAMPLE_MS + 1;
/** Two readings further apart than this (the computer slept, was stuck) say nothing of what is between them. */
export const GAP_MS = 5 * SAMPLE_MS;
/** Closer than this, two readings say little. */
const MIN_MS = 200;
const MB = 1024 ** 2;

/** In then out: read and written, received and sent, read back and put away. */
export type Pair = [number, number];

/** What the system counted since it started, in bytes, a device at a time; null: not readable on this computer. */
export interface IoCounters {
  /** Ms, on any clock that only goes forward. */
  at: number;
  disks: Record<string, Pair> | null;
  nets: Record<string, Pair> | null;
  paging: Pair | null;
}

/** Bytes per second. */
export interface IoRates {
  disk: Pair | null;
  net: Pair | null;
  paging: Pair | null;
}

export interface MachinePoint extends IoRates {
  /** Epoch ms. */
  at: number;
  /** Share of every core busy, 0..1. */
  cpu: number | null;
  /** Bytes used. */
  ram: number;
  /** Bytes per second taken (positive) or given back (negative) since the reading before. */
  ramRate: number | null;
  /** One per card, in the order of `MachineHistoryView.cards`; null: not read then. */
  gpus: { load: number | null; vram: number }[] | null;
}

/** What the panel receives: the whole history when it opens (`reset`), then each new reading. */
export interface MachineHistoryView {
  reset: boolean;
  points: MachinePoint[];
  ramTotal: number;
  cards: { name: string; vramTotal: number }[];
}

/** The last `size` values, the oldest dropped first: memory is bounded however long the app runs. */
export class Ring<T> {
  private readonly slots: T[] = [];
  private next = 0;

  constructor(private readonly size: number) {}

  push(value: T): void {
    this.slots[this.next] = value;
    this.next = (this.next + 1) % this.size;
  }

  get length(): number {
    return this.slots.length;
  }

  last(): T | undefined {
    return this.slots[(this.next + this.size - 1) % this.size];
  }

  /** Oldest first. */
  list(): T[] {
    return this.slots.length < this.size ? [...this.slots] : [...this.slots.slice(this.next), ...this.slots.slice(0, this.next)];
  }
}

/**
 * The readings of the last `ms`, up to the last one. Always going forward: once the clock was set back, those of the
 * hour to come would be drawn outside the chart, and joined to the new ones.
 */
export function recent<T extends { at: number }>(points: T[], ms: number): T[] {
  const end = points.at(-1)?.at ?? 0;
  const kept: T[] = [];
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    if (end - p.at <= ms && (!kept.length || p.at < kept[kept.length - 1].at)) kept.push(p);
  }
  return kept.reverse();
}

/** Seconds between two readings a rate can be told from, else null. */
function between(before: number, after: number): number | null {
  const ms = after - before;
  return ms >= MIN_MS && ms <= GAP_MS ? ms / 1000 : null;
}

/** A value's change per second, signed. */
export function changeRate(before: { at: number; value: number }, after: { at: number; value: number }): number | null {
  const s = between(before.at, after.at);
  return s === null ? null : (after.value - before.value) / s;
}

/**
 * The rates between two readings. Device by device: one plugged in or out in between would otherwise bring everything it
 * ever counted into a single reading. A counter that went back (reset, or 32 bits gone round) is left out as well.
 */
export function ioRates(before: IoCounters, after: IoCounters): IoRates {
  const s = between(before.at, after.at);
  const rate = (a: Record<string, Pair> | null, b: Record<string, Pair> | null): Pair | null => {
    if (s === null || !a || !b) return null;
    let known = false;
    const sum: Pair = [0, 0];
    for (const [id, now] of Object.entries(b)) {
      const was = a[id];
      if (!was || now[0] < was[0] || now[1] < was[1]) continue;
      known = true;
      sum[0] += now[0] - was[0];
      sum[1] += now[1] - was[1];
    }
    return known ? [sum[0] / s, sum[1] / s] : null;
  };
  const only = (p: Pair | null) => p && { all: p };
  return { disk: rate(before.disks, after.disks), net: rate(before.nets, after.nets), paging: rate(only(before.paging), only(after.paging)) };
}

/** `share`: 0..1, shown in %. `size`: bytes, in GB. `bytes`: bytes per second, in MB/s. `bits`: bytes per second, in Mbit/s. */
export type Measure = 'share' | 'size' | 'bytes' | 'bits';
export type UnitKey = 'percent' | 'gb' | 'mbs' | 'gbs' | 'mbits' | 'gbits';
export interface Unit {
  key: UnitKey;
  /** How much of the raw value one of them is. */
  per: number;
}

/** The unit a value reads best in: a rate goes up to the giga from a thousand mega. */
export function unitFor(measure: Measure, value: number): Unit {
  const v = Math.abs(value);
  if (measure === 'share') return { key: 'percent', per: 0.01 };
  if (measure === 'size') return { key: 'gb', per: GB };
  if (measure === 'bytes') return v >= 1000 * MB ? { key: 'gbs', per: GB } : { key: 'mbs', per: MB };
  return v >= 1e9 / 8 ? { key: 'gbits', per: 1e9 / 8 } : { key: 'mbits', per: 1e6 / 8 };
}

/** The digits after the point a figure is worth: one under ten (and for a size in GB), none above, none for nothing. */
export function digitsFor(measure: Measure, shown: number): number {
  const v = Math.abs(shown);
  if (measure === 'share' || v < 0.05) return 0;
  return measure === 'size' || v < 9.95 ? 1 : 0;
}

/** The next round figure: 1, 2 or 5 and its powers of ten. */
export function roundUp(value: number): number {
  const ten = 10 ** Math.floor(Math.log10(value));
  // The margin: 0.3 / 0.1 is a hair over 3.
  const step = [1, 2, 5].find((n) => value <= n * ten * (1 + 1e-9)) ?? 10;
  return step * ten;
}

/** The least an automatic scale goes up to, in MB/s or Mbit/s: a machine at rest draws a flat line, not its noise. */
export const FLOOR = { disk: 1, net: 1, paging: 1, ramRate: 50 } as const;

/** The top of an automatic scale, in raw units: round in the unit it is shown in, and never under `floor` mega. */
export function autoTop(measure: 'bytes' | 'bits', values: Iterable<number>, floor: number): number {
  let most = 0;
  for (const v of values) most = Math.max(most, Math.abs(v));
  const unit = unitFor(measure, most);
  const low = floor * unitFor(measure, 0).per;
  if (most <= low) return low;
  // 1 000 mega is the giga's own first step.
  const top = roundUp(most / unit.per) * unit.per;
  return Math.max(low, top);
}
