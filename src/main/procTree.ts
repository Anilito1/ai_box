import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inScope } from './scopes';
import { alive } from './updateExec';
import { winJobs } from './winJobs';

/** A process as Windows lists it; `created` in ms since the epoch. */
export interface Proc {
  pid: number;
  ppid: number;
  created: number;
}

/** The process a session's program runs in, stamped by the hub when it was spawned. */
export interface CliProc {
  pid: number;
  startedAt: number;
  /** When it was closed, or last known to run (an earlier run of the hub): its children are those born before. */
  endedAt?: number;
  /**
   * The Windows job that holds it and everything started under it, once it was put there (winJobs.ts). On Linux, the
   * mark in its environment, which everything started under it inherits (JOB_ENV).
   */
  job?: string;
  /** Linux: the control group it was started in (the hub's), which its processes keep (JOB_ENV). */
  cgroup?: string;
  /** Linux: the systemd scope it was moved to a moment after, with what it starts from then on (scopes.ts). */
  scope?: string;
}

/** The hub stamps a program when spawn() returns, a moment after Windows created it. */
const STAMP_SLACK_MS = 5_000;
/** How long closed programs get to end on their own (the SDK kills Claude Code after 5 s), SessionEnd hooks included. */
export const EXIT_WAIT_MS = 8_000;
const LIST_TIMEOUT_MS = 10_000;
const KILL_SETTLE_MS = 250;
const LIST_SCRIPT =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }) }";
/** Windows file times count 100 ns from 1601. */
const FILETIME_EPOCH_MS = 11_644_473_600_000;

/** Lines of `pid ppid filetime`; anything else is skipped. */
export function parseProcs(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\d+) (\d+) (\d+)$/.exec(line.trim());
    if (!m) continue;
    const ft = Number(m[3]);
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), created: ft > 0 ? ft / 10_000 - FILETIME_EPOCH_MS : 0 });
  }
  return procs;
}

/**
 * Every process the program started, and theirs, still running; never the program itself. Windows keeps a dead
 * parent's PID in its children, so a child is one that names the program and was created between its start and
 * `until` (when it was last known to run): a PID reused since by another process never brings in that one's children.
 * Below, a process names its parent and was created after it. One whose own parent ended first is out of reach.
 */
export function leftBehind(procs: Proc[], root: CliProc, until = Infinity): Proc[] {
  const holder = procs.find((p) => p.pid === root.pid);
  // A holder whose birth is unknown (0) says nothing of when the PID changed hands: `until` alone bounds the children.
  const reused = holder && holder.created > 0 && Math.abs(holder.created - root.startedAt) > STAMP_SLACK_MS ? holder.created : Infinity;
  const end = Math.min(until, reused);
  const found: Proc[] = [];
  const seen = new Set<number>([root.pid, process.pid]);
  let level = procs.filter((p) => p.ppid === root.pid && p.created >= root.startedAt - STAMP_SLACK_MS && p.created < end);
  while (level.length > 0) {
    const next: Proc[] = [];
    for (const p of level) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      found.push(p);
      next.push(...procs.filter((c) => c.ppid === p.pid && c.created >= p.created));
    }
    level = next;
  }
  return found;
}

/**
 * Every process of Windows, null elsewhere or when it cannot be listed. The hub's helper answers in milliseconds; a
 * PowerShell started for the listing is the way without it.
 */
export async function listProcs(): Promise<Proc[] | null> {
  if (process.platform !== 'win32') return null;
  const listed = await winJobs.procs();
  if (listed !== null) return parseProcs(listed);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST_SCRIPT], { windowsHide: true, timeout: LIST_TIMEOUT_MS, maxBuffer: 16_000_000 }, (err, out) =>
      resolve(err ? null : parseProcs(out)),
    );
  });
}

function kill(procs: Proc[]): void {
  for (const p of procs) {
    try {
      process.kill(p.pid);
    } catch {
      // Ended meanwhile.
    }
  }
}

