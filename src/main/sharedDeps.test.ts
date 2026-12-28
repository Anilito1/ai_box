import assert from 'node:assert/strict';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { installedAs, shareCommand } from './sharedDeps';
import { runInstall, type WorkTree } from './worktrees';

// A new worktree's dependencies come from the main folder's, copied, only when npm would have installed the same.

const pkg = (version = '1.0.0', more: object = {}) => ({ version, integrity: `sha512-${version}`, ...more });
const lockOf = (packages: Record<string, object>): { packages: Record<string, object> } & { lockfileVersion: number } => ({ lockfileVersion: 3, packages: { '': { name: 'app' }, ...packages } });

test('the same packages at the same versions, an optional one of another system apart', () => {
  const a = 'node_modules/a';
  const b = 'node_modules/b';
  assert.equal(installedAs(lockOf({ [a]: pkg(), [b]: pkg('2.0.0', { optional: true }) }), { packages: { [a]: pkg() } }), true);
  assert.equal(installedAs(lockOf({ [a]: pkg(), [b]: pkg('2.0.0') }), { packages: { [a]: pkg() } }), false, 'one missing');
  assert.equal(installedAs(lockOf({ [a]: pkg('1.0.1') }), { packages: { [a]: pkg() } }), false, 'another version');
  assert.equal(installedAs(lockOf({ [a]: pkg() }), { packages: { [a]: pkg(), [b]: pkg() } }), false, 'one too many');
  assert.equal(installedAs(lockOf({ [a]: { link: true } }), { packages: { [a]: { link: true } } }), false, 'a link leads elsewhere');
  assert.equal(installedAs(lockOf({}), { packages: {} }), false);
});

async function inFolders(body: (source: string, path: string, put: (file: string, value: unknown) => void) => Promise<void>): Promise<void> {
  // In the checkout, not /tmp: often in memory, where nothing can be shared.
  const dir = mkdtempSync(join(process.cwd(), 'node_modules', '.deps-'));
  const put = (file: string, value: unknown) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    const lock = lockOf({ 'node_modules/a': pkg() });
    for (const place of ['main', 'tree']) {
      put(`${place}/package.json`, { name: 'app', dependencies: { a: '1.0.0' } });
      put(`${place}/package-lock.json`, lock);
    }
    put('main/node_modules/.package-lock.json', { packages: { 'node_modules/a': pkg() } });
    put('main/node_modules/a/index.js', 'A');
    put('main/node_modules/.vite/deps/x.js', 'CACHE');
    await body(join(dir, 'main'), join(dir, 'tree'), put);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether this disk shares blocks between copies. */
const shares = (dir: string): boolean => {
  try {
    copyFileSync(join(dir, 'package.json'), join(dir, 'probe'), constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(join(dir, 'probe'), { force: true });
  }
};

test('copied when nothing differs; what an install would do otherwise is left to the install', () =>
  inFolders(async (source, path, put) => {
    const can = shares(source);
    assert.equal((await shareCommand(source, path)) !== null, can);
    const never = async (file: string, value: unknown, why: string) => {
      const before = existsSync(join(dirname(source), file)) ? readFileSync(join(dirname(source), file), 'utf8') : null;
      put(file, value);
      assert.equal(await shareCommand(source, path), null, why);
      if (before === null) rmSync(join(dirname(source), file));
      else put(file, before);
    };
    await never('tree/package-lock.json', lockOf({ 'node_modules/a': pkg('1.0.1') }), 'another lockfile');
    await never('tree/.npmrc', 'legacy-peer-deps=true', 'other settings');
    await never('main/node_modules/.package-lock.json', { packages: {} }, 'the main folder is behind its lockfile');
    for (const place of ['tree', 'main']) put(`${place}/package.json`, { name: 'app', scripts: { postinstall: 'node gen.js' } });
    assert.equal(await shareCommand(source, path), null, 'the project does something at an install');
    assert.equal(existsSync(join(path, 'node_modules')), false);
  }));

test('a copy is the worktree\'s own, and no install runs', (t) =>
  inFolders(async (source, path) => {
    if (!shares(source)) return t.skip('this disk does not share copies');
    const tree = { source, path } as WorkTree;
    // A plan that would fail: it is not run.
    const r = await runInstall(tree, { tool: 'npm', args: ['no-such-command'] }, { PATH: process.env.PATH ?? '' }).done;
    assert.equal(r.ok, true, r.output);
    const mine = join(path, 'node_modules', 'a', 'index.js');
    assert.equal(readFileSync(mine, 'utf8'), 'A');
    assert.notEqual(statSync(mine).ino, statSync(join(source, 'node_modules', 'a', 'index.js')).ino);
    writeFileSync(mine, 'CHANGED');
    assert.equal(readFileSync(join(source, 'node_modules', 'a', 'index.js'), 'utf8'), 'A');
    assert.equal(existsSync(join(path, 'node_modules', '.vite')), false, 'caches stay behind');
  }));

test('killed before it starts, nothing runs after', () =>
  inFolders(async (source, path) => {
    const run = runInstall({ source, path } as WorkTree, { tool: 'npm', args: ['ci'] }, { PATH: process.env.PATH ?? '' });
    run.kill();
    assert.equal((await run.done).ok, false);
    assert.equal(existsSync(join(path, 'node_modules', 'a')), false);
  }));
