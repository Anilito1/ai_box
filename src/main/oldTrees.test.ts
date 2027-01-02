import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { KeepReason } from '../shared/parallel';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { foldersInUse } from './folderUse';
import type { McpHub } from './mcpHub';
import { DAY_MS, OldTrees, type OldTreesOptions } from './oldTrees';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';
import { makeTree, type WorkTree } from './worktrees';

// Worktrees whose worker is gone: listed, looked at each day, never taken from under someone who works there.

const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));

interface Place {
  dir: string;
  repo: string;
  bin: string;
  /** What the sessions answer. */
  hold: Map<string, KeepReason>;
  open(over?: Partial<OldTreesOptions>): OldTrees;
  tree(topic: string): Promise<WorkTree>;
}

/** Two days later, for every rule that counts from the last time a folder was touched. */
const LATER = 2 * DAY_MS;

/** The hubs a test opened: closed before its folder goes. */
const hubs: SessionManager[] = [];

async function inPlace(body: (p: Place) => Promise<void>): Promise<void> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hub-old-trees-')));
  try {
    const repo = join(dir, 'shop');
    const bin = join(dir, 'trash');
    mkdirSync(bin);
    put(join(repo, 'main.ts'), 'SYNTHETIC');
    put(join(repo, '.gitignore'), '.env\n');
    run(repo, 'init', '-q', '-b', 'main');
    run(repo, 'add', '.');
    run(repo, 'commit', '-q', '-m', 'Create fixture');
    const hold = new Map<string, KeepReason>();
    await body({
      dir, repo, bin, hold,
      open: (over = {}) =>
        new OldTrees({
          dataDir: dir, fresh: false, repos: () => [repo], posts: () => ['site'], hold: (t) => hold.get(t.path) ?? null, owned: () => [],
          trash: async (path) => renameSync(path, join(bin, basename(path))), changed: () => undefined, now: () => Date.now() + LATER, inUse: async () => new Set(), ...over,
        }),
      tree: async (topic) => (await makeTree(repo, '', topic)).tree,
    });
  } finally {
    for (const hub of hubs.splice(0)) hub.killAll();
    await dropFolder(dir);
  }
}

const why = (o: OldTrees) => Object.fromEntries(o.view().trees.map((t) => [t.name, t.why]));

test('worktrees an earlier version left are listed, and none goes before the user said yes', () =>
  inPlace(async ({ repo, dir, bin, open, tree }) => {
    const free = await tree('done');
    const env = await tree('secret');
    put(join(env.path, '.env'), 'ONLY HERE');
    // Not the hub's: another prefix, or a folder elsewhere.
    run(repo, 'worktree', 'add', '-q', '-b', 'me/own', join(dir, 'shop-own'));
    run(repo, 'worktree', 'add', '-q', '-b', 'hub/far', join(dir, 'elsewhere', 'shop-far'));
    const old = open();
    await old.look();
    assert.deepEqual(why(old), { 'shop-done': [], 'shop-secret': ['ignored'] });
    assert.equal(old.view().ask, true);
    assert.ok(old.view().trees.every((t) => (t.bytes ?? 0) > 0));
    // Asked at each start until answered, and the days go by.
    const again = open();
    assert.equal(again.view().ask, true);
    await again.look();
    assert.ok(existsSync(free.path));

    assert.deepEqual({ ...(await again.clean([free.path], [])), bytes: 0 }, { removed: 1, bytes: 0, kept: 0 });
    assert.ok(existsSync(join(bin, 'shop-done', 'main.ts')), 'in the trash, whole');
    assert.doesNotMatch(run(repo, 'worktree', 'list'), /shop-done/);
    assert.deepEqual(why(again), { 'shop-secret': ['ignored'] });
    assert.equal(open().view().ask, false);
    assert.ok(existsSync(join(dir, 'shop-own')) && existsSync(join(dir, 'elsewhere', 'shop-far')));
  }));