/**
 * Linux has no jobs, and hands a process whose parent ended to another one: a session's program gets a mark in its
 * environment instead, `AIBOX_JOB=<job>`, which whatever it starts inherits (shells, dev servers, MCP servers), even
 * one that left its process group or its parent. A process counts only in the control group the program started in,
 * which it keeps all the same: an environment exported to the desktop's services (`dbus-update-activation-environment
 * --all` run in a session's shell) never brings an app started by them into a job.
 */
export const JOB_ENV = 'AIBOX_JOB';
const MARK = Buffer.from(`${JOB_ENV}=`);

/** The job mark in an environment (/proc/<pid>/environ), '' when there is none. */
export function jobOf(environ: Buffer): string {
  if (!environ.includes(MARK)) return '';
  const entry = environ.toString('latin1').split('\0').find((e) => e.startsWith(`${JOB_ENV}=`));
  return entry ? entry.slice(MARK.length) : '';
}

/** The control group of a process ('self': the hub's), '' when it cannot be read. */
export function cgroupOf(pid: number | 'self', procDir = '/proc'): string {
  try {
    return readFileSync(join(procDir, String(pid), 'cgroup'), 'utf8');
  } catch {
    return '';
  }
}

export interface Marked {
  pid: number;
  cgroup: string;
  ppid: number;
  /** CPU time used so far, in clock ticks; and when it started, in ticks since the computer started. */
  cpu: number;
  started: number;
}

/** Linux counts processes' times in ticks of 10 ms (USER_HZ). */
const TICK_MS = 10;

export interface Stat {
  ppid: number;
  cpu: number;
  started: number;
}

/** /proc/<pid>/stat, read after the name (which may hold spaces and parentheses); zeros when unknown. */
export function parseStat(stat: string): Stat {
  // After the name: state, ppid (2nd), ..., utime and stime (12th, 13th), ..., starttime (20th).
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return { ppid: Number(f[1]) || 0, cpu: (Number(f[11]) || 0) + (Number(f[12]) || 0), started: Number(f[19]) || 0 };
}

const readStat = (pid: number | string, procDir = '/proc'): Stat => {
  try {
    return parseStat(readFileSync(join(procDir, String(pid), 'stat'), 'utf8'));
  } catch {
    return { ppid: 0, cpu: 0, started: 0 };
  }
};

/** When a process started, in ticks since the computer started (Linux); 0 when unknown. */
export const startOf = (pid: number, procDir = '/proc'): number => readStat(pid, procDir).started;

/** Milliseconds since the computer started (the clock of the processes' start times), 0 when unknown. */
export function uptimeMs(procDir = '/proc'): number {
  try {
    return Math.round(Number(readFileSync(join(procDir, 'uptime'), 'utf8').split(' ')[0]) * 1000) || 0;
  } catch {
    return 0;
  }
}

/** Every process that carries a job's mark, by job, in one pass over /proc; never the hub itself. Synchronous: it also runs while the hub quits. */
export function markedProcs(procDir = '/proc'): Map<string, Marked[]> {
  const jobs = new Map<string, Marked[]>();
  let names: string[];
  try {
    names = readdirSync(procDir);
  } catch {
    return jobs;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const job = jobOf(readFileSync(join(procDir, name, 'environ')));
      if (job) jobs.set(job, [...(jobs.get(job) ?? []), { pid: Number(name), cgroup: cgroupOf(Number(name), procDir), ...readStat(name, procDir) }]);
    } catch {
      // Ended meanwhile, or another account's.
    }
  }
  return jobs;
}

const inJob = (m: Marked, root: CliProc) => !root.cgroup || m.cgroup === root.cgroup || (!!root.scope && inScope(m.cgroup, root.scope));

/** The processes of a program's job: its mark, in its control group (or its scope) when it was known. */
export const jobPids = (marked: Map<string, Marked[]>, root: CliProc) =>
  root.job ? (marked.get(root.job) ?? []).filter((m) => inJob(m, root)).map((m) => m.pid) : [];

/**
 * Of an earlier run: the processes of its job, but those that started before it, and one that got its PID since. Its
 * PID and its mark were only read from a file: what they name now must be what was started then.
 */
