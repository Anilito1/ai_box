import os from 'node:os';
import path from 'node:path';

const within = (p, dir) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The paths a shell command names: absolute, from the home folder, or climbing with "..". */
function pathsIn(cmd, dir) {
  // What grep looks for is no path: an import's "../shared" is searched for all the time.
  const plain = cmd.replace(/\b(grep|rg)((?:\s+-\S+)*)\s+(['"]).*?\3/g, '$1$2');
  const words = plain.replace(/\$\{?PWD\}?/g, dir).replace(/\$\{?HOME\}?/g, os.homedir()).split(/[\s'"`=;|&()<>,]+/);
  return words
    .map((w) => w.replace(/^-[A-Za-z](?=[/~.])/, ''))
    .filter((w) => /^(\/|~|[A-Za-z]:[\\/])/.test(w) || /(^|[\\/])\.\.([\\/]|$)/.test(w))
    .map((w) => path.resolve(dir, w.replace(/^~(?=$|[\\/])/, os.homedir())));
}

const EXPLORES = /\b(find|fd|grep|rg|ls|tree|cat|cp|tar|du|git)\b/;

/**
 * Whether a tool call of a replayed mission is refused: one that leaves its folder (`dir`) for a place that holds the
 * answer (`roots`: this repo and its worktrees, history included), publishes (unless its mission is to: `publish`),
 * installs, or goes online.
 */
export function refused(name, input, { dir, roots, publish = false }) {
  if (/^(WebFetch|WebSearch)$/.test(name)) return true;
  if (/^(Read|Edit|Write|NotebookEdit|Grep|Glob|LS)$/.test(name)) {
    const p = input.file_path ?? input.path ?? input.notebook_path;
    return !!p && !within(path.resolve(dir, String(p)), dir);
  }
  if (name !== 'Bash') return false;
  const cmd = String(input.command ?? '');
  if (!publish && /\bgit\b[^|;&]*\b(push|commit|remote|fetch|pull)\b/.test(cmd)) return true;
  if (/\bgit\b[^|;&]*\b(clone|worktree)\b|\bnpm\s+(test|ci|i|install|run\s+(build|ui|test))\b|\bgh\s|\bGIT_(DIR|WORK_TREE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE\w*)=/.test(cmd)) return true;
  if (/^\s*cd\s+(\/|[a-zA-Z]:|~|\.\.)/.test(cmd)) return true;
  return pathsIn(cmd, dir).some((p) => {
    if (within(p, dir)) return false;
    // Git reads another repository's history from anywhere; a folder above the repo leads to it.
    if (/\bgit\b[^|;&]*(\s-C|--git-dir|--work-tree)/.test(cmd)) return true;
    return roots.some((r) => within(p, r) || (within(r, p) && EXPLORES.test(cmd)));
  });
}
