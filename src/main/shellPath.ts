import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import './dataFolder';
import { app } from 'electron';
import { pathFrom, shellQuestion, storedPath, usualFolders } from './shellPathLogic';

/**
 * An app started from the Finder, the Dock or a desktop launcher gets a minimal PATH, without the folders where
 * claude, gh or git usually live. The user's login shell knows the real one: it is merged in before any other module
 * reads the environment (main.ts imports this module first).
 *
 * A shell that loads nvm, conda or oh-my-zsh takes up to a few seconds to answer, and nothing shows meanwhile: its
 * answer is kept, the next start uses it at once and asks again in the background. Only a first start waits.
 */
const inherited = process.env.PATH ?? '';
const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
const file = join(app.getPath('userData'), 'shell-path.json');
const [command, parse] = shellQuestion();
const options = { encoding: 'utf8', timeout: 6000, killSignal: 'SIGKILL' } as const;

const apply = (found: string) => {
  const own = process.env.AI_BOX_NODE ? [process.env.AI_BOX_NODE] : [];
  process.env.PATH = pathFrom(own, found, inherited, usualFolders(process.platform, homedir()));
};

function keep(found: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ shell, path: found }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // Not kept (a full disk): the next start asks again.
  }
}

function read(): string {
  try {
    return storedPath(readFileSync(file, 'utf8'), shell);
  } catch {
    return '';
  }
}

let tell: (() => void) | null = null;
let moved = false;
let known = '';
if (process.platform !== 'win32') {
  known = read();
  if (!known) {
    try {
      known = parse(execFileSync(shell, ['-ilc', command], { ...options, stdio: ['ignore', 'pipe', 'ignore'] }));
    } catch {
      // Shell missing, slow or broken: the inherited PATH stays, with the usual folders.
    }
    if (known) keep(known);
  } else {
    asked();
  }
  apply(known);
}

/** Told once, when the shell's answer is no longer the one this start began with. */
export function onShellPathChanged(told: () => void): void {
  if (moved) told();
  else tell = told;
}

/** Asks the shell again, without holding the start; a failure keeps the answer of before. */
function asked(): void {
  const child = execFile(shell, ['-ilc', command], options, (err, out) => {
    const found = err ? '' : parse(out);
    if (!found || found === known) return;
    known = found;
    keep(found);
    apply(found);
    moved = true;
    tell?.();
  });
  // An interactive shell that reads its input would wait for it.
  child.stdin?.end();
}
