import { alive } from './updateExec';
import { listProcs, startOf, stillRuns } from './procTree';
import { realPath, samePath } from './repos';

/** The hub that writes a state: its data folder and its process. `started`: ticks since the computer started on Linux (startOf), ms since the epoch elsewhere. */
export interface StateOwner {
  dir: string;
  pid: number;
  started: number;
}

const linux = process.platform === 'linux';

export function ownerOf(dataDir: string): StateOwner {
  return { dir: realPath(dataDir), pid: process.pid, started: linux ? startOf(process.pid) : Math.round(Date.now() - process.uptime() * 1000) };
}

/**
 * Whether what a state lists as running was left behind by a hub of this very folder, now over: the only case where
 * it may be ended. A copy of a state (a backup, a test) lists the programs of a hub that may well be at work, and a
 * state that does not say who wrote it proves nothing.
 */
export async function leftByLastRun(owner: unknown, dataDir: string): Promise<boolean> {
  const o = owner as Partial<StateOwner> | null | undefined;
  if (typeof o?.dir !== 'string' || typeof o.pid !== 'number' || typeof o.started !== 'number' || !samePath(o.dir, realPath(dataDir))) return false;
  if (o.pid === process.pid || !alive(o.pid)) return true;
  if (linux) return startOf(o.pid) !== o.started;
  // Its PID runs: the hub itself, or another process that got the PID since. Only Windows' list says which.
  const procs = await listProcs();
  return procs !== null && !stillRuns(procs, { pid: o.pid, startedAt: o.started });
}
