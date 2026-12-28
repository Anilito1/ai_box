import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { realPath } from './repos';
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
  // Its real path, as git prints it: the temporary folder is behind a link on a Mac, and has a short name on Windows.
  const dir = realPath(mkdtempSync(join(tmpdir(), 'hub-tree-scratch-')));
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

const hours = (n: number) => Date.now() - n * 3_600_000;

/** A hub with one worker, idle since yesterday, in this worktree. */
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
  Object.assign(s, { started: true, tree, activeAt: hours(24) });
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
    // Git writes its paths with slashes, on Windows too.
    assert.ok(run(repo, 'worktree', 'list').includes(tree.path.replaceAll('\\', '/')));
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

/** A start of the app as a kept worktree sees it: what the master is told, if anything. */
async function startAgain(hub: Internal): Promise<string[]> {
  const told: string[] = [];
  hub.notifyMaster = (_shown: string, note: string) => told.push(note);
  await hub.retireLeftovers();
  return told;
}

test('a kept worktree is looked at again at each start: said once, another reason once, gone once nothing is lost', () =>
  inRepo(async (repo, tree, dir) => {
    run(repo, 'worktree', 'lock', tree.path);
    const { hub, s } = worker(dir, tree);
    try {
      const first = await startAgain(hub);
      assert.equal(first.length, 1);
      assert.match(first[0] ?? '', /locked/);
      const lines = s.items.size;
      assert.deepEqual(await startAgain(hub), [], 'still locked: already said');
      assert.equal(s.items.size, lines, 'nothing in its conversation either');

      run(repo, 'worktree', 'unlock', tree.path);
      put(join(tree.path, '.env.local'), 'SYNTHETIC');
      const second = await startAgain(hub);
      assert.match(second.join(), /\.env\.local/);
      assert.deepEqual(tree.kept, ['ignored']);
      assert.deepEqual(await startAgain(hub), []);
      assert.equal(existsSync(join(tree.path, '.env.local')), true);

      put(join(repo, '.env.local'), 'SYNTHETIC');
      assert.equal((await startAgain(hub)).length, 1);
      assert.equal(tree.state, 'removed');
      assert.equal(existsSync(tree.path), false);
      assert.deepEqual(await startAgain(hub), []);
    } finally {
      hub.killAll();
    }
  }));

test('a start leaves the worktree of a worker that worked in the last hours, or was cut in its work, to its next message', () =>
  inRepo(async (_repo, tree, dir) => {
    const { hub, s } = worker(dir, tree);
    try {
      s.activeAt = hours(1);
      assert.deepEqual(await startAgain(hub), []);
      assert.deepEqual([tree.state, existsSync(tree.path)], ['active', true]);
      s.activeAt = hours(24);
      await hub.retireLeftovers(new Set([s]));
      assert.deepEqual([tree.state, existsSync(tree.path)], ['active', true]);
      await startAgain(hub);
      assert.equal(tree.state, 'removed');
    } finally {
      hub.killAll();
    }
  }));

for (const [saved, ageH, kept] of [
  ['idle', 1, true],
  ['turn', 9, true],
  ['approval', 9, true],
  ['pending', 9, true],
  ['failed', 9, true],
  ['failed', 100, false],
  ['idle', 9, false],
  ['closed', 9, false],
] as const) {
  test(`a restart ${kept ? 'keeps' : 'may remove'} the clean worktree of a worker left "${saved}" ${ageH} h ago`, () =>
    inRepo(async (_repo, tree, dir) => {
      const { hub, options } = worker(dir, tree);
      hub.killAll();
      const file = join(dir, 'state.json');
      const state = JSON.parse(readFileSync(file, 'utf8'));
      for (const w of state.sessions) if (w.id === 'w-1') Object.assign(w, { restart: saved, activeAt: hours(ageH) });
      writeFileSync(file, JSON.stringify(state));
      const after: Internal = new SessionManager(options);
      const pass = after.retireLeftovers.bind(after);
      let done: Promise<void> | undefined;
      after.launch = async () => undefined;
      after.retireLeftovers = (unfinished: unknown) => (done = pass(unfinished));
      // Its git status would still hold the folder the test removes.
      after.tellUncommitted = async () => undefined;
      try {
        after.startMaster();
        await done;
        assert.equal(existsSync(tree.path), kept);
        assert.equal(after.sessions.get('w-1').tree.state, kept ? 'active' : 'removed');
      } finally {
        after.killAll();
      }
    }));
}

test('at a start, a build output or a log found only in the worktree keeps it; dependencies do not', () =>
  inRepo(async (repo, tree, dir) => {
    put(join(repo, '.git', 'info', 'exclude'), 'dist/\n*.log\n');
    put(join(tree.path, 'node_modules', 'pkg', 'index.js'), 'SYNTHETIC');
    put(join(tree.path, 'dist', 'report.html'), 'SYNTHETIC');
    const { hub } = worker(dir, tree);
    try {
      assert.match((await startAgain(hub)).join(), /dist\/report\.html/);
      assert.deepEqual([tree.state, tree.kept], ['kept', ['ignored']]);
      rmSync(join(tree.path, 'dist'), { recursive: true });
      await startAgain(hub);
      assert.equal(tree.state, 'removed');
    } finally {
      hub.killAll();
    }
  }));

