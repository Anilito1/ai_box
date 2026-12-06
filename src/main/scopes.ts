import { execFile } from 'node:child_process';
import { totalmem } from 'node:os';
import type { MemoryCaps } from '../shared/types';

// Linux: each session's program, and all it starts (builds, dev servers, test browsers), runs in a systemd scope of its
// own, capped, in one slice for all sessions, capped too. A build that takes all the memory has its largest process
// ended, or its scope by systemd-oomd, never the hub's scope with every session in it. The program is moved there just
// after it started, by systemd's user manager (as Windows puts it in a job): where that cannot be reached (no systemd,
// no session bus, a hub started outside the user's own services), it runs as before.

export const MEMORY_CAPS_DEFAULTS: MemoryCaps = { sessionHigh: 40, sessionMax: 50, allHigh: 70, allMax: 80 };
export const SESSIONS_SLICE = 'app-aibox.slice';
const KEYS = ['sessionHigh', 'sessionMax', 'allHigh', 'allMax'] as const;
const UNLIMITED = '18446744073709551615';
const CALL = ['--user', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager'];
const TIMEOUT_MS = 5_000;

export const isMemoryCaps = (v: unknown): v is MemoryCaps => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return KEYS.every((k) => Number.isInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) <= 100);
};

/** A cap in bytes as systemd takes it; 0 % is none. */
const bytes = (pct: number, total: number) => (pct > 0 ? String(Math.floor((total * pct) / 100)) : UNLIMITED);

/** busctl's arguments: the caps of the slice of all sessions, for this boot only. */
export const sliceArgs = (caps: MemoryCaps, total: number) => [
  ...CALL,
  'SetUnitProperties',
  'sba(sv)',
  SESSIONS_SLICE,
  'true',
  '2',
  ...['MemoryHigh', 't', bytes(caps.allHigh, total)],
  ...['MemoryMax', 't', bytes(caps.allMax, total)],
];

/** busctl's arguments: a running process moved into a new scope of the sessions' slice, capped, forgotten once it ends. */
export const scopeArgs = (unit: string, pid: number, caps: MemoryCaps, total: number) => [
  ...CALL,
  'StartTransientUnit',
  'ssa(sv)a(sa(sv))',
  unit,
  'fail',
  '5',
  ...['PIDs', 'au', '1', String(pid)],
  ...['Slice', 's', SESSIONS_SLICE],
  ...['CollectMode', 's', 'inactive-or-failed'],
  ...['MemoryHigh', 't', bytes(caps.sessionHigh, total)],
  ...['MemoryMax', 't', bytes(caps.sessionMax, total)],
  '0',
];

/** A scope's name: unique, of the characters systemd keeps as they are (its control group ends with it). */
export const scopeName = (pid: number, now: number) => `aibox-${pid}-${now.toString(36)}.scope`;

/** Whether a process's control groups (/proc/<pid>/cgroup, whole) put it in this scope. */
export const inScope = (cgroup: string, scope: string) => cgroup.split('\n').some((line) => line.endsWith(`/${scope}`));

/** true: done; false: refused; null: busctl is not there. */
const busctl = (args: string[]) =>
  new Promise<boolean | null>((resolve) => execFile('busctl', args, { timeout: TIMEOUT_MS }, (err) => resolve(err ? ((err as NodeJS.ErrnoException).code === 'ENOENT' ? null : false) : true)));

let usable = process.platform === 'linux';
let slice: { caps: string; done: Promise<boolean | null> } | null = null;

/** Moves a session's program into a capped scope of its own, `unit`: false when it stays where it is. */
export async function contain(unit: string, pid: number, caps: MemoryCaps): Promise<boolean> {
  if (!usable) return false;
  const total = totalmem();
  // Caps changed in the settings apply from the next program on; a slice not capped is tried again then too.
  const key = JSON.stringify([caps.allHigh, caps.allMax]);
  if (slice?.caps !== key) slice = { caps: key, done: busctl(sliceArgs(caps, total)) };
  const capped = await slice.done;
  if (capped === false) slice = null;
  const done = capped === null ? null : await busctl(scopeArgs(unit, pid, caps, total));
  if (done === null) usable = false;
  return done === true;
}