export const orphanPids = (marked: Map<string, Marked[]>, root: CliProc, bootedAt: number) => {
  const ids = new Set(jobPids(marked, root));
  return (marked.get(root.job ?? '') ?? []).filter((m) => {
    const late = bootedAt + m.started * TICK_MS - root.startedAt;
    return ids.has(m.pid) && late >= -STAMP_SLACK_MS && (m.pid !== root.pid || late <= STAMP_SLACK_MS);
  }).map((m) => m.pid);
};

/**
 * The processes of a running program's job that no longer descend from it: what a session started with `&`, nohup or
 * setsid, its shell gone. Work under way that the program does not list as its own (its background tasks it does).
 * None once the program has ended: what it left is ended with it. A parent outside the job (one whose environment
 * cannot be read, as ssh's or sudo's) is looked up in /proc.
 */
export function detachedProcs(marked: Map<string, Marked[]>, root: CliProc, parentOf = (pid: number) => readStat(pid).ppid): Marked[] {
  const job = root.job ? (marked.get(root.job) ?? []).filter((m) => inJob(m, root)) : [];
  if (!job.some((m) => m.pid === root.pid)) return [];
  const parent = new Map(job.map((m) => [m.pid, m.ppid]));
  const underRoot = (pid: number) => {
    const seen = new Set<number>();
    for (let p = parent.get(pid) ?? 0; p > 1 && !seen.has(p); p = parent.get(p) ?? parentOf(p)) {
      if (p === root.pid) return true;
      seen.add(p);
    }
    return false;
  };
  return job.filter((m) => m.pid !== root.pid && !underRoot(m.pid));
}

/** How long a detached process counts as work whatever it does: a script that waits a moment before it builds. */
export const DETACHED_FRESH_MS = 15 * 60_000;
/** Past that, the share of one CPU it must have used since it was last looked at (else since it started). */
const ACTIVE_SHARE = 0.02;

/** A detached process as last looked at: its CPU time, and when (uptimeMs). */
export interface Sample {
  cpu: number;
  uptime: number;
}

/**
 * Whether a detached process is work under way: started lately, or using the CPU. A daemon a session started and that
 * waits (gpg-agent, an ssh master connection, a build tool's server) does not keep the hub from updating for good.
 */
export function detachedBusy(p: Pick<Marked, 'cpu' | 'started'>, before: Sample | undefined, uptime: number): boolean {
  const age = uptime - p.started * TICK_MS;
  if (age < DETACHED_FRESH_MS) return true;
  const [cpu, span] = before && uptime > before.uptime ? [p.cpu - before.cpu, uptime - before.uptime] : [p.cpu, age];
  return (cpu * TICK_MS) / span >= ACTIVE_SHARE;
}

const signal = (pids: number[], sig: NodeJS.Signals) => {
  for (const pid of pids) {
    try {
      process.kill(pid, sig);
    } catch {
      // Ended meanwhile.
    }
  }
};

/**
 * Asks every process of these programs' jobs to end, the programs included, at once (Linux): when the hub quits, so
 * that no session's program goes on alone, its turn unseen. What outlives it is ended at the next start.
 */
export function endJobs(roots: CliProc[]): void {
  if (process.platform !== 'linux') return;
  const marked = markedProcs();
  signal([...new Set(roots.flatMap((r) => jobPids(marked, r)))], 'SIGTERM');
}

/**
 * reapTrees on Linux, by the jobs' marks. A job is kept while one of its programs runs (a program started again shares
 * its launch's job), unless `orphans`: the hub's last run is over (stateOwner.ts proves it), a program of it still
 * running is one nobody reads any more, which would work beside its resumed session.
 */
