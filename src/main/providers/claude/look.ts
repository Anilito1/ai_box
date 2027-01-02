import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { globTest, nameSignals } from '../../../shared/purge';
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

/** What it asks the disk (the tests watch it: a path on another machine must never get here). */
export interface Disk {
  real(p: string): string;
  /** Where a link leads, as it is written; null for anything else. */
  link(p: string): string | null;
}
const DISK: Disk = { real: (p) => realpathSync.native(p), link: (p) => (lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null) };

/** Links followed for one path, before it is taken for a loop. */
const HOPS = 32;
/** \\host\share; not the long form of a local path (\\?\C:\…), which a link may be written in. */
const remote = (p: string) => /^[\\/]{2}(?![?.][\\/](?!UNC[\\/]))/i.test(p);

/** Where a path leads, each link read before it is followed: one to another machine is refused without reaching for it. */
function leadsTo(path: string, disk: Disk): string | null {
  try {
    let p = path;
    for (let hops = 0; hops <= HOPS; hops++) {
      if (remote(p)) return null;
      const { root } = parse(p);
      const parts = p.slice(root.length).split(/[\\/]/).filter(Boolean);
      let at = root;
      let next = '';
      for (let i = 0; i < parts.length && !next; i++) {
        at = join(at, parts[i]);
        const to = disk.link(at);
        if (to !== null) next = remote(to) ? to : resolve(dirname(at), to, ...parts.slice(i + 1));
      }
      if (!next) return disk.real(p);
      p = next;
    }
  } catch {
    // Not there, or not to be read.
  }
  return null;
}

/**
 * The endings a `glob` of Grep may ask for: code, notes, logs, tables, pictures. Any other is refused, as no list of the
 * names a secret may have is ever complete, and Grep without a glob is still there. Settings and dumps (json, yaml, txt,
 * sql, php, har…) are left out on purpose: they hold sign-ins as often as not.
 */
const GLOB_ENDINGS = new Set(
  (
    'ts tsx mts cts js jsx mjs cjs vue svelte html htm css scss less py pyi rb go rs java kt swift c h cc cpp hpp cs lua dart r jl sh ps1 ' +
    'md mdx markdown rst adoc tex log csv tsv png jpg jpeg webp gif bmp svg avif tif tiff'
  ).split(' '),
);
/** Files that end otherwise and hold no secret, by their whole name. */
const GLOB_NAMES = new Set(['package.json', 'tsconfig.json', 'jsconfig.json', 'readme', 'license', 'makefile', '.gitignore', '.gitattributes', '.editorconfig']);
/** Folders of secrets, for the patterns that would match one without naming it. */
const SECRET_FOLDERS = ['.git', '.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', 'secrets', 'credentials'];

/** The patterns a `glob` holds (spaces, and commas outside braces, separate them), braces spelled out; null when it is too much to spell out. */
function spelled(glob: string): string[] | null {
  const out: string[] = [];
  const todo = glob.split(/\s+/).filter(Boolean);
  for (let n = 0; todo.length > 0; n++) {
    if (n > 500) return null;
    const g = todo.pop() as string;
    const m = /\{([^{}]*)\}/.exec(g);
    if (m) todo.push(...m[1].split(',').map((v) => g.slice(0, m.index) + v + g.slice(m.index + m[0].length)));
    else if (/[{}]/.test(g)) return null;
    else out.push(...g.split(',').filter(Boolean));
  }
  return out;
}

/** Whether what a part of a pattern says is enough to take it for a secret, its wildcards standing for nothing or for a letter. */
const tellsSecret = (part: string) => ['', 'x'].some((v) => nameSignals(part.replace(/[*?]/g, v)).secret);

/**
 * Whether the `glob` of a Grep may let a file of secrets in: a glob goes past .gitignore, and "does a line start with
 * this?" asked enough times spells a key out. Without one, .gitignore leaves most of them out.
 */
function letsSecretsIn(glob: string): boolean {
  const all = spelled(glob);
  return !all || all.some((g) => {
    if (g.startsWith('!')) return false; // Left out.
    // A class of characters, or an escape: the plain ways to write a name are enough. A folder: all it holds.
    if (/[[\]\\]/.test(g) || g.endsWith('/')) return true;
    const folders = g.split('/').filter(Boolean);
    const name = (folders.pop() ?? '').toLowerCase();
    const into = folders.some((part) => {
      if (/^\*+$/.test(part)) return false; // Any folder on the way.
      const fits = globTest(part, true);
      return !fits || tellsSecret(part) || nameSignals(`${part}/x`).secret || SECRET_FOLDERS.some((dir) => fits(dir));
    });
    if (into) return true;
    if (GLOB_NAMES.has(name)) return false;
    const dot = name.lastIndexOf('.');
    return dot < 0 || !GLOB_ENDINGS.has(name.slice(dot + 1)) || tellsSecret(name);
  });
}

/** Written in a way Claude Code reads as another place than `resolve` does: "~", "/c/…" for a drive, "c:x", a stream of a file. */
const oddPath = (p: string) => p.startsWith('~') || (process.platform === 'win32' && (/^[\\/](?![\\/])|^[a-z]:(?![\\/])/i.test(p) || p.slice(2).includes(':')));

/** Whether a file or a folder is in the folders to look into, and may be opened. */
function judge(asked: unknown, cwd: string, dirs: string[], disk: Disk): 'ok' | 'outside' | 'secret' {
  const p = typeof asked === 'string' ? asked.trim() : '';
  if (!p || oddPath(p)) return 'outside';
  const abs = resolve(cwd, p);
  // By its name first: a path to another machine (\\host\share) is refused without reaching for it.
  if (remote(abs)) return 'outside';
  const roots = dirs.filter(Boolean).flatMap((dir) => [resolve(dir), leadsTo(resolve(dir), disk) ?? []].flat());
  const named = roots.find((dir) => inside(dir, abs));
  if (named === undefined) return 'outside';
  if (secret(named, abs)) return 'secret';
  // Then where it leads: a link inside may point anywhere.
  const target = leadsTo(abs, disk);
  const holder = target === null ? undefined : roots.find((dir) => inside(dir, target));
  if (target === null || holder === undefined) return 'outside';
  return secret(holder, target) ? 'secret' : 'ok';
}

/** Why a session that only looks may not make a call, or null. `cwd`: where Claude Code is at this call. */
export const lookRefusal = (look: Look, disk = DISK) => (tool: string, input: Record<string, unknown>, cwd: string): string | null => {
  if (look.hub.includes(tool)) return null;
  if (!LOOK_TOOLS.includes(tool)) return t('triage.toolRefused');
  // Its lines would come from any file under the folder, those of secrets included: the names of the files only.
  if (tool === 'Grep' && (input.output_mode ?? 'files_with_matches') !== 'files_with_matches') return t('triage.grepRefused');
  if (tool === 'Grep' && input.glob !== undefined && (typeof input.glob !== 'string' || letsSecretsIn(input.glob))) return t('triage.globRefused');
  if (tool === 'Glob') {
    const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
    if (isAbsolute(pattern) || oddPath(pattern) || pattern.includes('..')) return t('triage.pathRefused');
  }
  const at = judge(tool === 'Read' ? input.file_path : input.path || cwd, cwd, look.dirs, disk);
  return at === 'ok' ? null : t(at === 'secret' ? 'triage.secretRefused' : 'triage.pathRefused');
};
