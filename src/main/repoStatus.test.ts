import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git } from './git';
import { pollDue, RepoWatcher } from './repoStatus';

test('the poll reads every tick in front, about once a minute behind other windows', () => {
  assert.equal(pollDue(false, 7_990), true);
  assert.equal(pollDue(true, 7_990), false);
  assert.equal(pollDue(true, 40_000), false);
  assert.equal(pollDue(true, 59_500), true);
});

test('a window coming back to the front reads the panel at once, a watcher just made does not read twice', () => {
  let reads = 0;
  const watcher = new RepoWatcher(tmpdir(), async () => {
    reads++;
    return '';
  });
  watcher.setAway(false);
  watcher.setAway(true);
  assert.equal(reads, 0);
  watcher.setAway(false);
  assert.equal(reads, 1);
  watcher.stop();
});

test('every read of the panel goes through the runner it is given, worktrees included', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'repo-status-')));
  try {
    const root = join(dir, 'app');
    execFileSync('git', ['init', '-q', root]);
    writeFileSync(join(root, 'a.txt'), 'a');
    execFileSync('git', ['-C', root, 'add', '.']);
    execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base']);
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'fix', join(dir, 'app-fix')]);
    writeFileSync(join(dir, 'app-fix', 'b.txt'), 'b');

    const ran: string[] = [];
    const watcher = new RepoWatcher(root, (cwd, args) => {
      ran.push(args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? '');
      return git(cwd, args);
    });
    await watcher.refresh();
    const trees = watcher.status.trees.map((t) => ({ path: t.path, label: t.label, branch: t.branch, changes: t.changes }));
    assert.deepEqual(trees, [
      { path: root, label: '', branch: trees[0].branch, changes: 0 },
      { path: join(dir, 'app-fix'), label: 'fix', branch: 'fix', changes: 1 },
    ]);
    assert.deepEqual([...new Set(ran)].sort(), ['for-each-ref', 'remote', 'rev-parse', 'status', 'worktree']);
    watcher.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
