import { spawn, type ChildProcess } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { arch } from 'node:os';
import { createInterface } from 'node:readline';
import { changeRate, ioRates, KEEP_MS, KEEP_POINTS, Ring, SAMPLE_MS, type IoCounters, type MachineHistoryView, type MachinePoint, type Pair } from '../shared/machineHistory';
import { shownMachine, type GpuView, type MachineView } from '../shared/services';
import { parseNvidiaSmi, SMI_FAILING_MS, SMI_MISSING_MS, SMI_WIN, type Machine } from './machine';
import { winJobs } from './winJobs';

// The machine over the last quarter of an hour, for the Services panel's gauges and curves.
//
// The cores, the RAM, the drives, the network and the pagination are recorded all the time: Node's own calls, /proc on
// Linux, and on Windows the helper the hub keeps anyway (winJobs.ts). No program is started for them, and the panel
// opens on what just happened rather than on empty curves. The NVIDIA cards need nvidia-smi: one, which repeats its
// reading by itself, from the panel's opening until a quarter of an hour after it closes. Never before: on a laptop,
// asking a resting card for its load keeps it awake.
//
// Nothing of this goes through the hub's snapshot, which would then travel (and be saved) at each reading.

/** The helper's answer (winJobs.ts, `Io`): `T ms;D drive read written;N card received sent;P read written;`. */
export function parseWinIo(out: string | null): IoCounters | null {
  const io: IoCounters = { at: NaN, disks: null, nets: null, paging: null };
  for (const part of (out ?? '').split(';')) {
    const [kind, ...cells] = part.trim().split(' ');
    const n = cells.map(Number);
    if (!n.length || !n.every(Number.isFinite)) continue;
    if (kind === 'T') io.at = n[0];
    else if (kind === 'D' && n.length === 3) (io.disks ??= {})[n[0]] = [n[1], n[2]];
    else if (kind === 'N' && n.length === 3) (io.nets ??= {})[n[0]] = [n[1], n[2]];
    else if (kind === 'P' && n.length === 2) io.paging = [n[0], n[1]];
  }
  return Number.isNaN(io.at) ? null : io;
}

