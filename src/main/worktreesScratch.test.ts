import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { makeTree, retireTree, type WorkTree } from './worktrees';

// A worktree that goes takes nothing with it that exists nowhere else: its workers' scratch files move to the repo's
// main folder, and a local file git ignores (.env) keeps it.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));
const yes = () => true;

async function inRepo(body: (repo: string, tree: WorkTree, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'hub-tree-scratch-'));
  try {
    const repo = join(dir, 'repo');
    put(join(repo, 'app', 'main.ts'), 'SYNTHETIC');
    put(join(repo, '.gitignore'), 'node_modules/\nsecrets/\n.env*\n*.tsbuildinfo\n');
    run(repo, 'init', '-q', '-b', 'main');
    run(repo, 'add', '.');
    run(repo, 'commit', '-q', '-m', 'Create fixture');
    await body(repo, (await makeTree(repo, 'post', 'topic')).tree, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A hub with one worker, idle, in this worktree. */
function worker(dir: string, tree: WorkTree) {
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [dir];
  const options = {
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  };
  const hub: Internal = new SessionManager(options);
  const s = hub.create('w-1', 'worker', 'hub-w', 'TASK', tree.path, '', null);
  Object.assign(s, { started: true, tree });
  return { hub, s, options };
}

/** A worker's scratch folder as the hub makes it, with a file in it. */
function scratch(folder: string, text: string, worker = 'hub-w'): string {
  put(join(folder, '.aibox', '.gitignore'), '*\n');
  const file = join(folder, '.aibox', 'scratch', worker, 'deep', 'note.md');
  put(file, text);
  return file;
}

test('the scratch of a removed worktree moves to the main folder, out of git, subfolders included', () =>
  inRepo(async (repo, tree) => {
    scratch(tree.path, 'ROOT');
    scratch(join(tree.path, 'app'), 'SUB');
    const r = await retireTree(tree, yes);
    assert.equal(r.removed, true);
    assert.equal(existsSync(tree.path), false);
    assert.equal(r.scratch?.length, 2);
    for (const to of r.scratch ?? []) assert.equal(dirname(to), join(repo, '.aibox', 'scratch'));
    assert.deepEqual((r.scratch ?? []).map((to) => readFileSync(join(to, 'hub-w', 'deep', 'note.md'), 'utf8')).sort(), ['ROOT', 'SUB']);
    assert.equal(run(repo, 'status', '--porcelain'), '', 'git does not see it');
  }));

test('a scratch folder already there is never written over', () =>
  inRepo(async (repo, tree) => {
    const old = join(repo, '.aibox', 'scratch', basename(tree.path));
    put(join(old, 'hub-w', 'deep', 'note.md'), 'OLD');
    scratch(tree.path, 'NEW');
    const r = await retireTree(tree, yes);
    assert.deepEqual(r.scratch, [`${old}-2`]);
    assert.equal(readFileSync(join(old, 'hub-w', 'deep', 'note.md'), 'utf8'), 'OLD');
    assert.equal(readFileSync(join(`${old}-2`, 'hub-w', 'deep', 'note.md'), 'utf8'), 'NEW');
  }));

test('empty scratch folders leave nothing behind', () =>
  inRepo(async (repo, tree) => {
    mkdirSync(join(tree.path, '.aibox', 'scratch', 'hub-w'), { recursive: true });
    writeFileSync(join(tree.path, '.aibox', '.gitignore'), '*\n');
    const r = await retireTree(tree, yes);
    assert.equal(r.removed, true);
    assert.deepEqual(r.scratch, []);
    assert.equal(existsSync(join(repo, '.aibox')), false);
  }));

test('a scratch that cannot be moved keeps the worktree, whole', () =>
  inRepo(async (repo, tree) => {
    const root = scratch(tree.path, 'ROOT');
    const sub = scratch(join(tree.path, 'app'), 'SUB');
    // A file where the main folder's .aibox should be: no scratch folder can be made there.
    writeFileSync(join(repo, '.aibox'), 'SYNTHETIC');
    const r = await retireTree(tree, yes);
    assert.deepEqual([r.removed, r.why, r.scratch], [false, ['scratch'], []]);
    assert.equal(readFileSync(root, 'utf8'), 'ROOT');
    assert.equal(readFileSync(sub, 'utf8'), 'SUB');
    assert.ok(run(repo, 'worktree', 'list').includes(tree.path));
  }));

test('the second of two scratch folders cannot move: the first goes back', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () =>
  inRepo(async (repo, tree) => {
    const files = [scratch(tree.path, 'ROOT'), scratch(join(tree.path, 'app'), 'SUB')];
    const closed = join(tree.path, 'app', '.aibox');
    chmodSync(closed, 0o555);
    try {
      const r = await retireTree(tree, yes);
      assert.deepEqual([r.removed, r.why, r.scratch], [false, ['scratch'], []]);
      assert.deepEqual(files.map((f) => readFileSync(f, 'utf8')), ['ROOT', 'SUB']);
      assert.deepEqual(readdirSync(join(repo, '.aibox', 'scratch')), []);
    } finally {
      chmodSync(closed, 0o755);
    }
  }));

test('git refuses the removal: the scratch goes back to the worktree', () =>
  inRepo(async (repo, tree) => {
    const file = scratch(tree.path, 'ROOT');
    // Changed after the checks, right before the removal.
    const r = await retireTree(tree, () => (writeFileSync(join(tree.path, 'late.txt'), 'LATE'), true));
    assert.deepEqual([r.removed, r.why, r.scratch], [false, ['inUse'], []]);
    assert.equal(readFileSync(file, 'utf8'), 'ROOT');
    assert.deepEqual(readdirSync(join(repo, '.aibox', 'scratch')), []);
  }));

test('a local ignored file keeps the worktree when the main folder does not hold the same', () =>
  inRepo(async (repo, tree, dir) => {
    put(join(tree.path, 'node_modules', 'x', 'index.js'), 'SYNTHETIC');
    put(join(tree.path, 'tsconfig.tsbuildinfo'), 'SYNTHETIC');
    put(join(tree.path, '.env'), 'A=1');
    // Its folder holds nothing else: git still names the file.
    put(join(tree.path, 'config', '.env.local'), 'B=1');
    put(join(dir, 'elsewhere'), 'C=1');
    symlinkSync(join(dir, 'elsewhere'), join(tree.path, '.env.link'));
    put(join(repo, '.env'), 'A=2');
    const note = scratch(tree.path, 'ROOT');
    let r = await retireTree(tree, yes);
    assert.deepEqual([r.removed, r.why, r.files?.sort()], [false, ['ignored'], ['.env', 'config/.env.local']]);
    assert.ok(existsSync(note), 'nothing moved');
    writeFileSync(join(repo, '.env'), 'A=1');
    r = await retireTree(tree, yes);
    assert.deepEqual(r.files, ['config/.env.local']);
    put(join(repo, 'config', '.env.local'), 'B=1');
    r = await retireTree(tree, yes);
    assert.equal(r.removed, true, 'same files, a link, dependencies and build state do not keep it');
    assert.equal(readFileSync(join(dir, 'elsewhere'), 'utf8'), 'C=1');
  }));

test('files in an ignored folder, or in .aibox beside the scratch, keep the worktree too', () =>
  inRepo(async (repo, tree) => {
    put(join(tree.path, 'secrets', 'deep', 'key.txt'), 'SYNTHETIC');
    scratch(tree.path, 'ROOT');
    put(join(tree.path, '.aibox', 'report.md'), 'SYNTHETIC');
    const r = await retireTree(tree, yes);
    assert.deepEqual([r.why, r.files?.sort()], [['ignored'], ['.aibox/report.md', 'secrets/deep/key.txt']]);
    put(join(repo, 'secrets', 'deep', 'key.txt'), 'SYNTHETIC');
    rmSync(join(tree.path, '.aibox', 'report.md'));
    assert.equal((await retireTree(tree, yes)).removed, true);
  }));

test('a linked .aibox is left where it points', () =>
  inRepo(async (repo, tree) => {
    const note = scratch(repo, 'MAIN');
    put(join(repo, '.git', 'info', 'exclude'), '.aibox\n');
    symlinkSync(join(repo, '.aibox'), join(tree.path, '.aibox'));
    const r = await retireTree(tree, yes);
    assert.deepEqual([r.removed, r.scratch], [true, []]);
    assert.equal(readFileSync(note, 'utf8'), 'MAIN');
  }));

test('the master reads which files kept a worktree, that there are more, then where the scratch went', () =>
  inRepo(async (repo, tree, dir) => {
    for (let i = 0; i < 8; i++) put(join(tree.path, `.env.${i}`), 'SYNTHETIC');
    scratch(tree.path, 'ROOT');
    const { hub, s } = worker(dir, tree);
    try {
      const kept = await hub.retire(s);
      assert.match(kept, /\.env\.0, .*and others not listed/);
      assert.equal((kept.match(/\.env\.\d/g) ?? []).length, 5);
      for (let i = 0; i < 8; i++) rmSync(join(tree.path, `.env.${i}`));
      const to = join(repo, '.aibox', 'scratch', basename(tree.path));
      assert.ok((await hub.retire(s)).includes(to));
      assert.ok(hub.treeLine(s).includes(to), 'list_workers says it too');
    } finally {
      hub.killAll();
    }
  }));

test('a restart keeps a locked worktree and its scratch, and its worker starts again there', () =>
  inRepo(async (repo, tree, dir) => {
    const note = scratch(tree.path, 'ROOT');
    run(repo, 'worktree', 'lock', tree.path);
    const { hub: before, options } = worker(dir, tree);
    before.killAll();

    const after: Internal = new SessionManager(options);
    try {
      const back = after.sessions.get('w-1');
      assert.equal(back.tree.state, 'active');
      await after.retireLeftovers(); // What the start does for every idle worker.
      assert.deepEqual([back.tree.state, back.tree.kept], ['kept', ['locked']]);
      assert.equal(readFileSync(note, 'utf8'), 'ROOT');
      // Its next message: start() goes as far as its folder check, past which a program would be looked for.
      let checked = '';
      after.accountOf = () => { checked = back.tree.state; throw new Error('SYNTHETIC_STOP'); };
      await assert.rejects(after.start(back, true, { text: 'GO', images: [] }), /SYNTHETIC_STOP/);
      assert.equal(checked, 'active', 'in service again');
      assert.equal(back.cwd, tree.path);
    } finally {
      after.killAll();
    }
  }));

test('once unlocked, a worktree kept for its lock goes with its closed worker, its scratch first moved to the repo', () =>
  inRepo(async (repo, tree, dir) => {
    const note = scratch(tree.path, 'ROOT');
    run(repo, 'worktree', 'lock', '--reason', 'hub: scratch to keep', tree.path);
    const { hub, s } = worker(dir, tree);
    try {
      await hub.retire(s);
      assert.deepEqual([tree.state, tree.kept], ['kept', ['locked']]);
      run(repo, 'worktree', 'unlock', tree.path); // The command given in docs/purge-ephemeres.md: it touches no file.
      assert.equal(readFileSync(note, 'utf8'), 'ROOT');
      s.status = 'exited';
      hub.remove([s.id]); // Taken off the list by the user.
      await s.retiring;
      assert.equal(tree.state, 'removed');
      assert.equal(existsSync(tree.path), false);
      assert.equal(readFileSync(join(repo, '.aibox', 'scratch', basename(tree.path), 'hub-w', 'deep', 'note.md'), 'utf8'), 'ROOT');
      assert.doesNotMatch(run(repo, 'worktree', 'list'), /topic/);
    } finally {
      hub.killAll();
    }
  }));
