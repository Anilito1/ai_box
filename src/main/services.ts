import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { admit, heavyThreads, isLocalUrl, nameOf, portOfUrl, threadEnv, type HeavyKind, type MachineView, type Room, type ServiceLife, type ServiceView } from '../shared/services';
import { leftBehind, listProcs, type CliProc, type Proc } from './procTree';
import { realPath, samePath } from './repos';
import { alive } from './updateExec';

// Background services and jobs the hub runs for the sessions (a dev server, a model test, a scan): outside the session
// that asked, so that they outlive its turn, its close, and the hub itself. Each one runs under a small runner of the
// hub's (RUNNER): the runner sets its priority, sends its output to a log file and writes its exit code, so a hub
// started again finds every one of them still running (attach) or learns how it ended.
//
// The app closed for good, jobs go on; servers end with it (close), unless they were asked to stay (`keep`). Heavy
// jobs wait their turn; whoever wants one at once starts it all the same (`now`, startNow).
//
// What a start decides on (the limits, the port, the locks) is read and acted on without an await in between: two
// starts at once, or a stop while the machine is being measured, never both go through.
//
// Windows: the runner is the computer's own Node.js where there is one, not the hub's Electron: a running program's
// files cannot be replaced, and an update of the hub replaces Electron's. The runner itself has no console; the
// command it starts gets one without a window, which everything under it shares: no window ever opens.

export const SERVICE_LIFE_MS: Record<ServiceLife, number | null> = { '30m': 30 * 60_000, '2h': 2 * 3_600_000, stop: null };
/** Servers running at once, and jobs queued or running: a pile of jobs never keeps a server from starting. */
export const SERVERS_MAX = 12;
export const JOBS_MAX = 16;
/** Ended ones kept, with their logs, for this long and up to this many. */
const KEPT_MS = 3 * 24 * 3_600_000;
const KEPT_MAX = 30;
/** How long a start waits for a server's port to answer. */
const READY_MS = 20_000;
/** A job that ends this fast ends in its start's answer. */
const JOB_GLANCE_MS = 1_200;
/** Each log file up to this size; the one before is kept beside it (`.1`). */
const LOG_MAX = 4 * 1024 * 1024;
/** How often a service of an earlier run of the hub (no child to hear from) is looked at, and the queue tried. */
const POLL_MS = 5_000;
const KILL_AFTER_MS = 3_000;
/** The hub ends a server at the end of its life; its runner does, this much later, when the hub is closed. */
const LIFE_GRACE_MS = 15_000;
/** The hub stamps a runner when spawn() returns, a moment after the system created it. */
const STAMP_SLACK_MS = 5_000;
/** A registry another program holds for a moment (an antivirus) is read again, this long apart. */
const REGISTRY_RETRY_MS = 200;
const REGISTRY_TRIES = 5;

export type ServiceProblem = 'port' | 'dir' | 'url' | 'ours' | 'busy' | 'full' | 'fullJobs' | 'exited' | 'unknown' | 'ambiguous' | 'notQueued' | 'over' | 'alive' | 'left' | 'runtime';
export class ServiceError extends Error {
  constructor(readonly problem: ServiceProblem, readonly detail = '') {
    super(detail ? `${problem}: ${detail}` : problem);
  }
}

export interface StartRequest {
  command: string;
  cwd: string;
  /** Session that asks, by name. */
  owner: string;
  name?: string | null;
  /** A server: PORT is set to it, and the start waits for it to answer. */
  port?: number | null;
  url?: string | null;
  /** A server's life (2 h when not given); a job has none. */
  life?: ServiceLife | null;
  /** A server that goes on when the app closes; a job always does. */
  keep?: boolean | null;
  heavy?: HeavyKind | null;
  long?: boolean | null;
  /** Below-normal priority; a heavy job's default. */
  low?: boolean | null;
  threads?: number | null;
  needRamGb?: number | null;
  needVramGb?: number | null;
  /** A heavy job starts at once, in spite of the locks and of the memory left, instead of waiting for its turn. */
  now?: boolean | null;
}

export interface StartResult {
  service: ServiceView;
  /** listening: the port answers; starting: not yet; running: a job under way; ended: a job already over; queued. */
  outcome: 'listening' | 'starting' | 'running' | 'ended' | 'queued';
  /** The last lines of its log, when they say something about the start. */
  output: string;
}

/** What the registry keeps of a service, beside what the window shows. */
interface Rec extends ServiceView {
  life: ServiceLife | null;
  /** Ended by the hub (stop, end of life, cancel), not by itself. */
  stopping?: 'stopped' | 'expired';
  /** The master was told its owner is closed. */
  toldClosed?: boolean;
}

interface Live {
  timer: NodeJS.Timeout | null;
  /** A child of this run of the hub: its exit is heard. Otherwise one of an earlier run, looked at every few seconds. */
  child: boolean;
}