/** Whole drives: a partition, a RAID or an encrypted volume counts again what its drive does. */
const DRIVE = /^(?:[shv]d[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const SECTOR = 512;

export function parseDiskstats(text: string): Record<string, Pair> | null {
  const disks: Record<string, Pair> = {};
  for (const line of text.split('\n')) {
    const c = line.trim().split(/\s+/);
    if (c.length >= 10 && DRIVE.test(c[2])) disks[c[2]] = [Number(c[5]) * SECTOR, Number(c[9]) * SECTOR];
  }
  return Object.keys(disks).length ? disks : null;
}

export function parseNetDev(text: string): Record<string, Pair> {
  const nets: Record<string, Pair> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([^:\s]+):\s*(.+)$/.exec(line);
    const c = m?.[2].trim().split(/\s+/) ?? [];
    if (m && c.length >= 9) nets[m[1]] = [Number(c[0]), Number(c[8])];
  }
  return nets;
}

/** Pages read back from swap and put in it. */
export function parseVmstat(text: string, pageSize: number): Pair | null {
  const of = (name: string) => new RegExp(`^${name} (\\d+)$`, 'm').exec(text)?.[1];
  const [back, away] = [of('pswpin'), of('pswpout')];
  return back === undefined || away === undefined ? null : [Number(back) * pageSize, Number(away) * pageSize];
}

async function linuxIo(): Promise<IoCounters> {
  const read = (file: string) => readFile(file, 'utf8').catch(() => '');
  const [disks, net, vm] = await Promise.all(['/proc/diskstats', '/proc/net/dev', '/proc/vmstat'].map(read));
  // A card of the computer has a device behind it; bridges, VPNs and containers, which count its bytes again, have none.
  const cards = await Promise.all(Object.entries(parseNetDev(net)).map(async (e) => ((await access(`/sys/class/net/${e[0]}/device`).then(() => true, () => false)) ? [e] : [])));
  const nets = Object.fromEntries(cards.flat());
  return {
    at: performance.now(),
    disks: parseDiskstats(disks),
    nets: Object.keys(nets).length ? nets : null,
    // The size of a page is a known one on these processors only.
    paging: arch() === 'x64' || arch() === 'ia32' ? parseVmstat(vm, 4096) : null,
  };
}

/** The system's counters; null where none is read (macOS: each would take a program started for it). */
function systemIo(): Promise<IoCounters | null> {
  if (process.platform === 'win32') return winJobs.io().then(parseWinIo);
  return process.platform === 'linux' ? linuxIo() : Promise.resolve(null);
}

const FOLLOW_ARGS = ['--query-gpu=count,name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits', '-l', String(SAMPLE_MS / 1000)];
/** Without a first answer by then, the panel is told that no card can be read. */
const FIRST_ANSWER_MS = 4_000;
/** Silent for that many checks in a row, nvidia-smi is stuck (its driver is). Counted, not timed: a sleep of the computer is one check. */
const CHECK_MS = 5_000;
const SILENT_CHECKS = 3;
/** The system's counters are waited for that long: the cores and the RAM are not held up by a helper that starts or is stuck. */
const IO_WAIT_MS = 1_000;

type Start = (file: string, args: string[]) => ChildProcess;
const startSmi: Start = (file, args) => spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * The NVIDIA cards, from one nvidia-smi that stays and repeats its reading, rather than one started for each. It ends
 * with `stop`; and with the hub, however it goes: on Windows at once, as any program Node starts and does not detach is
 * in a job that closes with it; elsewhere at its next line, which nobody reads any more.
 */
export class GpuFollower {
  private child: ChildProcess | null = null;
  private wanted = false;
  private gpus: GpuView[] | null | undefined = undefined;
  private readAt = 0;
  private retryAt = 0;
  private retry: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private check: NodeJS.Timeout | null = null;
  private silent = 0;
  /** Killed for its silence, and not ended yet: another one would only join it. */
  private stuck: ChildProcess | null = null;

  constructor(
    /** The first answer is in, or there is none to wait for. */
    private readonly onFirst: () => void = () => undefined,
    private readonly start: Start = startSmi,
    private readonly files = process.platform === 'win32' ? ['nvidia-smi', SMI_WIN] : ['nvidia-smi'],
  ) {}

  /** The last reading; null: no card can be read; undefined: not followed, or nothing recent. */
  latest(now = Date.now()): GpuView[] | null | undefined {
    if (!this.wanted || this.gpus === undefined) return undefined;
    return this.gpus === null || now - this.readAt <= 3 * SAMPLE_MS ? this.gpus : undefined;
  }

  /** Followed, its first answer not in yet. */
  waiting(): boolean {
    return this.wanted && this.gpus === undefined;
  }

  follow(): void {
    if (this.wanted) return;
    this.wanted = true;
    if (Date.now() < this.retryAt) this.failed(this.retryAt - Date.now());
    else this.launch(0);
  }

  stop(): void {
    this.wanted = false;
    this.gpus = undefined;
    for (const timer of [this.retry, this.first]) if (timer) clearTimeout(timer);
    this.retry = this.first = null;
    this.drop();
  }

  private drop(): ChildProcess | null {
    if (this.check) clearInterval(this.check);
    this.check = null;
    const child = this.child;
    this.child = null;
    child?.kill();
    return child;
  }

  private answer(gpus: GpuView[] | null): void {
    const first = this.gpus === undefined;
    this.gpus = gpus;
    this.readAt = Date.now();
    this.silent = 0;
    if (this.first) clearTimeout(this.first);
    this.first = null;
    if (first) this.onFirst();
  }

  private failed(ms: number): void {
    this.retryAt = Date.now() + ms;
    this.answer(null);
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => this.wanted && this.launch(0), ms);
    this.retry.unref();
  }

  private launch(n: number): void {
    const file = this.files[n];
    // Nowhere: looked for again later (a driver installed meanwhile).
    if (!file) return this.failed(SMI_MISSING_MS);
    if (this.stuck) return this.failed(SMI_FAILING_MS);
    let child: ChildProcess;
    try {
      child = this.start(file, FOLLOW_ARGS);
    } catch {
      return this.failed(SMI_FAILING_MS);
    }
    this.child = child;
    child.unref();
    (child.stdout as unknown as { unref?(): void } | null)?.unref?.();
    if (this.gpus === undefined && !this.first) {
      this.first = setTimeout(() => this.gpus === undefined && this.answer(null), FIRST_ANSWER_MS);
      this.first.unref();
    }
    this.silent = 0;
    if (this.check) clearInterval(this.check);
    this.check = setInterval(() => {
      if (++this.silent < SILENT_CHECKS) return;
      this.stuck = this.drop();
      this.failed(SMI_FAILING_MS);
    }, CHECK_MS);
    this.check.unref();
    let over = false;
    const gone = (missing: boolean) => {
      if (this.stuck === child) this.stuck = null;
      if (over) return;
      over = true;
      if (this.child !== child) return;
      this.drop();
      if (missing) this.launch(n + 1);
      else this.failed(SMI_FAILING_MS);
    };
    child.on('error', (err: NodeJS.ErrnoException) => gone(err.code === 'ENOENT'));
    child.on('exit', () => gone(false));
    // One line per card, each starting with how many there are: a reading is complete once they are all in.
    let lines: string[] = [];
    if (child.stdout)
      createInterface({ input: child.stdout }).on('line', (line) => {
        const m = /^\s*(\d+)\s*,(.*)$/.exec(line);
        if (!m || this.child !== child) return;
        lines.push(m[2]);
        if (lines.length < Number(m[1])) return;
        const gpus = parseNvidiaSmi(lines.join('\n'));
        lines = [];
        this.answer(gpus.length ? gpus : null);
      });
  }
}

