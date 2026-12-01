import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from './updateCheck';

// The update's decision to install dependencies first, on throwaway clones: the lock's change, and a dependency the
// new version declares that node_modules lacks (the lock unchanged) — the build would fail against that hole.

const PKG = (deps: Record<string, string>) =>
  JSON.stringify({ name: 'hub', version: '0.3.0', repository: { type: 'git', url: 'https://github.com/anilito1/ai_box.git' }, devDependencies: deps });

/** A clone with two commits on main: `base` (installed) and `next` (the update); HEAD back on base, origin fetched. */
function clone(dir: string, lockBase: string, lockNext: string) {
  const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remote]);
  execFileSync('git', ['clone', '-q', remote, work]);
  run(work, 'config', 'user.email', 'test@example.com');
  run(work, 'config', 'user.name', 'Test');
  // The official repository, as the hub's own checkout declares it (the clone's origin is a local path).
  run(work, 'remote', 'set-url', 'origin', 'https://github.com/anilito1/ai_box.git');
  writeFileSync(join(work, 'package.json'), PKG({ esbuild: '^0.28.0' }));
  writeFileSync(join(work, 'package-lock.json'), lockBase);
  run(work, 'add', '.');
  run(work, 'commit', '-q', '-m', 'base');
  writeFileSync(join(work, 'package.json'), PKG({ esbuild: '^0.28.0', uqr: '^0.1.3' }));
  writeFileSync(join(work, 'package-lock.json'), lockNext);
  run(work, 'add', '.');
  run(work, 'commit', '-q', '-m', 'adds uqr');
  run(work, 'push', '-q', remote, 'HEAD:main');
  run(work, 'reset', '-q', '--hard', 'HEAD~1');
  // origin points at the official URL (the check reads it); the target ref is filled from the local bare repo.
  run(work, 'fetch', '-q', remote, '+refs/heads/main:refs/remotes/origin/main');
  mkdirSync(join(work, 'node_modules', 'esbuild'), { recursive: true });
  return work;
}

test('the lock changed: the update installs dependencies first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-updatecheck-'));
  try {
    const work = clone(dir, '{}', '{"lockfileVersion":3}');
    const r = await inspect(work, false);
    assert.equal(r.kind, 'available');
    assert.equal(r.pending?.lockChanged, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the lock unchanged but uqr is not installed: install first anyway, the build would fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-updatecheck-'));
  try {
    const work = clone(dir, '{}', '{}');
    const r = await inspect(work, false);
    assert.equal(r.kind, 'available');
    assert.equal(r.pending?.lockChanged, true, 'uqr declared by the target, absent from node_modules');
    // Installed: nothing to install, the build alone.
    mkdirSync(join(work, 'node_modules', 'uqr'), { recursive: true });
    const present = await inspect(work, false);
    assert.equal(present.pending?.lockChanged, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
