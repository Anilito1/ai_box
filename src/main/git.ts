import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { t } from './i18n';

// Git never waits for a terminal prompt, and status never takes the optional index lock: workers run git in
// these folders at the same time. Its messages stay in English (a Homebrew git follows LANG), which the panel reads.
export const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
/** Without a terminal, no credential prompt can ever wait for an answer either. */
export const READ_ENV = { ...GIT_ENV, GCM_INTERACTIVE: 'never' };

/**
 * The hub's sign-in for its own git commands, offered only to URLs under `prefix` ("https://github.com"): a token,
 * or a credential helper that keeps its own (the GitHub CLI).
 */
export type GitSignIn = { prefix: string; token: string } | { prefix: string; helper: string } | null;
let signIn: () => GitSignIn = () => null;
export const setGitSignIn = (fn: () => GitSignIn) => (signIn = fn);

export interface GitOptions {
  timeout?: number;
  /** Started by the user (push, pull…): the credential manager may show its window. Background calls never do. */
  interactive?: boolean;
  /** URL the command contacts, as `git remote get-url` resolves it: the hub's sign-in goes to it alone. */
  auth?: string;
  /** False: none of the repo's hooks runs (a fetch or a clone has no reason to run code from the repo). */
  hooks?: boolean;
}

/** A failed git command: `message` is its most telling line, `stderr` the whole output (credentials removed). */
export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
  }
}

// Remote URLs in git output may carry credentials.
const stripCredentials = (text: string) => text.replace(/\/\/[^/\s]*@/g, '//');

// No hook can exist under a regular file: a hooks path pointing at the hub's own executable switches every hook
// off, and nothing a session can write turns that file into a folder.
const NO_HOOKS = ['-c', `core.hooksPath=${process.execPath}`];

let tokenDir = '';
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** `url` is on the sign-in's host (any user name in it aside): only then is the sign-in offered. */
function servedBy(url: string, prefix: string): boolean {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}` === prefix;
  } catch {
    return false;
  }
}

/**
 * Config handing the sign-in to git for this one command. A token never enters the environment, which hooks and
 * every program git starts inherit: it waits in a file removed when the command ends. When the repo's hooks may run
 * (push, merge), the helper also deletes it on first read, before any hook. The empty helper first drops every
 * helper configured elsewhere for that host, and askpass is off: nothing named by the repo's config gets a prompt.
 * The GitHub CLI's helper needs none of this: any program of the user can already ask the CLI itself.
 */
function credential(sign: NonNullable<GitSignIn>, once: boolean): { args: string[]; cleanup: () => void } {
  const key = `credential.${sign.prefix}.helper`;
  // TLS stays verified for that host: a repo's config cannot point the request through an intercepting proxy.
  const reset = ['-c', `${key}=`, '-c', 'core.askPass=', '-c', `http.${sign.prefix}/.sslVerify=true`];
  if ('helper' in sign) return { args: [...reset, '-c', `${key}=${sign.helper}`], cleanup: () => {} };
  if (!tokenDir) {
    // Left by a hub that crashed during a command: a folder in use is touched by every command, so it stays recent.
    for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith('claude-hub-git-'))) {
      const dir = join(tmpdir(), name);
      try {
        if (Date.now() - statSync(dir).mtimeMs > 10 * 60_000) rmSync(dir, { recursive: true, force: true });
      } catch {
        // Gone already or locked: the next start tries again.
      }
    }
    tokenDir = mkdtempSync(join(tmpdir(), 'claude-hub-git-'));
  }
  const path = join(tokenDir, randomBytes(16).toString('hex'));
  writeFileSync(path, sign.token, { mode: 0o600 });
  // Forward slashes: git runs the helper with its POSIX shell, on Windows too.
  const file = shellQuote(path.replace(/\\/g, '/'));
  const helper = `!f() { test "$1" = get || exit 0; t=$(cat ${file} 2>/dev/null);${once ? ` rm -f ${file};` : ''} test -n "$t" || exit 0; echo username=x-access-token; echo "password=$t"; }; f`;
  return { args: [...reset, '-c', `${key}=${helper}`], cleanup: () => rmSync(path, { force: true }) };
}

/** The single place where the main process runs git: always an argument list, never a shell. */
export function git(cwd: string, args: string[], { timeout = 15_000, interactive = false, auth, hooks = true }: GitOptions = {}): Promise<string> {
  const sign = auth ? signIn() : null;
  const cred = sign && auth && servedBy(auth, sign.prefix) ? credential(sign, hooks) : null;
  const env = interactive ? GIT_ENV : READ_ENV;
  // fsmonitor would run a program named in the repo's own config, which a session may have written.
  const config = ['-c', 'core.fsmonitor=false', ...(hooks ? [] : NO_HOOKS), ...(cred?.args ?? [])];
  return new Promise<string>((resolve, reject) => {
    execFile('git', [...config, '-C', cwd, ...args], { env, timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      reject(gitFailure(err, stdout, stderr, args[0]));
    });
  }).finally(() => cred?.cleanup());
}

/** Command line of a read run elsewhere (gitReader.ts): what git() runs without sign-in, prompt nor hook change. */
export const readArgv = (cwd: string, args: string[]) => ['-c', 'core.fsmonitor=false', '-C', cwd, ...args];

/** The error of a failed git run, as execFile reports it. */
export function gitFailure(err: { code?: unknown; killed?: boolean }, stdout: string, stderr: string, cmd: string): GitError {
  if (err.code === 'ENOENT') return new GitError(t('git.notFound'), '');
  if (err.killed) return new GitError(t('git.timeout'), '');
  const output = stripCredentials(`${stderr}\n${stdout}`.trim());
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  // Never err.message: it repeats the whole command line, commit message included.
  const line = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.find((l) => !l.startsWith('hint:')) ?? t('git.failed', { cmd, code: String(err.code) });
  // No output at all: the exit code goes to the "Details" fold, not in a sentence (scm.ts).
  return new GitError(line, output || line);
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Whether a commit's content is already on a remote branch even though no remote branch holds the commit itself (it
 * was rebased, squashed or cherry-picked there): merging it into one of the 20 most recently updated remote branches
 * changes nothing. A conflict, an unknown commit or a git too old for merge-tree --write-tree (< 2.38) says no.
 */
export async function contentOnRemote(cwd: string, rev: string): Promise<boolean> {
  const refs = (await git(cwd, ['for-each-ref', '--sort=-committerdate', '--count=20', '--format=%(refname)', 'refs/remotes'], { hooks: false }).catch(() => ''))
    .split('\n')
    .filter((r) => r && !r.endsWith('/HEAD'));
  for (const ref of refs) if (await contentIn(cwd, ref, rev)) return true;
  return false;
}

/** Whether merging a commit into `ref` changes nothing: what it brings is already there, by that commit or another. */
export async function contentIn(cwd: string, ref: string, rev: string): Promise<boolean> {
  const merged = await git(cwd, ['merge-tree', '--write-tree', ref, rev], { hooks: false }).catch(() => '');
  const tree = await git(cwd, ['rev-parse', `${ref}^{tree}`], { hooks: false }).catch(() => '');
  return merged !== '' && merged.split('\n')[0].trim() === tree.trim();
}
