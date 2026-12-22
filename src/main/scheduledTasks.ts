import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The texts of the scheduled tasks Claude Code keeps on disk for a folder (CronCreate, `durable`). They ring in a session
 * of that folder, and no hook lists them. Empty when there are none, or when the file no longer reads this way.
 */
export function scheduledTexts(cwd: string): string[] {
  try {
    const { tasks } = JSON.parse(readFileSync(join(cwd, '.claude', 'scheduled_tasks.json'), 'utf8')) as { tasks?: unknown };
    return Array.isArray(tasks) ? tasks.flatMap((x: { prompt?: unknown } | null) => (typeof x?.prompt === 'string' ? [x.prompt.trim()] : [])) : [];
  } catch {
    return [];
  }
}