/** The hub's runner: one command, its output to a log file (with one older file beside it), its exit code to a file. */
export const RUNNER = `'use strict';
// The AI Box's service runner (src/main/services.ts): runs one command for the hub, its output to a log file, its
// exit code to a file. Started again by nothing: the hub reads both.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (spec.low) {
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) {}
}
const env = Object.assign({}, process.env);
for (const k of spec.unset || []) delete env[k];
let fd = fs.openSync(spec.log, 'a');
let size = fs.fstatSync(fd).size;
const write = (chunk) => {
  if (size + chunk.length > spec.maxLog) {
    try { fs.closeSync(fd); fs.renameSync(spec.log, spec.log + '.1'); } catch (e) {}
    fd = fs.openSync(spec.log, 'a');
    size = 0;
  }
  try { fs.writeSync(fd, chunk); size += chunk.length; } catch (e) {}
};
let done = false;
const leave = (code, signal, why) => {
  try { fs.writeFileSync(spec.exit, JSON.stringify({ code: typeof code === 'number' ? code : null, signal: signal || null, why: why, at: Date.now() })); } catch (e) {}
};
const finish = (code, signal) => {
  if (done) return;
  done = true;
  leave(code, signal, 'exited');
  process.exit(typeof code === 'number' ? code : 1);
};
// The shell that runs the command, and when it ended: a program it left behind (start /b) still names it as its parent.
const startedAt = Date.now();
const child = spawn(spec.command, { cwd: spec.cwd, env: env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const shell = (endedAt) => {
  if (!child.pid || !spec.shell) return;
  try { fs.writeFileSync(spec.shell, JSON.stringify({ pid: child.pid, startedAt: startedAt, endedAt: endedAt })); } catch (e) {}
};
shell(null);
child.on('exit', () => shell(Date.now()));
child.stdout.on('data', write);
child.stderr.on('data', write);
child.on('error', (err) => { write(Buffer.from('\\n' + err.message + '\\n')); finish(null, null); });
child.on('close', finish);
// The hub ends a server at the end of its life; closed, it cannot: the runner does, a moment later.
if (spec.life) setTimeout(() => {
  if (done) return;
  done = true;
  leave(null, null, 'expired');
  if (process.platform === 'win32') {
    const kill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    kill.on('error', () => process.exit(1));
    kill.on('close', () => process.exit(1));
    return;
  }
  const group = (sig) => { try { process.kill(-process.pid, sig); } catch (e) {} };
  setTimeout(() => group('SIGKILL'), 3000);
  group('SIGTERM');
}, spec.life);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch (e) {} });
`;

const answers = (port: number, host: string) =>
  new Promise<boolean>((done) => {
    const sock = connect({ port, host });
    const end = (ok: boolean) => (sock.destroy(), done(ok));
    sock.setTimeout(500, () => end(false));
    sock.once('connect', () => end(true));
    sock.once('error', () => end(false));
  });
const canListen = (port: number) =>
  new Promise<boolean>((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen(port, () => probe.close(() => done(true)));
  });
/** Something answers on the port (IPv4 or IPv6 loopback): a server is up there. */
export const portAnswers = async (port: number) => (await Promise.all([answers(port, '127.0.0.1'), answers(port, '::1')])).some(Boolean);
/** The port is taken: something answers on it, or the system refuses to give it. */
export const portBusy = async (port: number) => (await portAnswers(port)) || !(await canListen(port));

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
/** The end of a file, at most `bytes` of it, as text. */
function tail(path: string, bytes: number): string {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return '';
  }
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    // Cut inside: the first line is a part of one.
    return len < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/** The last `lines` lines of a log (colours taken out, each line cut at 400 characters), those with `filter` when given. */
export function logLines(text: string, lines: number, filter = ''): string[] {
  const needle = filter.toLowerCase();
  const all = text
    .replace(ANSI, '')
    .split(/\r?\n|\r(?!\n)/)
    .map((l) => l.trimEnd())
    .filter((l) => l && (!needle || l.toLowerCase().includes(needle)));
  return all.slice(-lines).map((l) => (l.length > 400 ? `${l.slice(0, 400)}…` : l));
}

/** The Node.js a runner runs on, and what its environment needs for it. */
export interface Runtime {
  file: string;
  env: Record<string, string>;
}

/**
 * Plain Node.js (tests, a hub run by node) is its own runner. In Electron: on Windows the computer's own Node.js (found
 * in the PATH the sessions get), which updates never replace; else, or without one, Electron run as Node.js.
 */
