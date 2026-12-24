import { git } from './git';
import { t } from './i18n';
import { parseStatus, STATUS_ARGS } from './scm';

/** What a worker's checkout holds that no commit has: a close never leaves it behind unsaid. */
export interface Uncommitted {
  dir: string;
  branch: string;
  total: number;
  /** The first few paths, the rest counted in `total`. */
  files: string[];
}

const NAMED = 5;

/**
 * The uncommitted changes of these checkouts, new files counted (they would be lost with the folder): none for a clean
 * one, nor for one git cannot read. A background look: it takes no optional lock a worker's own git could meet.
 */
export async function uncommittedIn(checkouts: readonly string[]): Promise<Uncommitted[]> {
  const found: Uncommitted[] = [];
  for (const dir of checkouts) {
    try {
      const st = parseStatus(await git(dir, ['--no-optional-locks', ...STATUS_ARGS, '--untracked-files=normal'], { timeout: 15_000 }), NAMED);
      if (st.total > 0) found.push({ dir, branch: st.branch, total: st.total, files: st.files.map((f) => f.path) });
    } catch {
      /* gone, or not readable: nothing to tell */
    }
  }
  return found;
}

/** The same files in the same folders: told once. */
export function uncommittedKey(found: readonly Uncommitted[]): string {
  return found.map((u) => [u.dir, u.total, ...u.files].join('\0')).join('\n');
}

/** One line per checkout, as the master reads it. */
export function uncommittedText(found: readonly Uncommitted[]): string {
  return found
    .map((u) => t('uncommitted.line', { dir: u.dir, branch: u.branch || '?', n: u.total, files: `${u.files.join(', ')}${u.total > u.files.length ? ', …' : ''}` }))
    .join('\n');
}