test('one the user unticks is theirs for good; "later" takes nothing', () =>
  inPlace(async ({ open, tree }) => {
    const [a, b] = [await tree('a'), await tree('b')];
    const old = open();
    await old.look();
    await old.clean([b.path], [a.path]);
    assert.deepEqual([existsSync(a.path), existsSync(b.path)], [true, false]);
    const next = open();
    await next.look();
    await next.clean([a.path], []);
    assert.ok(existsSync(a.path), 'never means never, even asked for by mistake');
    assert.equal(next.view().trees[0].never, true);
    // Taken back: it waits for a yes, it does not leave by itself.
    next.never(a.path, false);
    next.later();
    await next.look();
    assert.ok(existsSync(a.path));
    assert.equal(next.view().ask, false);
  }));

test('"now or not at all" writes no yes down: not after it, nor for an app that stops in the middle', () =>
  inPlace(async ({ dir, hold, open, tree }) => {
    const t = await tree('once');
    const written: boolean[] = [];
    const yes = () => (JSON.parse(readFileSync(join(dir, 'old-worktrees.json'), 'utf8')) as { trees: { agreed: boolean }[] }).trees.some((o) => o.agreed);
    let asked = false;
    const old = open({ hold: (o) => (asked && written.push(yes()), hold.get(o.path) ?? null) });
    await old.look();
    hold.set(t.path, 'repoBusy');
    asked = true;
    assert.equal((await old.clean([t.path], [], true)).kept, 1);
    assert.deepEqual([written.length > 0, written.includes(true), yes()], [true, false, false]);
    hold.clear();
    await open().look();
    assert.ok(existsSync(t.path), 'the daily look does not take it');
    assert.equal((await old.clean([t.path], [], true)).removed, 1, 'asked again, it goes');
  }));

test('the worktree of a worker that left the list goes once nothing keeps it', () =>
  inPlace(async ({ open, tree }) => {
    const t = await tree('left');
    put(join(t.path, 'new.ts'), 'NOT COMMITTED');
    const old = open({ fresh: true });
    old.add([t], 'hub-left');
    await old.look();
    assert.deepEqual(old.view().trees.map((v) => [v.worker, v.why]), [['hub-left', ['changes']]]);
    run(t.path, 'add', '.');
    run(t.path, 'commit', '-q', '-m', 'Work');
    const next = open();
    await next.look();
    assert.deepEqual(why(next), { 'shop-left': ['unpushed'] });
    run(t.repo, 'merge', '-q', t.branch);
    await next.look();
    assert.ok(!existsSync(t.path));
    assert.deepEqual(next.view().trees, []);
  }));

test('never a folder touched in the last day, held by a session, or where a program works', () =>
  inPlace(async ({ hold, open, tree }) => {
    const t = await tree('busy');
    const held = async (over: Partial<OldTreesOptions>) => {
      const old = open(over);
      old.add([t], 'hub-busy');
      await old.clean([t.path], []);
      assert.ok(existsSync(t.path));
      return old.view().trees[0].why;
    };
    assert.deepEqual(await held({ now: Date.now }), ['recent']);
    hold.set(t.path, 'repoBusy');
    assert.deepEqual(await held({}), ['repoBusy']);
    hold.clear();
    if (process.platform === 'win32') return;
    // Another worker's shell, whose own folder is elsewhere: the real check, on a real process.
    const child = spawn(process.execPath, ['-e', 'process.stdout.write("in"); setInterval(() => {}, 1000)'], { cwd: t.path });
    try {
      await new Promise((r) => child.stdout.once('data', r));
      assert.deepEqual(await held({ inUse: undefined }), ['inUse']);
    } finally {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
    }
    // Someone comes between the look and the removal.
    let asked = 0;
    assert.deepEqual(await held({ inUse: async (folders) => new Set(++asked > 1 ? folders : []) }), ['inUse']);
    const old = open();
    await old.look();
    assert.ok(!existsSync(t.path));
  }));