async function reapJobs(roots: CliProc[], waitMs: number, orphans: boolean): Promise<Reaped> {
  for (const end = Date.now() + waitMs; roots.some((r) => alive(r.pid)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 250));
  let marked = markedProcs();
  const running = new Set(orphans ? [] : roots.filter((r) => jobPids(marked, r).includes(r.pid)).map((r) => r.job));
  const kept = roots.filter((r) => r.job && running.has(r.job));
  const bootedAt = Date.now() - uptimeMs();
  const doomed = () => [...new Set(roots.filter((r) => !kept.includes(r)).flatMap((r) => (orphans ? orphanPids(marked, r, bootedAt) : jobPids(marked, r))))];
  let pids = doomed();
  let ended = 0;
  for (let attempt = 0; pids.length > 0 && attempt < 3; attempt++) {
    signal(pids, attempt < 2 ? 'SIGTERM' : 'SIGKILL');
    await new Promise((r) => setTimeout(r, KILL_SETTLE_MS));
    marked = markedProcs();
    const still = doomed();
    ended += pids.filter((pid) => !still.includes(pid)).length;
    pids = still;
  }
  return { ended, left: pids.length, kept };
}

/** The program itself still runs under its PID (not another process that got the PID since). */
export const stillRuns = (procs: Proc[], root: Pick<CliProc, 'pid' | 'startedAt'>) => procs.some((p) => p.pid === root.pid && Math.abs(p.created - root.startedAt) <= STAMP_SLACK_MS);

/** The process that has this PID started after `at` for sure: it is not the one that had it then. A start that is unknown or earlier proves nothing. */
export const startedAfter = (procs: Proc[], pid: number, at: number) => procs.some((p) => p.pid === pid && p.created > at + STAMP_SLACK_MS);

export interface Reaped {
  ended: number;
  /** Processes still there after the last try. */
  left: number;
  /** Programs not cleared now (still running, or the processes could not be listed): to try again later. */
  kept: CliProc[];
}

/**
 * Once closed programs have ended (or `waitMs` has passed), ends what they left running: background shells, dev
 * servers, MCP servers, test browsers. A program still running is neither killed nor cleared: it is kept. First what
 * its job holds, which includes a process whose parent has ended; then the descendants found through their parent,
 * for what started before the program was in its job. Each try lists the processes again and takes the descendants
 * anew, so one started meanwhile is not missed. Windows, and Linux by the jobs' marks (`orphans`: see reapJobs).
 */
export async function reapTrees(roots: CliProc[], waitMs = EXIT_WAIT_MS, orphans = false): Promise<Reaped> {
  if (roots.length === 0) return { ended: 0, left: 0, kept: [] };
  if (process.platform === 'linux') return reapJobs(roots, waitMs, orphans);
  if (process.platform !== 'win32') return { ended: 0, left: 0, kept: [] };
  for (const end = Date.now() + waitMs; roots.some((r) => alive(r.pid)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 250));
  const now = Date.now();
  const limit = (r: CliProc) => (r.endedAt ?? now) + EXIT_WAIT_MS;
  let inJobs = 0;
  for (const root of roots) {
    if (!root.job) continue;
    const held = await winJobs.pids(root.job);
    // The program itself is in its job: while it runs, nothing of it is ended. (A job may still list, for a moment,
    // a program that has just ended.)
    if (held === null || (held.includes(root.pid) && alive(root.pid))) continue;
    inJobs += (await winJobs.end(root.job)) ?? 0;
  }
  const killed = new Set<number>();
  let gone = roots;
  let kept: CliProc[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const procs = await listProcs();
    if (!procs) return { ended: inJobs + killed.size, left: 0, kept: attempt === 0 ? roots : kept };
    if (attempt === 0) {
      kept = roots.filter((r) => stillRuns(procs, r));
      gone = roots.filter((r) => !kept.includes(r));
    }
    const doomed = new Map<number, Proc>();
    for (const root of gone) for (const p of leftBehind(procs, root, limit(root))) doomed.set(p.pid, p);
    if (doomed.size === 0 || attempt === 2) return { ended: inJobs + [...killed].filter((pid) => !doomed.has(pid)).length, left: doomed.size, kept };
    kill([...doomed.values()]);
    for (const pid of doomed.keys()) killed.add(pid);
    // A killed process takes a moment to end: the next listing would still show it.
    await new Promise((r) => setTimeout(r, KILL_SETTLE_MS));
  }
  return { ended: inJobs + killed.size, left: 0, kept };
}
