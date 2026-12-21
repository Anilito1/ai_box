import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setLang } from './i18n';
import { SessionManager } from './sessions';
import { makeTree, retireTree } from './worktrees';

// A commit rebased or squashed onto the remote is no longer there itself, but its content is: no "not pushed" alarm,
// and its worktree is not kept for it.

const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function commit(cwd: string, file: string, text = file): string {
  writeFileSync(join(cwd, file), text);
  run(cwd, 'add', '.');
  run(cwd, 'commit', '-q', '-m', file);
  return run(cwd, 'rev-parse', 'HEAD');
}

/** A bare remote with one commit on main, and a clone of it. */
function setup(dir: string): string {
  const remote = join(dir, 'remote.git');
  const seed = join(dir, 'seed');
  const work = join(dir, 'work');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  commit(seed, 'a.txt');
  run(seed, 'remote', 'add', 'origin', remote);
  run(seed, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', remote, work]);
  return work;
}

test('a rebased or squashed commit whose content is on the remote is not named; a local one or another repo\'s is handled', async () => {
  setLang('en');
  const dir = mkdtempSync(join(tmpdir(), 'hub-unpushed-'));
  try {
    const work = setup(dir);
    // Rebased: the branch commit is replayed on a newer main and pushed; the old id is on no remote branch.
    run(work, 'checkout', '-q', '-b', 'feat');
    const rebased = commit(work, 'b.txt');
    run(work, 'checkout', '-q', 'main');
    commit(work, 'c.txt');
    run(work, 'push', '-q', 'origin', 'main');
    run(work, 'checkout', '-q', 'feat');
    run(work, 'rebase', '-q', 'main');
    run(work, 'push', '-q', 'origin', 'feat:main');
    // Squashed: two commits land as one on main, their branch is deleted.
    run(work, 'checkout', '-q', '-b', 'feat2');
    const squashed1 = commit(work, 'd.txt');
    const squashed2 = commit(work, 'e.txt');
    run(work, 'checkout', '-q', 'main');
    run(work, 'reset', '-q', '--hard', 'origin/main');
    run(work, 'merge', '-q', '--squash', 'feat2');
    run(work, 'commit', '-q', '-m', 'squash');
    run(work, 'push', '-q', 'origin', 'main');
    run(work, 'branch', '-q', '-D', 'feat', 'feat2');
    // Truly local, and a commit of another repo.
    const local = commit(work, 'f.txt');
    const other = join(dir, 'other');
    execFileSync('git', ['init', '-q', '-b', 'main', other]);
    const foreign = commit(other, 'g.txt');

    const hub = Object.create(SessionManager.prototype) as { pushCheck(s: { cwd: string }, shas: string[]): Promise<string> };
    assert.equal(await hub.pushCheck({ cwd: work }, [rebased, squashed1, squashed2, foreign].map((s) => s.slice(0, 7))), '');
    const said = await hub.pushCheck({ cwd: work }, [rebased.slice(0, 7), local.slice(0, 7)]);
    assert.match(said, new RegExp(local.slice(0, 7)));
    assert.doesNotMatch(said, new RegExp(rebased.slice(0, 7)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a worktree whose commits were squashed onto the remote is removed, not kept as unpushed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-unpushed-tree-'));
  try {
    const work = setup(dir);
    const { tree } = await makeTree(work, 'post', 'topic');
    commit(tree.path, 'b.txt');
    commit(tree.path, 'c.txt');
    assert.deepEqual((await retireTree(tree, () => true)).why, ['unpushed']);
    run(work, 'merge', '-q', '--squash', tree.branch);
    run(work, 'commit', '-q', '-m', 'squash');
    run(work, 'push', '-q', 'origin', 'main');
    assert.equal((await retireTree(tree, () => true)).removed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