type Followed = Pick<GpuFollower, 'latest' | 'waiting' | 'follow' | 'stop'>;

interface Options {
  /** A reading of the cores and the RAM. */
  glance: () => MachineView;
  io?: () => Promise<IoCounters | null>;
  gpus?: Followed;
  everyMs?: number;
  ioWaitMs?: number;
  /** How long the cards are still followed once the panel is closed: opened again meanwhile, its curves have no hole. */
  lingerMs?: number;
}

export class MachineHistory {
  private readonly points = new Ring<MachinePoint>(KEEP_POINTS);
  private readonly gpus: Followed;
  private timer: NodeJS.Timeout | null = null;
  private linger: NodeJS.Timeout | null = null;
  private busy = false;
  private watched = false;
  private lastIo: IoCounters | null = null;
  /** The counters asked for and not in yet, then those that came in since the last reading. */
  private asking: Promise<void> | null = null;
  private newIo: IoCounters | null = null;
  private seen: MachineView | null = null;
  private cards: MachineHistoryView['cards'] = [];
  private gauges = '';

  constructor(
    /** The gauges' figures, when one they show moved. */
    private readonly sendGauges: (m: MachineView) => void,
    private readonly sendHistory: (h: MachineHistoryView) => void,
    private readonly opts: Options,
  ) {
    this.gpus = opts.gpus ?? new GpuFollower(() => this.showGauges());
  }

  /** The history of this computer, its cards' readings shared with what else asks for them. */
  static of(machine: Machine, sendGauges: (m: MachineView) => void, sendHistory: (h: MachineHistoryView) => void): MachineHistory {
    const history = new MachineHistory(sendGauges, sendHistory, { glance: () => machine.glance() });
    machine.liveGpus = () => history.gpus.latest();
    return history;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.read(), this.opts.everyMs ?? SAMPLE_MS);
    this.timer.unref();
    void this.read();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.linger) clearTimeout(this.linger);
    this.timer = this.linger = null;
    this.watched = false;
    this.gpus.stop();
  }

  /** The panel opened (or its page was loaded again): what is known goes at once, then each reading. */
  watch(on: boolean): void {
    if (!on && !this.watched) return;
    this.watched = on;
    if (this.linger) clearTimeout(this.linger);
    this.linger = null;
    if (!on) {
      this.linger = setTimeout(() => this.gpus.stop(), this.opts.lingerMs ?? KEEP_MS);
      this.linger.unref();
      return;
    }
    this.gauges = '';
    this.gpus.follow();
    this.send(true, this.points.list());
    this.showGauges();
  }

  /**
   * Asks for the counters, one request at a time, and waits a little for them. Those that come later serve the next
   * reading, which does not wait for them again.
   */
  private async counters(): Promise<IoCounters | null> {
    const late = this.asking !== null;
    this.asking ??= (this.opts.io ?? systemIo)()
      .then((io) => void (this.newIo = io), () => undefined)
      .finally(() => (this.asking = null));
    if (!late) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.asking, new Promise<void>((ok) => (timer = setTimeout(ok, this.opts.ioWaitMs ?? IO_WAIT_MS)))]);
      clearTimeout(timer);
    }
    const io = this.newIo;
    this.newIo = null;
    return io;
  }

  private async read(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const m = this.opts.glance();
      this.seen = m;
      this.showGauges();
      const io = await this.counters();
      if (!this.timer) return;
      const before = this.points.last();
      const gpus = this.gpus.latest(m.at);
      if (gpus) this.cards = gpus.map((g) => ({ name: g.name, vramTotal: g.vramTotal }));
      const rates = this.lastIo && io ? ioRates(this.lastIo, io) : { disk: null, net: null, paging: null };
      if (io) this.lastIo = io;
      const point: MachinePoint = {
        at: m.at,
        cpu: m.cpu,
        ram: m.ramUsed,
        ramRate: before ? changeRate({ at: before.at, value: before.ram }, { at: m.at, value: m.ramUsed }) : null,
        gpus: gpus ? gpus.map((g) => ({ load: g.load, vram: g.vramUsed })) : null,
        ...rates,
      };
      this.points.push(point);
      if (!this.watched) return;
      this.send(false, [point]);
      this.showGauges();
    } finally {
      this.busy = false;
    }
  }

  private send(reset: boolean, points: MachinePoint[]): void {
    this.sendHistory({ reset, points, ramTotal: this.seen?.ramTotal ?? 0, cards: this.cards });
  }

  /** Once the cards answered (or cannot): the panel would otherwise say, for a moment, that there is none. */
  private showGauges(): void {
    if (!this.watched || !this.seen || this.gpus.waiting()) return;
    const shown = shownMachine({ ...this.seen, gpus: this.gpus.latest() ?? null });
    const text = JSON.stringify(shown);
    if (text === this.gauges) return;
    this.gauges = text;
    this.sendGauges(shown);
  }
}
