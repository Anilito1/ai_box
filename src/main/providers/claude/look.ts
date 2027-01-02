import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { nameSignals } from '../../../shared/purge';
import { t } from '../../i18n';

// What a session that only looks may call (the sorting of ephemeral files, docs/purge-ephemeres.md). Checked at every
// call, before any permission rule: a tool of a plugin or of a user's server would otherwise run without asking in
// "Allow everything". What is not clearly allowed is refused.

/** All it is offered, besides the hub's tools. */
export const LOOK_TOOLS = ['Read', 'Grep', 'Glob'];

export interface Look {
  /** The hub's tools it has, by the name Claude Code gives them. */
  hub: string[];
  /** The only folders it reads in. */
  dirs: string[];
}

const inside = (dir: string, p: string) => {
  const rel = relative(dir, p);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
const secret = (dir: string, p: string) => nameSignals(relative(dir, p).replace(/\\/g, '/')).secret;
const real = (p: string): string | null => {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
};

/** Written in a way Claude Code reads as another place than `resolve` does: "~", "/c/…" for a drive, "c:x", a stream of a file. */
const oddPath = (p: string) => p.startsWith('~') || (process.platform === 'win32' && (/^[\\/](?![\\/])|^[a-z]:(?![\\/])/i.test(p) || p.slice(2).includes(':')));

/** Whether a file or a folder is in the folders to look into, and may be opened. */
function judge(asked: unknown, cwd: string, dirs: string[]): 'ok' | 'outside' | 'secret' {
  const p = typeof asked === 'string' ? asked.trim() : '';
  if (!p || oddPath(p)) return 'outside';
  const abs = resolve(cwd, p);
  const roots = dirs.filter(Boolean).flatMap((dir) => [resolve(dir), real(dir) ?? []].flat());
  // By its name first: a path to another machine (\\host\share) is refused without reaching for it.
  const named = roots.find((dir) => inside(dir, abs));
  if (named === undefined) return 'outside';
  if (secret(named, abs)) return 'secret';
  // Then where it leads: a link inside may point anywhere.
  const target = real(abs);
  const holder = target === null ? undefined : roots.find((dir) => inside(dir, target));
  if (target === null || holder === undefined) return 'outside';
  return secret(holder, target) ? 'secret' : 'ok';
}

/** Why a session that only looks may not make a call, or null. `cwd`: where Claude Code is at this call. */
export const lookRefusal = (look: Look) => (tool: string, input: Record<string, unknown>, cwd: string): string | null => {
  if (look.hub.includes(tool)) return null;
  if (!LOOK_TOOLS.includes(tool)) return t('triage.toolRefused');
  // Its lines would come from any file under the folder, those of secrets included: the names of the files only.
  if (tool === 'Grep' && (input.output_mode ?? 'files_with_matches') !== 'files_with_matches') return t('triage.grepRefused');
  if (tool === 'Glob') {
    const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
    if (isAbsolute(pattern) || oddPath(pattern) || pattern.includes('..')) return t('triage.pathRefused');
  }
  const at = judge(tool === 'Read' ? input.file_path : input.path || cwd, cwd, look.dirs);
  return at === 'ok' ? null : t(at === 'secret' ? 'triage.secretRefused' : 'triage.pathRefused');
};
