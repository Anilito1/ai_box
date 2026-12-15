import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { QuotaFigures } from '../shared/quotaFile';

/** Where a desktop widget reads the plan quotas, the contract with that widget: the XDG state folder, `~/.local/state` by default. */
export function quotaPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(homedir(), '.local', 'state');
  return join(state, 'ai-box', 'quotas.json');
}

/**
 * Writes the quotas file only when a figure changed, so the widget may watch it rather than poll it: atomically (a
 * temporary file renamed over it), never half written. A failed write is tried again at the next figures.
 */
export class QuotaFile {
  private last = '';

  constructor(private readonly path = quotaPath()) {}

  /** True when the file was written. */
  write(figures: QuotaFigures, now = Date.now()): boolean {
    const key = JSON.stringify(figures);
    if (key === this.last) return false;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ updated_at: new Date(now).toISOString(), ...figures }, null, 2)}\n`);
      renameSync(tmp, this.path);
      this.last = key;
      return true;
    } catch {
      return false;
    }
  }
}
