import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { QuotaFigures, QuotaSnapshot } from '../shared/quotaFile';

/** Where a desktop widget reads the plan quotas, the contract with that widget: the XDG state folder, `~/.local/state` by default. */
export function quotaPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(homedir(), '.local', 'state');
  return join(state, 'ai-box', 'quotas.json');
}

const HEARTBEAT_MS = 10 * 60_000;
const COALESCE_MS = 5000;

/** One atomic rename per batch so a burst of startup readings cannot flood a file watcher. */
export class QuotaFile {
  private last = '';
  private updatedAt: number | null = null;
  private pending?: { snapshot: QuotaSnapshot; now: number };
  private timer?: NodeJS.Timeout;

  constructor(private readonly path = quotaPath()) {}

  write(snapshot: QuotaSnapshot | QuotaFigures, now = Date.now()): void {
    // Shutdown has no reading metadata and must supersede any queued update synchronously.
    if (!('measuredAt' in snapshot)) {
      clearTimeout(this.timer);
      this.timer = this.pending = undefined;
      this.save(snapshot, now);
      return;
    }
    this.pending = { snapshot, now };
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const batch = this.pending!;
      this.pending = undefined;
      const { measuredAt, ...figures } = batch.snapshot;
      const last = this.updatedAt ?? -Infinity;
      const fresh = measuredAt !== null && measuredAt > last;
      if (JSON.stringify(figures) === this.last && (!fresh || batch.now - last < HEARTBEAT_MS)) return;
      this.save(figures, fresh || this.updatedAt === null ? batch.now : this.updatedAt);
    }, COALESCE_MS);
  }

  private save(figures: QuotaFigures, now: number): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ updated_at: new Date(now).toISOString(), ...figures }, null, 2)}\n`);
      renameSync(tmp, this.path);
      this.last = JSON.stringify(figures);
      this.updatedAt = now;
    } catch {
      // The next batch retries the write.
    }
  }
}
