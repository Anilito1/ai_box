import { execFile } from 'node:child_process';
import { cpus, freemem, totalmem } from 'node:os';
import { shownMachine, type GpuView, type MachineView } from '../shared/services';

// What the computer has left: the cores, the RAM, and the NVIDIA cards' memory and load (nvidia-smi). Read only when
// someone asks: a heavy job about to start, the window's Services panel open, a tool. The cores and the RAM cost
// nothing to read; nvidia-smi is a program, run at most every few seconds, and not looked for again for a while once
// it is known to be missing.

const SMI_ARGS = ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];
/** Where NVIDIA's older Windows drivers put it, outside the PATH. */
const SMI_WIN = 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe';
const SMI_TIMEOUT_MS = 4_000;
/** Missing (no NVIDIA card or driver): looked for again after this long. Failing: after a minute. */
const SMI_MISSING_MS = 10 * 60_000;
const SMI_FAILING_MS = 60_000;
const MIB = 1024 ** 2;

/** nvidia-smi's CSV, one card a line: `name, load %, used MiB, total MiB`. A card it cannot read a figure of says `[N/A]`. */
export function parseNvidiaSmi(out: string): GpuView[] {
  const gpus: GpuView[] = [];
  for (const line of out.split(/\r?\n/)) {
    const cells = line.split(',').map((c) => c.trim());
    if (cells.length < 4) continue;
    const [name, load, used, total] = [cells.slice(0, cells.length - 3).join(','), ...cells.slice(-3)];
    const num = (v: string) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
    const vramTotal = num(total);
    if (!name || vramTotal === null) continue;
    const l = num(load);
    gpus.push({ name, load: l === null ? null : Math.min(1, l / 100), vramUsed: (num(used) ?? 0) * MIB, vramTotal: vramTotal * MIB });
  }
  return gpus;
}

interface Times {
  idle: number;
  total: number;
}
const cpuTimes = (): Times =>
  cpus().reduce(
    (acc, c) => {
      const { user, nice, sys, idle, irq } = c.times;
      return { idle: acc.idle + idle, total: acc.total + user + nice + sys + idle + irq };
    },
    { idle: 0, total: 0 },
  );
/** The share of the cores busy between two readings; null when they are too close to tell. */
export const busyShare = (before: Times, after: Times): number | null => {
  const total = after.total - before.total;
  return total > 0 ? Math.min(1, Math.max(0, 1 - (after.idle - before.idle) / total)) : null;
};

type Smi = (file: string, args: string[]) => Promise<{ out: string } | { missing: boolean }>;
const runSmi: Smi = (file, args) =>
  new Promise((done) =>
    execFile(file, args, { timeout: SMI_TIMEOUT_MS, windowsHide: true }, (err, out) => {
      if (!err) return done({ out: String(out) });
      done({ missing: (err as NodeJS.ErrnoException).code === 'ENOENT' });
    }),
  );

/**
 * The memory a program can still get. What macOS calls free leaves out the pages its caches hold and give back on
 * demand: a Mac at rest would look full. Elsewhere `freemem` already counts them.
 */
export function freeRam(platform: string, available: (() => number) | null = process.availableMemory?.bind(process) ?? null, free: () => number = freemem): number {
  return platform === 'darwin' && available ? available() : free();
}

/**
 * The Services panel's gauges: a reading every few seconds while the panel is open, on a channel of their own and only
 * when a figure it shows moved. Never through the hub's snapshot, which would then travel (and be saved) at each one.
 */
export class MachineWatch {
  private timer: NodeJS.Timeout | null = null;
  private last = '';

  constructor(
    private readonly machine: Pick<Machine, 'sample'>,
    private readonly send: (m: MachineView) => void,
    private readonly everyMs = 3_000,
  ) {}

  set(on: boolean): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.last = '';
    if (!on) return;
    const tick = () =>
      void this.machine.sample(1_000).then(
        (m) => {
          const shown = shownMachine(m);
          const text = JSON.stringify(shown);
          if (!this.timer || text === this.last) return;
          this.last = text;
          this.send(shown);
        },
        () => undefined,
      );
    this.timer = setInterval(tick, this.everyMs);
    this.timer.unref();
    tick();
  }
}

export class Machine {
  private times = cpuTimes();
  private timesAt = Date.now();
  private cpu: number | null = null;
  private last: MachineView | null = null;
  private inflight: Promise<MachineView> | null = null;
  private smiFile = 'nvidia-smi';
  private smiAfter = 0;
  private gpus: GpuView[] | null = null;

  constructor(private readonly opts: { smi?: Smi; platform?: NodeJS.Platform } = {}) {}

  /** The last reading, if any. */
  latest(): MachineView | null {
    return this.last;
  }

  /** A reading at most `maxAgeMs` old: the last one, or a new one (one at a time). */
  sample(maxAgeMs = 3_000): Promise<MachineView> {
    if (this.last && Date.now() - this.last.at <= maxAgeMs) return Promise.resolve(this.last);
    this.inflight ??= this.read().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async read(): Promise<MachineView> {
    const now = Date.now();
    const times = cpuTimes();
    // Readings a few hundred milliseconds apart say little: the share of before stands.
    if (now - this.timesAt >= 500) {
      this.cpu = busyShare(this.times, times) ?? this.cpu;
      this.times = times;
      this.timesAt = now;
    }
    if (now >= this.smiAfter) this.gpus = await this.readGpus(now);
    const ramTotal = totalmem();
    this.last = { at: Date.now(), cpu: this.cpu, cores: cpus().length, ramUsed: ramTotal - freeRam(this.opts.platform ?? process.platform), ramTotal, gpus: this.gpus };
    return this.last;
  }

  private async readGpus(now: number): Promise<GpuView[] | null> {
    const smi = this.opts.smi ?? runSmi;
    const win = (this.opts.platform ?? process.platform) === 'win32';
    for (const file of win && this.smiFile !== SMI_WIN ? [this.smiFile, SMI_WIN] : [this.smiFile]) {
      const r = await smi(file, SMI_ARGS);
      if ('out' in r) {
        this.smiFile = file;
        const gpus = parseNvidiaSmi(r.out);
        return gpus.length > 0 ? gpus : null;
      }
      if (!r.missing) {
        this.smiAfter = now + SMI_FAILING_MS;
        return null;
      }
    }
    // Not there: none of the places it lives in. Looked for again later (a driver installed meanwhile).
    this.smiAfter = now + SMI_MISSING_MS;
    this.smiFile = 'nvidia-smi';
    return null;
  }
}