test('a worktree another worker or a post works in stays, for as long as they do', () =>
  inRepo(async (_repo, tree, dir) => {
    const { hub, s } = worker(dir, tree);
    const other = hub.create('w-2', 'worker', 'hub-other', 'TASK', join(tree.path, 'app'), '', null);
    try {
      assert.match(await hub.retire(s), /another worker/);
      assert.deepEqual([tree.state, tree.kept], ['kept', ['shared']]);
      assert.deepEqual(await startAgain(hub), []);
      assert.equal(existsSync(tree.path), true);
      other.cwd = dir;
      await startAgain(hub);
      assert.equal(tree.state, 'removed');
    } finally {
      hub.killAll();
    }
  }));

test('a worker written to during the last check keeps its worktree and its scratch', () =>
  inRepo(async (_repo, tree) => {
    const note = scratch(tree.path, 'ROOT');
    let asked = 0;
    const r = await retireTree(tree, () => ++asked === 1);
    assert.deepEqual([r.removed, r.why, asked], [false, [], 2]);
    assert.equal(readFileSync(note, 'utf8'), 'ROOT');
  }));

test('a diagnosis that is over does not keep the worktree of the worker it read', () =>
  inRepo(async (_repo, tree, dir) => {
    const { hub, s } = worker(dir, tree);
    const diag = hub.create('w-2', 'worker', 'hub-diag', 'TASK', tree.path, '', null);
    diag.diagOf = { target: s.id, dirs: [], reported: true };
    try {
      await hub.retire(s);
      assert.equal(tree.state, 'removed');
    } finally {
      hub.killAll();
    }
  }));

test('an ignored file written while the worktree was being checked keeps it', () =>
  inRepo(async (_repo, tree) => {
    const note = scratch(tree.path, 'ROOT');
    const r = await retireTree(tree, () => (put(join(tree.path, 'secrets', 'key.txt'), 'SYNTHETIC'), true));
    assert.deepEqual([r.removed, r.why, r.files], [false, ['ignored'], ['secrets/key.txt']]);
    assert.equal(readFileSync(note, 'utf8'), 'ROOT', 'its scratch is back');
  }));

test('a closed worker leaves its results in out/, build/ and logs in the main scratch, at their place', () =>
  inRepo(async (repo, tree) => {
    put(join(repo, '.git', 'info', 'exclude'), 'out/\nbuild/\ndist/\n*.log\n');
    put(join(repo, 'build', 'same.js'), 'BUILT');
    put(join(tree.path, 'build', 'same.js'), 'BUILT');
    put(join(tree.path, 'dist', 'app.js'), 'BUILT');
    put(join(tree.path, 'out', 'report.csv'), 'ONLY HERE');
    put(join(tree.path, 'app', 'run.log'), 'TRACE');
    put(join(tree.path, 'node_modules', 'pkg', 'build', 'x.js'), 'DEP');
    const r = await retireTree(tree, yes);
    assert.equal(r.removed, true);
    const kept = join(repo, '.aibox', 'scratch', `${basename(tree.path)}-results`);
    assert.deepEqual(r.scratch, [kept]);
    assert.equal(readFileSync(join(kept, 'out', 'report.csv'), 'utf8'), 'ONLY HERE');
    assert.equal(readFileSync(join(kept, 'app', 'run.log'), 'utf8'), 'TRACE');
    assert.deepEqual(readdirSync(kept).sort(), ['app', 'out'], 'neither the same build nor a dependency');
  }));

test('a result in an out/ or build/ folder git tracks a part of is kept too', () =>
  inRepo(async (repo) => {
    put(join(repo, '.git', 'info', 'exclude'), 'out/*\n!out/.gitkeep\nbuild/*\n');
    for (const file of ['out/.gitkeep', 'build/tracked.txt']) put(join(repo, file), '');
    run(repo, 'add', '-f', 'out/.gitkeep', 'build/tracked.txt');
    run(repo, 'commit', '-q', '-m', 'Track a part');
    const { tree } = await makeTree(repo, 'post', 'part');
    put(join(tree.path, 'out', 'report.md'), 'ONLY HERE');
    put(join(tree.path, 'build', 'deep', 'figures.csv'), 'ONLY HERE');
    assert.equal((await retireTree(tree, yes)).removed, true);
    const kept = join(repo, '.aibox', 'scratch', `${basename(tree.path)}-results`);
    assert.equal(readFileSync(join(kept, 'out', 'report.md'), 'utf8'), 'ONLY HERE');
    assert.equal(readFileSync(join(kept, 'build', 'deep', 'figures.csv'), 'utf8'), 'ONLY HERE');
  }));

test('results that cannot be moved keep the worktree, whole', { skip: process.platform === 'win32' }, () =>
  inRepo(async (repo, tree) => {
    put(join(repo, '.git', 'info', 'exclude'), 'out/\n');
    put(join(tree.path, 'out', 'report.csv'), 'ONLY HERE');
    put(join(repo, '.aibox', '.gitignore'), '*\n');
    mkdirSync(join(repo, '.aibox', 'scratch'));
    chmodSync(join(repo, '.aibox', 'scratch'), 0o500);
    try {
      const r = await retireTree(tree, yes);
      assert.deepEqual([r.removed, r.why], [false, ['scratch']]);
      assert.equal(readFileSync(join(tree.path, 'out', 'report.csv'), 'utf8'), 'ONLY HERE');
    } finally {
      chmodSync(join(repo, '.aibox', 'scratch'), 0o700);
    }
  }));
