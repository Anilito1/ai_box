// Background services and jobs the hub runs for the sessions, and the machine they run on: what the window, the tools
// and the hub share (main/services.ts runs them, main/machine.ts measures the machine). Pure: no Node, no DOM.

/** A server answers on a port until it is stopped or its life ends; a job runs to its end. */
export type ServiceKind = 'server' | 'job';
/** What a heavy job loads: one of each at a time, and only with the memory to spare. */
export type HeavyKind = 'gpu' | 'cpu';
/** How long a server lives: half an hour, two hours, or until it is stopped. A job has no life: it ends. */
export type ServiceLife = '30m' | '2h' | 'stop';
/** Why a service is over: it ended on its own, someone stopped it, its life ran out, the hub lost it, or it never left the queue. */
export type ServiceEnd = 'exited' | 'stopped' | 'expired' | 'lost' | 'cancelled';
/** What a heavy job waits on before it starts: another job holding the lock, or the machine's room. */
export type WaitReason = 'gpu-lock' | 'cpu-lock' | 'ram' | 'vram' | 'cpu';

export interface ServiceView {
  id: string;
  name: string;
  /** Session that asked for it, by name. */
  owner: string;
  /** Its owner is closed (or gone): the service stays, and says so. */
  ownerClosed?: boolean;
  command: string;
  cwd: string;
  kind: ServiceKind;
  heavy: HeavyKind | null;
  /** The computer does not go to sleep while it runs. */
  long: boolean;
  /** Below-normal priority, for it and what it starts. */
  low: boolean;
  /** The thread count given to the usual compute libraries (OMP_NUM_THREADS and the like); null: theirs. */
  threads: number | null;
  /** What a heavy job says it needs, in GB, on top of the reserve the hub keeps. */
  needRamGb: number | null;
  needVramGb: number | null;
  port: number | null;
  url: string | null;
  /** The hub's runner process, the root of its tree; null while queued. */
  pid: number | null;
  createdAt: number;
  startedAt: number | null;
  /** Epoch ms of a server's end; null: until it is stopped (and always for a job). */
  endsAt: number | null;
  /** A server asked to go on when the app closes: the others end with it. A job goes on whatever this says. */
  keep: boolean;
  state: 'queued' | 'running' | 'ended';
  /**
   * Queued: what it waits on, and the detail: who holds the lock, how much must be free. Never the figure of the
   * moment: this travels with the hub's snapshot and is saved, and a figure would do both at each reading.
   */
  waiting?: { why: WaitReason; detail: string };
  end?: { why: ServiceEnd; code: number | null; at: number };
}

export interface GpuView {
  name: string;
  /** Share of the GPU busy, 0..1; null when the driver does not say. */
  load: number | null;
  /** Bytes. */
  vramUsed: number;
  vramTotal: number;
}

export interface MachineView {
  at: number;
  /** Share of every core busy since the sample before, 0..1; null for the first sample. */
  cpu: number | null;
  cores: number;
  /** Bytes. */
  ramUsed: number;
  ramTotal: number;
  /** NVIDIA cards (nvidia-smi); null: none can be read on this computer. */
  gpus: GpuView[] | null;
}

export const GB = 1024 ** 3;

/** The room the hub keeps free for the user's own work (and the display, which a GPU may drive) before a heavy job starts. */
export interface Room {
  /** RAM left free, bytes: at least this, or this share of the total when larger. */
  ramReserve: number;
  ramReserveShare: number;
  vramReserve: number;
  /** A heavy CPU job waits while the cores are busier than this. */
  cpuBusy: number;
}
export const ROOM: Room = { ramReserve: 3 * GB, ramReserveShare: 0.12, vramReserve: 1 * GB, cpuBusy: 0.85 };
/** A heavy job that started this recently may not hold its memory yet: what it said it needs counts as taken. */
export const SETTLE_MS = 2 * 60_000;

const gb = (bytes: number) => (bytes / GB).toFixed(1);

/**
 * Whether a heavy job can start now, else what it waits on: one heavy job of each kind at a time (a GPU that also drives
 * the display, the cores of everyone), enough RAM (and VRAM for a GPU job) beside the reserve, cores not already
 * saturated for a CPU job. A light service always starts. Without a GPU reading, the GPU lock alone holds.
 */
