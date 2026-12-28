import { alive } from './updateExec';
import { listProcs, startOf, startedAfter } from './procTree';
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
  // Its PID runs: the hub itself, or another process that got the PID since. Without a start to compare, the hub.
  if (linux) {
    const started = startOf(o.pid);
    return started > 0 && o.started > 0 && started !== o.started;
  }
  // Only Windows lists its processes with their start. On a Mac nothing is proven, and nothing is ended (reapTrees).
  const procs = await listProcs();
  return procs !== null && startedAfter(procs, o.pid, o.started);
}