test('an open file counts as much as a current folder; no answer from the system keeps everything', { skip: process.platform !== 'linux' }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hub-folder-use-')));
  try {
    const [a, b] = [join(dir, 'a'), join(dir, 'a-b')];
    put(join(a, 'log'), '');
    put(join(b, 'log'), '');
    const child = spawn('sh', ['-c', 'exec 3>"$0"; echo in; exec sleep 60', join(b, 'log')], { cwd: '/' });
    await new Promise((r) => child.stdout.once('data', r));
    assert.deepEqual([...(await foldersInUse([a, b]))], [b]);
    child.kill('SIGKILL');
    assert.deepEqual([...(await foldersInUse([a, b], 'linux', join(dir, 'no-proc')))], [a, b]);
    assert.deepEqual([...(await foldersInUse([a, b], 'win32'))], []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a list nobody can read starts over, and still asks', () =>
  inPlace(async ({ dir, open, tree }) => {
    const t = await tree('x');
    writeFileSync(join(dir, 'old-worktrees.json'), JSON.stringify({ version: 1, searched: true, answered: true, trees: [{ path: '/' }, { ...t, path: join(dir, 'other', 'x') }] }));
    assert.deepEqual(open().view().trees, []);
    writeFileSync(join(dir, 'old-worktrees.json'), '{');
    const old = open();
    await old.look();
    utimesSync(t.path, new Date(), new Date());
    assert.equal(old.view().ask, true);
  }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

function hubOf(dir: string, oldTrees?: unknown): Internal {
  const cfg = loadConfig(join(dir, 'data'), 'en');
  cfg.workspaces = [dir];
  const hub = new SessionManager({
    cfg, dataDir: join(dir, 'data'), executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, capabilities: async () => '',
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, ...(oldTrees ? { oldTrees } : {}),
  } as never);
  hubs.push(hub);
  return hub;
}

test('no worktree of a repo goes while a worker of that repo is open, or was at work in the last day', () =>
  inPlace(async ({ dir, repo, open, tree }) => {
    // The worker sits in the main folder and works in a worktree nobody is known to own.
    const t = await tree('train');
    const hub = hubOf(dir);
    const s = hub.create('w-1', 'worker', 'hub-w', 'TASK', repo, '', null);
    s.activeAt = Date.now() - DAY_MS / 2;
    assert.equal(hub.treeHold(t), 'repoBusy', 'asleep since this morning');
    const old = open({ hold: (o) => hub.treeHold(o) });
    await old.look();
    assert.deepEqual(why(old), { 'shop-train': ['repoBusy'] });
    assert.equal(old.view().ask, false, 'nothing to offer');
    assert.deepEqual({ ...(await old.clean([t.path], [])), bytes: 0 }, { removed: 0, bytes: 0, kept: 1 });
    assert.ok(existsSync(t.path));

    s.activeAt = Date.now() - 2 * DAY_MS;
    assert.equal(hub.treeHold(t), null);
    s.inbox = {};
    assert.equal(hub.treeHold(t), 'repoBusy', 'open, idle for days');
    s.inbox = null;
    s.cwd = t.path;
    assert.equal(hub.treeHold(t), 'shared', 'its own folder');
    // At work in another repo.
    const other = join(dir, 'other');
    run(dir, 'init', '-q', other);
    Object.assign(s, { cwd: other, activeAt: Date.now() });
    assert.equal(hub.treeHold(t), null);
  }));

test('a worker removed from the list hands its worktrees over; one already gone is not', () =>
  inPlace(async ({ dir, tree }) => {
    const [kept, gone] = [await tree('kept'), { ...(await tree('gone')), state: 'removed' as const }];
    const handed: [string[], string][] = [];
    const hub = hubOf(dir, { add: (trees: WorkTree[], worker: string) => handed.push([trees.filter((t) => t.state !== 'removed').map((t) => t.path), worker]), look: async () => undefined });
    const s = hub.create('w-1', 'worker', 'hub-w', 'TASK', kept.path, '', null);
    Object.assign(s, { status: 'exited', tree: kept, extraTrees: [gone] });
    assert.deepEqual(hub.treePaths(), [kept.path]);
    hub.quitting = true; // Its own last check is not what is tried here.
    hub.remove(['w-1']);
    assert.deepEqual(handed, [[[kept.path], 'hub-w']]);
    assert.deepEqual(hub.treePaths(), []);
  }));