export async function defaultRuntime(env: Record<string, string>): Promise<Runtime> {
  if (!process.versions.electron) return { file: process.execPath, env: {} };
  if (process.platform === 'win32') {
    const found = await new Promise<string>((done) =>
      execFile('node', ['-p', 'process.execPath'], { env, timeout: 15_000, windowsHide: true }, (err, out) => done(err ? '' : String(out).trim())),
    );
    if (found && existsSync(found)) return { file: found, env: {} };
  }
  return { file: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const view = (r: Rec): ServiceView => {
  const { life: _life, stopping: _stopping, toldClosed: _told, ...v } = r;
  return v;
};

export class Services {
  private recs: Rec[] = [];
  private readonly live = new Map<string, Live>();
  private poll: NodeJS.Timeout | null = null;
  private awake = false;
  private runtime: Promise<Runtime> | null = null;
  /** The hub quits: nothing starts any more. */
  private closed = false;
  /** The services of the last run taken up: a start or a stop waits for it. */
  private attached: Promise<void> = Promise.resolve();
  /** The last run's registry is not read yet: it is not written over. */
  private unread = false;
  /** Those that ended while the hub was closed, not told yet (endedAway). */
  private away: Rec[] = [];
  /** Being taken up: listed as the last run left them, none of their PIDs checked yet. */
  private taking = false;
  /** Starts not answered yet: a service that ends meanwhile is told by the start itself, once. */
  private readonly starting = new Set<string>();
  private readonly registry: string;

  constructor(
    private readonly opts: {
      /** Where the registry, the logs and the runner live. */
      dir: string;
      env: () => Record<string, string>;
      machine: { sample(maxAgeMs?: number): Promise<MachineView> };
      /** The list changed: the windows show it. */
      changed: () => void;
      /** A service ended (`why`), with the last lines of its log. Not for one found ended when the hub starts. */
      ended?: (v: ServiceView, output: string) => void;
      /** A queued job started, after waiting `waitedMs`. */
      started?: (v: ServiceView, waitedMs: number) => void;
      /** Whether the computer must stay awake: a service marked long runs. */
      keepAwake?: (on: boolean) => void;
      /** The owner of a service still runs (closed: its services say so). */
      ownerOpen?: (name: string) => boolean;
      runtime?: () => Promise<Runtime>;
      room?: Room;
      readyMs?: number;
      lives?: Record<ServiceLife, number | null>;
      lifeGraceMs?: number;
      serversMax?: number;
      pollMs?: number;
    },
  ) {
    this.registry = join(opts.dir, 'registry.json');
  }

  /** Running and queued first (oldest first), then the ones that ended, latest first. */
  list(): ServiceView[] {
    const open = this.opts.ownerOpen;
    const shown = (r: Rec) => (open && !open(r.owner) ? { ...view(r), ownerClosed: true } : view(r));
    const active = this.recs.filter((r) => r.state !== 'ended');
    const ended = this.recs.filter((r) => r.state === 'ended').sort((a, b) => (b.end?.at ?? 0) - (a.end?.at ?? 0));
    return [...active, ...ended].map(shown);
  }

  /** The services of the last run are taken up. */
  get ready(): Promise<void> {
    return this.attached;
  }

  active(): ServiceView[] {
    return this.list().filter((v) => v.state !== 'ended');
  }

  /** The services left running by the hub's last run: still running ones are taken up again, the others are told ended. */
  attach(): Promise<void> {
    // Before it is done, active() may name some that are over: whoever decides on it waits for `ready`.
    this.taking = true;
    this.unread = true;
    return (this.attached = this.takeUp().finally(() => (this.taking = false)));
  }

  /** The registry the last run left; null when it cannot be read now. A broken one is set aside, never written over. */
  private saved(): Rec[] | null {
    if (!existsSync(this.registry)) return [];
    try {
      const raw = JSON.parse(readFileSync(this.registry, 'utf8')) as { dir?: unknown; services?: Rec[] };
      // A copy of another folder's: its services are held by the hub of that one.
      if (typeof raw.dir === 'string' && !samePath(raw.dir, realPath(this.opts.dir))) return [];
      return Array.isArray(raw.services) ? raw.services.filter((r) => r && typeof r.id === 'string' && typeof r.command === 'string') : [];
    } catch (err) {
      if (!(err instanceof SyntaxError)) return null;
      this.setAside();
      return [];
    }
  }

  private setAside(): void {
    console.warn('services: registry unreadable, set aside');
    try {
      renameSync(this.registry, `${this.registry}.corrupt`);
    } catch {
      // Still held: the next save says so too.
    }
  }

  private async takeUp(): Promise<void> {
    // At once when nothing holds it: the list shows from the first snapshot.
    let read = this.saved();
    for (let tries = 1; read === null && tries < REGISTRY_TRIES; tries++) {
      await new Promise((ok) => setTimeout(ok, REGISTRY_RETRY_MS));
      if (this.closed) return;
      read = this.saved();
    }
    if (read === null) this.setAside();
    this.unread = false;
    let saved = read ?? [];
    // Not heavy, a queued one was cut in the middle of its start: nobody waits for it any more.
    saved = saved.filter((r) => r.state !== 'queued' || r.heavy);
    this.recs = saved;
    const procs = saved.some((r) => r.state === 'running') ? await listProcs() : null;
    // The app closed meanwhile: its registry is written (close), the next start takes them up.
    if (this.closed) return;
    for (const r of saved) {
      if (r.state !== 'running') continue;
      const held = r.pid !== null && this.stillOurs(r, procs);
      if (!held) {
        const exit = this.exitOf(r);
        r.state = 'ended';
        r.end = { why: r.stopping ?? exit?.why ?? 'lost', code: exit?.code ?? null, at: exit?.at ?? Date.now() };
        this.away.push(r);
        // It did not end by itself: what its shell left behind goes too.
        if (procs && r.end.why !== 'exited') endAll(this.leftOf(r, procs));
        continue;
      }
      this.live.set(r.id, { timer: null, child: false });
      this.arm(r);
    }
    this.prune();
    this.save();
    this.awakeNow();
    this.schedule();
    this.opts.changed();
    // Told to end when the app closed, and still there: ended now.
    for (const r of saved) if (r.state === 'running' && r.stopping) void this.end(r, r.stopping);
  }

  /** The services that ended while the hub was closed, with the last lines of their logs: given once, for their owners to be told. */
  endedAway(): { service: ServiceView; output: string }[] {
    const told = this.away.map((r) => ({ service: view(r), output: this.output(r) }));
    this.away = [];
    return told;
  }

  /** The runner of an earlier run still runs under its PID (not another process that got the PID since). */
  private stillOurs(r: Rec, procs: Proc[] | null): boolean {
    const pid = r.pid as number;
    // Its exit code is written: whatever runs under this PID now is another program.
    if (!alive(pid) || this.exitOf(r)) return false;
    if (procs) return isRunner(procs, pid, r.startedAt ?? 0);
    if (process.platform === 'linux') {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(this.file(r, 'json'));
      } catch {
        return false;
      }
    }
    // Windows would not list its processes: held until its exit code or its PID says otherwise, never ended on its PID alone.
    if (process.platform === 'win32') return true;
    try {
      return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 }).includes(this.file(r, 'json'));
    } catch {
      return false;
    }
  }

  async start(req: StartRequest): Promise<StartResult> {
    await this.attached;
    const command = req.command.trim();
    const { cwd, owner } = req;
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new ServiceError('dir', cwd);
    const url = req.url?.trim() || null;
    if (url && portOfUrl(url) === null) throw new ServiceError('url', url);
    const port = req.port ?? (url && isLocalUrl(url) ? portOfUrl(url) : null);
    if (port !== null && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new ServiceError('port', String(port));
    const kind = port !== null || url ? 'server' : 'job';
    const free = () => {
      const active = this.recs.filter((r) => r.state !== 'ended');
      const ours = port === null ? undefined : active.find((r) => r.port === port);
      if (ours) throw new ServiceError('ours', `${ours.name} (${ours.owner})`);
      const max = kind === 'server' ? (this.opts.serversMax ?? SERVERS_MAX) : JOBS_MAX;
      if (active.filter((r) => r.kind === kind).length >= max) throw new ServiceError(kind === 'server' ? 'full' : 'fullJobs', String(max));
      return active;
    };
    free();
    if (port !== null && (await portBusy(port))) throw new ServiceError('busy', String(port));

    const heavy = req.heavy ?? null;
    const m = heavy ? await this.opts.machine.sample() : null;
    const rt = await this.runner();
    // From here to its launch, no await: another start may have come in during those above.
    const active = free();
    const life = kind === 'server' ? (req.life ?? '2h') : null;
    const r: Rec = {
      id: randomUUID().slice(0, 8),
      name: req.name?.trim().slice(0, 60) || nameOf(command),
      owner,
      command,
      cwd,
      kind,
      heavy,
      long: !!req.long,
      low: req.low ?? !!heavy,
      threads: req.threads ?? (heavy && m ? heavyThreads(m.cores) : null),
      needRamGb: req.needRamGb ?? null,
      needVramGb: req.needVramGb ?? null,
      port,
      url: url ?? (port !== null ? `http://localhost:${port}` : null),
      keep: kind === 'server' && !!req.keep,
      pid: null,
      createdAt: Date.now(),
      startedAt: null,
      endsAt: null,
      state: 'queued',
      life,
    };
    if (heavy && !req.now) {
      // First come, first served: a job queued before this one, of the same kind, goes first.
      const ahead = active.find((q) => q.state === 'queued' && q.heavy === heavy);
      const waiting = ahead ? { why: heavy === 'gpu' ? ('gpu-lock' as const) : ('cpu-lock' as const), detail: `${ahead.name} (${ahead.owner})` } : admit(r, active, m, this.opts.room);
      if (waiting) {
        r.waiting = waiting;
        this.recs.push(r);
        this.save();
        this.schedule();
        this.opts.changed();
        return { service: view(r), outcome: 'queued', output: '' };
      }
    }
    this.launch(r, rt);
    this.recs.push(r);
    this.starting.add(r.id);
    this.shown();
    try {
      return await this.settled(r);
    } finally {
      this.starting.delete(r.id);
    }
  }

  /** What a start answers: a server once its port does (or after a while), a job once it had time to fail at once. */
  private async settled(r: Rec): Promise<StartResult> {
    const { kind, port } = r;
    if (kind === 'server' && port !== null) {
      const until = Date.now() + (this.opts.readyMs ?? READY_MS);
      while (r.state === 'running' && Date.now() < until) {
        if (await portAnswers(port)) return { service: view(r), outcome: 'listening', output: '' };
        await new Promise((ok) => setTimeout(ok, 250));
      }
      if (r.state === 'ended') throw new ServiceError('exited', this.output(r));
      return { service: view(r), outcome: 'starting', output: this.output(r) };
    }
    for (const end = Date.now() + JOB_GLANCE_MS; r.state === 'running' && Date.now() < end; ) await new Promise((ok) => setTimeout(ok, 100));
    if (r.state === 'ended') return { service: view(r), outcome: 'ended', output: this.output(r) };
    return { service: view(r), outcome: kind === 'server' ? 'starting' : 'running', output: '' };
  }

  private file(r: Pick<Rec, 'id'>, ext: 'log' | 'exit' | 'json' | 'shell'): string {
    return join(this.opts.dir, `${r.id}.${ext}`);
  }

  /** The shell its runner started, as it wrote it down; null for one that never did. */
  private shellOf(r: Rec): CliProc | null {
    try {
      const raw = JSON.parse(readFileSync(this.file(r, 'shell'), 'utf8')) as { pid?: unknown; startedAt?: unknown; endedAt?: unknown };
      if (typeof raw.pid !== 'number' || typeof raw.startedAt !== 'number') return null;
      return { pid: raw.pid, startedAt: raw.startedAt, ...(typeof raw.endedAt === 'number' ? { endedAt: raw.endedAt } : {}) };
    } catch {
      return null;
    }
  }

  /**
   * Windows: what its shell started and still runs, the shell too. A shell that ended names what it left behind
   * (`start /b`): Windows keeps a dead parent's PID in its children. Neither running nor known to have ended (the
   * computer went down), its PID says nothing any more. A program further from it, a browser its server opened, is not found.
   * `until`: the shell was just ended by the hub, at that moment.
   */
  private leftOf(r: Rec, procs: Proc[], until?: number): Proc[] {
    const shell = this.shellOf(r);
    if (!shell) return [];
    const own = procs.filter((p) => p.pid === shell.pid && Math.abs(p.created - shell.startedAt) <= STAMP_SLACK_MS);
    const ended = shell.endedAt ?? until;
    if (ended === undefined && own.length === 0) return [];
    return [...own, ...leftBehind(procs, shell, ended)];
  }

  private exitOf(r: Rec): { why: 'exited' | 'expired'; code: number | null; at: number } | null {
    try {
      const raw = JSON.parse(readFileSync(this.file(r, 'exit'), 'utf8')) as { why?: unknown; code?: unknown; at?: unknown };
      return { why: raw.why === 'expired' ? 'expired' : 'exited', code: typeof raw.code === 'number' ? raw.code : null, at: typeof raw.at === 'number' ? raw.at : Date.now() };
    } catch {
      return null;
    }
  }

  private output(r: Rec): string {
    return logLines(tail(this.file(r, 'log'), 16_000), 15).join('\n');
  }

  /** What the runners run on, looked for once. */
  private runner(): Promise<Runtime> {
    return (this.runtime ??= (this.opts.runtime ?? (() => defaultRuntime(this.opts.env())))());
  }

  /** Starts its runner: running when it returns, or an error. The caller shows and saves it (shown). */
  private launch(r: Rec, rt: Runtime): void {
    if (this.closed) throw new ServiceError('runtime', 'closing');
    mkdirSync(this.opts.dir, { recursive: true });
    const runner = join(this.opts.dir, 'runner.cjs');
    if (!existsSync(runner) || readFileSync(runner, 'utf8') !== RUNNER) writeFileSync(runner, RUNNER);
    const ms = r.life ? (this.opts.lives ?? SERVICE_LIFE_MS)[r.life] : null;
    // The spec holds no environment: the variables (tokens among them) stay out of the files.
    writeFileSync(this.file(r, 'json'), JSON.stringify({ command: r.command, cwd: r.cwd, log: this.file(r, 'log'), exit: this.file(r, 'exit'), shell: this.file(r, 'shell'), low: r.low, maxLog: LOG_MAX, life: ms === null ? 0 : ms + (this.opts.lifeGraceMs ?? LIFE_GRACE_MS), unset: Object.keys(rt.env) }));
    rmSync(this.file(r, 'exit'), { force: true });
    const env = { ...this.opts.env(), ...(r.threads ? threadEnv(r.threads) : {}), ...(r.port !== null ? { PORT: String(r.port) } : {}), AIBOX_SERVICE: r.id, ...rt.env };
    const child = spawn(rt.file, [runner, this.file(r, 'json')], { cwd: r.cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
    // Without a PID it did not start; the error itself comes later, and says no more than this.
    child.on('error', () => undefined);
    if (!child.pid) {
      rmSync(this.file(r, 'json'), { force: true });
      throw new ServiceError('runtime', rt.file);
    }
    child.unref();
    r.pid = child.pid;
    r.startedAt = Date.now();
    r.state = 'running';
    delete r.waiting;
    r.endsAt = ms === null ? null : r.startedAt + ms;
    this.live.set(r.id, { timer: null, child: true });
    child.once('exit', (code) => this.finish(r, code));
    this.arm(r);
  }

  /** One started or ended: on the disk, and on the screens. */
  private shown(): void {
    this.save();
    this.awakeNow();
    this.opts.changed();
  }

  /** A server's end of life: on time, or at once when it passed while the hub was closed. */
  private arm(r: Rec): void {
    const live = this.live.get(r.id);
    if (!live || r.endsAt === null) return;
    if (live.timer) clearTimeout(live.timer);
    live.timer = setTimeout(() => void this.end(r, 'expired'), Math.max(0, r.endsAt - Date.now()));
    live.timer.unref();
  }

  /** The runner ended: `code` from its exit (this run), else from the file it wrote. */
  private finish(r: Rec, code?: number | null): void {
    // One that ends while the hub quits is left to the next start, which tells its owner.
    if (r.state !== 'running' || this.closed) return;
    const live = this.live.get(r.id);
    if (live?.timer) clearTimeout(live.timer);
    this.live.delete(r.id);
    const exit = this.exitOf(r);
    r.state = 'ended';
    // Its runner alone was ended, by something else than the hub: the command goes too.
    if (!exit && !r.stopping) void this.clear(r, !!live?.child);
    const why = r.stopping ?? exit?.why ?? 'exited';
    r.end = { why, code: exit?.code ?? (why === 'exited' ? (code ?? null) : null), at: Date.now() };
    this.prune();
    this.shown();
    if (!this.starting.has(r.id)) this.opts.ended?.(view(r), this.output(r));
    void this.pump();
  }

  /** Ends what a runner that is gone left running. `child`: started by this run, its process group is still its own. */
  private async clear(r: Rec, child: boolean): Promise<void> {
    if (process.platform === 'win32') {
      const procs = await listProcs();
      if (procs) endAll(this.leftOf(r, procs));
    } else if (child && r.pid !== null) endNow(r.pid);
  }

  /** Stops a service named by its id, its port or its name: a queued one leaves the queue; a running one ends, its whole tree. */
  async stop(ref: string): Promise<ServiceView> {
    await this.attached;
    const r = this.find(ref);
    if (!r) throw new ServiceError('unknown', ref);
    if (r.state === 'ended') throw new ServiceError('over', `${r.name} (id ${r.id})`);
    if (r.state === 'queued') {
      r.state = 'ended';
      r.end = { why: 'cancelled', code: null, at: Date.now() };
      delete r.waiting;
      this.save();
      this.opts.changed();
      return view(r);
    }
    await this.end(r, 'stopped');
    // Neither asked nor forced did it end: said, rather than shown as stopped.
    if (r.state === 'running') throw new ServiceError('alive', `${r.name} (PID ${r.pid})`);
    // A program too far from its shell to be found (started detached by another one that ended) may still listen.
    if (r.port !== null && !(await this.freed(r.port))) throw new ServiceError('left', String(r.port));
    return view(r);
  }

  /** Nothing answers on the port any more, a moment after its server ended; or another service has it by now. */
  private async freed(port: number): Promise<boolean> {
    for (const until = Date.now() + 1_500; ; ) {
      if (this.recs.some((r) => r.state === 'running' && r.port === port) || !(await portAnswers(port))) return true;
      if (Date.now() > until) return false;
      await new Promise((ok) => setTimeout(ok, 100));
    }
  }

  /** Starts a queued job at once, in spite of what it waits for. */
  async startNow(ref: string): Promise<ServiceView> {
    await this.attached;
    const rt = await this.runner();
    const r = this.find(ref, 'queued');
    if (!r) throw new ServiceError('unknown', ref);
    if (r.state !== 'queued') throw new ServiceError('notQueued', r.name);
    if (this.closed) throw new ServiceError('runtime', 'closing');
    this.leaveQueue(r, rt);
    if (r.end) throw new ServiceError('runtime', this.output(r));
    return view(r);
  }

  /** A queued job starts, or ends on what kept it from starting. */
  private leaveQueue(r: Rec, rt: Runtime): void {
    try {
      this.launch(r, rt);
    } catch (err) {
      r.state = 'ended';
      delete r.waiting;
      r.end = { why: 'exited', code: null, at: Date.now() };
      try {
        writeFileSync(this.file(r, 'log'), `${err instanceof Error ? err.message : String(err)}\n`, { flag: 'a' });
      } catch {
        // The disk itself refuses: its end alone says it.
      }
    }
    this.shown();
    if (r.end) this.opts.ended?.(view(r), this.output(r));
    else this.opts.started?.(view(r), (r.startedAt ?? Date.now()) - r.createdAt);
  }

  /** The services still running end with their trees (the window's Stop, a tool, the end of a life). */
  private async end(r: Rec, why: 'stopped' | 'expired'): Promise<void> {
    if (r.state !== 'running' || r.pid === null) return;
    r.stopping ??= why;
    this.save();
    const child = !!this.live.get(r.id)?.child;
    // One of an earlier run, whose PID is another program's by now: ended already.
    const ours = process.platform === 'win32' ? await killTree(r.pid, r.startedAt ?? 0, child, (procs, until) => this.leftOf(r, procs, until)) : child || this.stillOurs(r, null);
    if (!ours) return this.finish(r);
    if (process.platform !== 'win32') await killGroup(r.pid);
    // A runner of an earlier run is no child to hear from: its end is seen here, or at the next look.
    for (const until = Date.now() + KILL_AFTER_MS + 1_000; r.state === 'running' && Date.now() < until; ) {
      if (this.over(r)) this.finish(r);
      else await new Promise((ok) => setTimeout(ok, 150));
    }
  }

  /** Its runner is gone; the exit code it left says so too, should another program have its PID by now. */
  private over(r: Rec): boolean {
    return r.pid === null || !alive(r.pid) || !!this.exitOf(r);
  }

  /** By id, by port, then by name: among those of one name, the `wanted` ones first, then those not over; the last one over. */
  private find(ref: string, wanted?: Rec['state']): Rec | undefined {
    const key = ref.trim().replace(/^https?:\/\/localhost:/i, '');
    const active = this.recs.filter((r) => r.state !== 'ended');
    const exact = this.recs.find((r) => r.id === key) ?? active.find((r) => r.port !== null && String(r.port) === key);
    if (exact) return exact;
    const named = active.filter((r) => r.name === key);
    const first = named.filter((r) => r.state === wanted);
    const found = first.length > 0 ? first : named;
    // The same command started twice has one name: which one is meant is not guessed.
    if (found.length > 1) throw new ServiceError('ambiguous', found.map((r) => r.id).join(', '));
    return found[0] ?? this.recs.filter((r) => r.state === 'ended' && r.name === key).sort((a, b) => (b.end?.at ?? 0) - (a.end?.at ?? 0))[0];
  }

  /** The end of a service's log: `lines` lines, those holding `filter` when given. */
  logs(ref: string, lines = 40, filter = ''): { service: ServiceView; lines: string[]; file: string } {
    const r = this.find(ref);
    if (!r) throw new ServiceError('unknown', ref);
    const n = Math.max(1, Math.min(400, Math.round(lines)));
    const budget = filter ? 1_000_000 : n * 600;
    let text = tail(this.file(r, 'log'), budget);
    if (logLines(text, n, filter).length < n) text = `${tail(`${this.file(r, 'log')}.1`, budget)}\n${text}`;
    return { service: view(r), lines: logLines(text, n, filter), file: this.file(r, 'log') };
  }

  /** The PIDs of a running service's tree, its runner first; null when they cannot be listed here. */
  async tree(ref: string): Promise<number[] | null> {
    const r = this.find(ref);
    if (!r || r.state !== 'running' || r.pid === null) return [];
    return treeOf(r.pid, r.startedAt ?? 0, (procs) => this.leftOf(r, procs));
  }

  /**
   * Services whose owner is closed, not told yet: told now (the caller tells the master). Not a server with an end: a
   * worker closed once its demo is delivered is the usual case, and that one goes away by itself.
   */
  orphaned(): ServiceView[] {
    const open = this.opts.ownerOpen;
    if (!open || this.taking) return [];
    const found = this.recs.filter((r) => r.state !== 'ended' && !r.toldClosed && !(r.kind === 'server' && r.life !== 'stop') && !open(r.owner));
    for (const r of found) r.toldClosed = true;
    if (found.length > 0) this.save();
    return found.map((r) => ({ ...view(r), ownerClosed: true }));
  }

  /**
   * The hub quits. `ending`: what ends with it. `servers`: the app closes, its demo servers with it, except those asked
   * to stay (`keep`); jobs go on under their runners, and queued ones start when the app is open again. `none`: it opens
   * again at once (an update, a restart button) and takes everything up. `all`: a test instance, whose folder nobody
   * opens again. Nothing waits at a quit: the signal is all it leaves, and the next start ends what ignored it (takeUp).
   */
  close(ending: 'none' | 'servers' | 'all'): void {
    this.closed = true;
    for (const r of this.recs) {
      if (r.state === 'ended' || ending === 'none' || (ending === 'servers' && (r.kind === 'job' || r.keep))) continue;
      if (r.state === 'running' && r.pid !== null) {
        r.stopping = 'stopped';
        // Not checked yet, its PID may be another program's: left to the next start.
        if (!this.taking) endNow(r.pid);
      } else {
        r.state = 'ended';
        r.end = { why: 'cancelled', code: null, at: Date.now() };
        delete r.waiting;
      }
    }
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    for (const live of this.live.values()) if (live.timer) clearTimeout(live.timer);
    this.save();
  }

  /** The queue tried, and the services of an earlier run looked at, while there are any. */
  private schedule(): void {
    const needed = !this.closed && (this.recs.some((r) => r.state === 'queued') || [...this.live.values()].some((l) => !l.child));
    if (needed && !this.poll) {
      this.poll = setInterval(() => this.tick(), this.opts.pollMs ?? POLL_MS);
      this.poll.unref();
    } else if (!needed && this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  private tick(): void {
    for (const r of this.recs) {
      const live = this.live.get(r.id);
      if (r.state === 'running' && live && !live.child && this.over(r)) this.finish(r);
    }
    void this.pump();
  }

  private pumping = false;
  /** Starts the queued jobs the locks and the machine now let through, first come first served for each kind. */
  private async pump(): Promise<void> {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      const next = (kind: HeavyKind) => this.recs.find((r) => r.state === 'queued' && r.heavy === kind);
      const waits = (r: Rec, m: MachineView | null) => admit(r, this.recs.filter((x) => x.state === 'running'), m, this.opts.room);
      const heads = [next('gpu'), next('cpu')].filter((r) => r !== undefined);
      if (heads.length === 0) return;
      // A lock held is enough to know: the machine is measured (nvidia-smi is a program) only for a job it alone holds.
      const m = heads.some((r) => !waits(r, null)) ? await this.opts.machine.sample() : null;
      const rt = await this.runner();
      if (this.closed) return;
      for (const kind of ['gpu', 'cpu'] as const) {
        // Read again: one may have left the queue meanwhile (stopped, or started at once).
        const r = next(kind);
        if (!r) continue;
        const waiting = waits(r, m);
        if (!waiting && m) this.leaveQueue(r, rt);
        else if (waiting && (waiting.why !== r.waiting?.why || waiting.detail !== r.waiting.detail)) {
          r.waiting = waiting;
          this.shown();
        }
      }
    } finally {
      this.pumping = false;
      this.schedule();
    }
  }

  private awakeNow(): void {
    const on = this.recs.some((r) => r.state === 'running' && r.long);
    if (on === this.awake) return;
    this.awake = on;
    this.opts.keepAwake?.(on);
  }

  /** Ended ones past their time, or past the number kept, go with their files. */
  private prune(): void {
    const ended = this.recs.filter((r) => r.state === 'ended').sort((a, b) => (b.end?.at ?? 0) - (a.end?.at ?? 0));
    const gone = new Set(ended.filter((r, i) => i >= KEPT_MAX || Date.now() - (r.end?.at ?? 0) > KEPT_MS));
    if (gone.size === 0) return;
    this.recs = this.recs.filter((r) => !gone.has(r));
    const ids = new Set([...gone].map((r) => r.id));
    try {
      for (const f of readdirSync(this.opts.dir)) if (ids.has(f.split('.')[0])) rmSync(join(this.opts.dir, f), { force: true });
    } catch {
      // The folder is gone: nothing to clear.
    }
  }

  private save(): void {
    if (this.unread) return;
    try {
      mkdirSync(this.opts.dir, { recursive: true });
      const tmp = `${this.registry}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, dir: realPath(this.opts.dir), services: this.recs }, null, 1));
      renameSync(tmp, this.registry);
    } catch (err) {
      console.warn(`services: registry not saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Ends a runner and what is under it, without waiting nor insisting: the hub may be gone before it is done. */
function endNow(pid: number): void {
  if (process.platform === 'win32') {
    const kill = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, detached: true, stdio: 'ignore' });
    kill.on('error', () => undefined);
    kill.unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

/** The process under this PID is the runner started then, not another program that got its number since. */
const isRunner = (procs: Proc[], pid: number, startedAt: number) => procs.some((p) => p.pid === pid && Math.abs(p.created - startedAt) <= STAMP_SLACK_MS);

/** The PIDs of a runner's tree, the runner first (Windows: through the parents; Linux: its process group). */
async function treeOf(pid: number, startedAt: number, left: (procs: Proc[]) => Proc[]): Promise<number[] | null> {
  if (process.platform === 'win32') {
    const procs = await listProcs();
    return procs ? [...new Set([pid, ...[...leftBehind(procs, { pid, startedAt }), ...left(procs)].map((p) => p.pid)])] : null;
  }
  if (process.platform !== 'linux') return null;
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      // After the command's name (which may hold spaces): state, ppid, pgrp.
      if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]) === pid) pids.push(Number(name));
    } catch {
      // Ended meanwhile.
    }
  }
  return pids.sort((a, b) => (a === pid ? -1 : b === pid ? 1 : a - b));
}

/** Windows: ends these very processes, just listed. */
function endAll(procs: Proc[]): void {
  for (const p of procs) {
    try {
      process.kill(p.pid);
    } catch {
      // Ended meanwhile.
    }
  }
}

/**
 * Windows: ends a runner and everything under it: taskkill through the parents, then whatever the listing taken before
 * found and still runs (`left`: what a shell that ended left behind). `child`: started by this run of the hub, whose PID
 * nobody else can have; one of an earlier run is checked first, and false says its PID is another program's.
 * A service just started may have begun its program between that listing and taskkill, which then ends the shell alone:
 * what names the runner or the shell as its parent is looked for once more, up to that moment.
 */
async function killTree(pid: number, startedAt: number, child: boolean, left: (procs: Proc[], until?: number) => Proc[]): Promise<boolean> {
  const before = await listProcs();
  // Not listed, nothing is known of a runner of an earlier run: not ended on its PID alone, nor said over.
  if (!child && !before) return true;
  if (!child && before && !isRunner(before, pid, startedAt)) {
    endAll(left(before));
    return false;
  }
  const under = before ? [...leftBehind(before, { pid, startedAt }), ...left(before)] : [];
  await new Promise<void>((done) => execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, () => done()));
  // Windows gives a PID away as soon as it is free: only the very same processes, by their birth.
  const ended = Date.now();
  const after = await listProcs();
  if (after) {
    const still = under.filter((p) => after.some((q) => q.pid === p.pid && Math.abs(q.created - p.created) < 1));
    endAll([...still, ...leftBehind(after, { pid, startedAt }, ended), ...left(after, ended)]);
  }
  return true;
}

/** Elsewhere a runner leads its own process group: the group is asked to end, then killed. */
async function killGroup(pid: number): Promise<void> {
  const group = (sig: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, sig);
      return true;
    } catch {
      return false;
    }
  };
  if (!group('SIGTERM')) return;
  for (const until = Date.now() + KILL_AFTER_MS; Date.now() < until; ) {
    await new Promise((ok) => setTimeout(ok, 150));
    if (!group(0)) return;
  }
  group('SIGKILL');
}