export function admit(job: Pick<ServiceView, 'heavy' | 'needRamGb' | 'needVramGb'>, running: ServiceView[], m: MachineView | null, room: Room = ROOM, now = Date.now()): ServiceView['waiting'] | null {
  if (!job.heavy) return null;
  const holder = running.find((s) => s.state === 'running' && s.heavy === job.heavy);
  if (holder) return { why: job.heavy === 'gpu' ? 'gpu-lock' : 'cpu-lock', detail: `${holder.name} (${holder.owner})` };
  if (!m) return null;
  const settling = running.filter((s) => s.state === 'running' && s.heavy && s.startedAt !== null && now - s.startedAt < SETTLE_MS);
  const ramClaimed = settling.reduce((sum, s) => sum + (s.needRamGb ?? 0) * GB, 0);
  const ramFree = m.ramTotal - m.ramUsed - ramClaimed;
  const ramNeed = (job.needRamGb ?? 0) * GB + Math.max(room.ramReserve, m.ramTotal * room.ramReserveShare);
  if (ramFree < ramNeed) return { why: 'ram', detail: gb(ramNeed) };
  if (job.heavy === 'gpu' && m.gpus && m.gpus.length > 0) {
    const vramClaimed = settling.filter((s) => s.heavy === 'gpu').reduce((sum, s) => sum + (s.needVramGb ?? 0) * GB, 0);
    const vramFree = Math.max(...m.gpus.map((g) => g.vramTotal - g.vramUsed)) - vramClaimed;
    const vramNeed = (job.needVramGb ?? 0) * GB + room.vramReserve;
    if (vramFree < vramNeed) return { why: 'vram', detail: gb(vramNeed) };
  }
  if (job.heavy === 'cpu' && m.cpu !== null && m.cpu >= room.cpuBusy) return { why: 'cpu', detail: `${Math.round(room.cpuBusy * 100)}%` };
  return null;
}

/** The variables the usual compute libraries and build tools read for their thread count (BLAS, OpenMP, Rust, Go...). */
export const THREAD_VARS = [
  'OMP_NUM_THREADS',
  'MKL_NUM_THREADS',
  'OPENBLAS_NUM_THREADS',
  'NUMEXPR_NUM_THREADS',
  'NUMEXPR_MAX_THREADS',
  'VECLIB_MAXIMUM_THREADS',
  'BLIS_NUM_THREADS',
  'RAYON_NUM_THREADS',
  'TF_NUM_INTRAOP_THREADS',
  'GOMAXPROCS',
  'JULIA_NUM_THREADS',
  'CMAKE_BUILD_PARALLEL_LEVEL',
  'CARGO_BUILD_JOBS',
] as const;
export const threadEnv = (n: number): Record<string, string> => Object.fromEntries(THREAD_VARS.map((v) => [v, String(n)]));
/** A heavy job left to choose takes half the cores: the other half stays for the user and the sessions. */
export const heavyThreads = (cores: number) => Math.max(1, Math.floor(cores / 2));

/** A short name for a command: its first words, without the path of the program. */
export function nameOf(command: string): string {
  const m = /^\s*(?:"([^"]*)"|'([^']*)'|(\S+))(.*)$/s.exec(command);
  if (!m) return 'service';
  const program = (m[1] ?? m[2] ?? m[3] ?? '').split(/[\\/]/).pop() ?? '';
  return [program, ...m[4].trim().split(/\s+/).slice(0, 2)].filter(Boolean).join(' ').slice(0, 40) || 'service';
}

/** The port of a localhost URL (its default one when it names none), or null. */
export function portOfUrl(url: string): number | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

/** Only a link to this computer is shown as a link. */
export const isLocalUrl = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);

/** A reading as the gauges show it: whole percents and tenths of GB, so that two alike are the same. */
export function shownMachine(m: MachineView): MachineView {
  const share = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
  const size = (bytes: number) => Math.round((bytes / GB) * 10) * (GB / 10);
  const gpus = m.gpus && m.gpus.map((g) => ({ ...g, load: share(g.load), vramUsed: size(g.vramUsed) }));
  return { ...m, at: 0, cpu: share(m.cpu), ramUsed: size(m.ramUsed), gpus };
}

/** Busy shares a gauge tints: warn from 75 %, danger from 90 %. */
export const gaugeTone = (share: number) => (share >= 0.9 ? 'danger' : share >= 0.75 ? 'warn' : '');
