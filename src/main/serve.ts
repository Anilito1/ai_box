import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { ServeLife, ServerView } from '../shared/types';

// Demo servers (a dev server on localhost) started and held by the hub, outside the session that asked for them: a
// server a worker starts as a background task dies with the worker, or at Claude Code's two-hour limit. These live
// for the time asked — 30 minutes, 2 hours, or until someone stops them — and all end with the hub.

export const SERVE_LIFE_MS: Record<ServeLife, number | null> = { '30m': 30 * 60_000, '2h': 2 * 3_600_000, stop: null };
export const SERVE_MAX = 12;
/** How long a start waits for the port to answer before it returns "not answering yet". */
const READY_MS = 20_000;
/** A server that ignores the polite signal is killed after this long. */
const KILL_AFTER_MS = 3_000;

/** Why a start was refused, or what a server ended on: the caller words it. */
export type ServeProblem = 'port' | 'dir' | 'ours' | 'busy' | 'full' | 'exited' | 'unknown';
export class ServeError extends Error {
  constructor(readonly problem: ServeProblem, readonly detail = '') {
    super(detail ? `${problem}: ${detail}` : problem);
  }
}

export interface ServeRequest {
  command: string;
  cwd: string;
  port: number;
  life: ServeLife;
  /** Session that asked for it, by name. */
  owner: string;
}

interface Entry extends ServerView {
  child: ChildProcess;
  output: string;
  timer: NodeJS.Timeout | null;
  /** Ended by the hub (stop, end of life, quit), not by itself. */
  stopped: 'stop' | 'expired' | null;
  /** Its start returned: whoever asked has its link. One that ends before that is the start's own error. */
  handed: boolean;
}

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

const view = ({ id, port, url, command, cwd, owner, startedAt, endsAt }: Entry): ServerView => ({ id, port, url, command, cwd, owner, startedAt, endsAt });

export class Servers {
  private readonly running = new Map<string, Entry>();

  constructor(
    private readonly opts: {
      env: () => Record<string, string>;
      /** The list changed: the windows show it. */
      changed: () => void;
      /** A server ended: by a stop, at the end of its life, or by itself (`code`, with its last output). */
      ended?: (server: ServerView, why: 'stop' | 'expired' | 'exited', code: number | null, output: string) => void;
      readyMs?: number;
      /** How long each life lasts; a test shortens them. */
      lives?: Record<ServeLife, number | null>;
    },
  ) {}

  list(): ServerView[] {
    return [...this.running.values()].map(view);
  }

  /**
   * Starts the command in its folder, PORT set to the port asked, and waits for the port to answer. `listening` false:
   * the process runs and nothing answers yet (a slow build). A command that ends before it listens is an error, with
   * its last output; so is a port already taken, by one of these servers or by anything else on the computer.
   */
  async start(req: ServeRequest): Promise<{ server: ServerView; listening: boolean; output: string }> {
    const { command, cwd, port, life, owner } = req;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ServeError('port', String(port));
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new ServeError('dir', cwd);
    const ours = [...this.running.values()].find((e) => e.port === port);
    if (ours) throw new ServeError('ours', ours.owner);
    if (this.running.size >= SERVE_MAX) throw new ServeError('full', String(SERVE_MAX));
    if (await portBusy(port)) throw new ServeError('busy', String(port));

    const win = process.platform === 'win32';
    // Its own process group: a stop ends the shell and everything the command started (npm, node, a bundler).
    const child = spawn(command, { cwd, env: { ...this.opts.env(), PORT: String(port) }, shell: true, detached: !win, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const ms = (this.opts.lives ?? SERVE_LIFE_MS)[life];
    const startedAt = Date.now();
    const e: Entry = { id: randomUUID().slice(0, 8), port, url: `http://localhost:${port}`, command, cwd, owner, startedAt, endsAt: ms === null ? null : startedAt + ms, child, output: '', timer: null, stopped: null, handed: false };
    const keep = (chunk: Buffer) => (e.output = (e.output + chunk.toString()).slice(-2000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const exited = new Promise<number | null>((done) => {
      // A command that cannot start reports only its error, without a close.
      child.once('error', (err) => ((e.output += `\n${err.message}`), done(null)));
      child.once('close', (code) => done(code));
    });
    this.running.set(e.id, e);
    void exited.then((code) => {
      if (e.timer) clearTimeout(e.timer);
      if (!this.running.delete(e.id)) return;
      this.opts.changed();
      if (e.handed) this.opts.ended?.(view(e), e.stopped ?? 'exited', code, e.output.trim());
    });
    if (ms !== null) {
      e.timer = setTimeout(() => this.end(e, 'expired'), ms);
      e.timer.unref();
    }
    this.opts.changed();

    const until = Date.now() + (this.opts.readyMs ?? READY_MS);
    let gone = false;
    void exited.then(() => (gone = true));
    while (!gone && Date.now() < until) {
      if (await portAnswers(port)) return (e.handed = true), { server: view(e), listening: true, output: '' };
      await new Promise((r) => setTimeout(r, 250));
    }
    if (gone) throw new ServeError('exited', e.output.trim().slice(-800));
    e.handed = true;
    return { server: view(e), listening: false, output: e.output.trim().slice(-800) };
  }

  /** Stops a server named by its id or its port. */
  stop(ref: string): ServerView {
    const e = [...this.running.values()].find((x) => x.id === ref || String(x.port) === ref.trim());
    if (!e) throw new ServeError('unknown', ref);
    this.end(e, 'stop');
    return view(e);
  }

  /** The hub quits: every server ends with it. */
  stopAll(): void {
    for (const e of this.running.values()) this.end(e, 'stop', false);
  }

  private end(e: Entry, why: 'stop' | 'expired', insist = true): void {
    if (e.stopped || !e.child.pid || e.child.exitCode !== null) return;
    e.stopped = why;
    const pid = e.child.pid;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined);
      return;
    }
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig);
      } catch {
        // Already gone.
      }
    };
    signal('SIGTERM');
    // At quit nothing waits: the signal is all the hub can leave behind.
    if (insist) setTimeout(() => this.running.has(e.id) && signal('SIGKILL'), KILL_AFTER_MS).unref();
  }
}
