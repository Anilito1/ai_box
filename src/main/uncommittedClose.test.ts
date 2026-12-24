import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';
import { uncommittedIn } from './uncommitted';

// A worker the hub closes with work no commit has (Dec 2026, 8 to 10 times): never in silence. On a hub that launches
// nothing, a worker "running" without a program, in a real git checkout.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
type Reply = { content: { text: string }[]; isError?: boolean };
const MIN = 60_000;
const pending = () => new Promise<never>(() => undefined);

function hub(inGit = true) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-uncommitted-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const git = (...args: string[]) => execFileSync('git', ['-C', work, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (inGit) {
    git('init', '-b', 'hub/fixture');
    writeFileSync(join(work, 'kept.txt'), 'SYNTHETIC_FIXTURE');
    git('add', '.');
    git('-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', 'commit', '-m', 'Create fixture');
  }
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const m: Internal = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  });
  const told: string[] = [];
  m.notifyMaster = (shown: string, note: string) => void told.push(`${shown}\n${note}`);
  const stopped: string[] = [];
  m.stop = (id: string) => {
    stopped.push(id);
    const s = m.sessions.get(id);
    Object.assign(s, { query: null, inbox: null });
  };
  const s = m.create('id-w', 'worker', 'hub-w', '', work, '', null);
  const q = { close: () => undefined, interrupt: async () => undefined, context: pending, totals: pending, rateLimits: pending };
  /** Idle for that long, its program up. */
  const idle = (ms: number) => Object.assign(s, { started: true, status: 'idle', owesReport: false, query: q, inbox: new Inbox(), activeAt: Date.now() - ms });
  /** The look at its folders is over. */
  const looked = async () => {
    for (let i = 0; i < 1000 && s.dirtyChecking; i++) await new Promise((r) => setTimeout(r, 10));
  };
  const tool = (name: string) => async (args: unknown) => (await m.hubTools(m.create('master', 'master', 'hub-master', '', work, '', null)).find((x: Internal) => x.name === name).handler(args, {})) as Reply;
  return { m, s, work, git, told, stopped, idle, looked, tool, done: () => (m.killAll(), rmSync(dir, { recursive: true, force: true })) };
}

test('an idle worker with uncommitted work stays open and the master hears it once; committed, it closes', async () => {
  const { m, work, git, told, stopped, idle, looked, done } = hub();
  try {
    writeFileSync(join(work, 'NEW_WORK.ts'), 'export const x = 1;\n');
    writeFileSync(join(work, 'kept.txt'), 'CHANGED');
    idle(20 * MIN);
    m.closeIdle();
    await looked();
    assert.deepEqual(stopped, [], 'held');
    assert.equal(told.length, 1);
    assert.match(told[0], /^w stays open/, 'its display name');
    assert.match(told[0], /branch hub\/fixture\): 2 uncommitted file\(s\)/);
    assert.match(told[0], /NEW_WORK\.ts/);
    // The same files: held, not said again.
    idle(20 * MIN);
    m.closeIdle();
    await looked();
    assert.deepEqual(stopped, []);
    assert.equal(told.length, 1);
    // Once committed, the next sweep closes it.
    git('add', '.');
    git('-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', 'commit', '-m', 'Commit the work');
    idle(20 * MIN);
    m.closeIdle();
    await looked();
    assert.deepEqual(stopped, ['id-w']);
  } finally {
    done();
  }
});

test('files that change while it waits are no news; after it worked again they are, unless they are the same', async () => {
  const { m, s, work, told, idle, looked, done } = hub();
  const sweep = async () => {
    m.closeIdle();
    await looked();
  };
  try {
    writeFileSync(join(work, 'FIRST.ts'), '');
    idle(20 * MIN);
    await sweep();
    assert.equal(told.length, 1);
    // The user goes on editing in the shared checkout: the worker is still waiting, not a word.
    writeFileSync(join(work, 'SECOND.ts'), '');
    await sweep();
    assert.equal(told.length, 1);
    // It worked in between: the new file is said, once.
    s.activeAt += MIN;
    await sweep();
    assert.equal(told.length, 2);
    assert.match(told[1], /SECOND\.ts/);
    s.activeAt += MIN;
    await sweep();
    assert.equal(told.length, 2, 'the same files: said already');
  } finally {
    done();
  }
});

test('a message while the folder is looked at cancels the close', async () => {
  const { m, s, stopped, idle, looked, done } = hub();
  try {
    idle(20 * MIN);
    m.closeIdle();
    assert.equal(s.dirtyChecking, true);
    s.activeAt = Date.now();
    await looked();
    assert.deepEqual(stopped, [], 'woken meanwhile: not closed');
  } finally {
    done();
  }
});

test('the close the master asked for mid-turn is held at the end of the turn, and the idle sweep takes over', async () => {
  const { m, s, work, told, stopped, idle, looked, done } = hub();
  try {
    writeFileSync(join(work, 'NEW_WORK.ts'), '');
    idle(MIN);
    s.closeWhenDone = true;
    m.closeIfDone(s, s.query);
    await looked();
    assert.deepEqual(stopped, []);
    assert.equal(s.closeWhenDone, false, 'the close is off');
    assert.equal(told.length, 1);
    // Asked again, the same files: the master expects it gone, so it is answered again.
    s.closeWhenDone = true;
    m.closeIfDone(s, s.query);
    await looked();
    assert.deepEqual(stopped, []);
    assert.equal(told.length, 2);
  } finally {
    done();
  }
});

test('a close asked for while the idle sweep looks at the folder waits for it, never lost', async () => {
  const { m, s, stopped, idle, looked, done } = hub();
  const real = globalThis.setTimeout;
  try {
    idle(MIN);
    s.closeWhenDone = true;
    s.dirtyChecking = true;
    const later: (() => void)[] = [];
    globalThis.setTimeout = ((fn: () => void) => void later.push(fn)) as unknown as typeof setTimeout;
    m.closeIfDone(s, s.query);
    globalThis.setTimeout = real;
    assert.equal(later.length, 1, 'tried again later');
    s.dirtyChecking = false;
    later[0]();
    await looked();
    assert.deepEqual(stopped, ['id-w']);
  } finally {
    globalThis.setTimeout = real;
    done();
  }
});

test('close_worker: a turn started while the folder is looked at is not cut, it closes at its end', async () => {
  const { m, s, stopped, idle, tool, done } = hub();
  try {
    idle(MIN);
    const checkouts = m.checkoutsOf(s);
    m.checkoutsOf = () => {
      s.status = 'busy';
      return checkouts;
    };
    assert.match((await tool('close_worker')({ name: 'hub-w' })).content[0].text, /hub-w is finishing its turn: it will close by itself/);
    assert.deepEqual(stopped, []);
    assert.equal(s.closeWhenDone, true);
  } finally {
    done();
  }
});

test('close_worker refuses a worker with uncommitted work unless forced; forced, its answer says what stays', async () => {
  const { work, stopped, idle, tool, done } = hub();
  try {
    writeFileSync(join(work, 'NEW_WORK.ts'), '');
    idle(MIN);
    const close = tool('close_worker');
    const refused = (await close({ name: 'hub-w' })).content[0].text;
    assert.match(refused, /hub-w stays open: its folder holds work no commit has/);
    assert.match(refused, /NEW_WORK\.ts/);
    assert.match(refused, /force: true/);
    assert.deepEqual(stopped, []);
    const forced = (await close({ name: 'hub-w', force: true })).content[0].text;
    assert.deepEqual(stopped, ['id-w']);
    assert.match(forced, /Left on disk, uncommitted:\n.*NEW_WORK\.ts/);
  } finally {
    done();
  }
});

test('a clean worker closes as before; one that only reads is never looked at', async () => {
  const { m, s, work, stopped, idle, tool, done } = hub();
  try {
    idle(MIN);
    assert.doesNotMatch((await tool('close_worker')({ name: 'hub-w' })).content[0].text, /uncommitted/);
    assert.deepEqual(stopped, ['id-w']);
    writeFileSync(join(work, 'NEW_WORK.ts'), '');
    s.readOnly = true;
    assert.deepEqual(m.checkoutsOf(s), []);
  } finally {
    done();
  }
});

test('the workers a restart stopped are told with their uncommitted work, the clean ones not', async () => {
  const { m, s, work, told, done } = hub();
  try {
    await m.tellUncommitted([s]);
    assert.deepEqual(told, []);
    writeFileSync(join(work, 'NEW_WORK.ts'), '');
    await m.tellUncommitted([s]);
    assert.equal(told.length, 1);
    assert.match(told[0], /Workers the restart stopped with uncommitted work/);
    assert.match(told[0], /- w\n.*NEW_WORK\.ts/, 'by its display name');
  } finally {
    done();
  }
});

test('a folder outside git, or gone, has nothing to tell', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-uncommitted-none-'));
  try {
    assert.deepEqual(await uncommittedIn([dir, join(dir, 'gone')]), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the time the computer slept is nobody’s idleness: neither a close nor a stale sleep comes from it', () => {
  const { m, s, stopped, idle, done } = hub(false);
  try {
    let watched = 0;
    m.networkChanged = () => void watched++;
    const now = Date.now();
    m.wokeUp(now, 8 * 60 * MIN);
    assert.equal(watched, 1, 'the turns under way are watched as after a network change');
    // Idle 10 min before the night, 8 h asleep: under the 15 min close.
    idle(8 * 60 * MIN + 10 * MIN);
    assert.ok(Math.abs(m.idleMs(s) - 10 * MIN) < 1000);
    m.closeIdle();
    assert.deepEqual(stopped, []);
    // A background task left running, 1 h before the night: far from the 4 h stale sleep.
    Object.assign(s, { background: ['npm run dev'] });
    idle(9 * 60 * MIN);
    m.closeIdle();
    assert.deepEqual(stopped, []);
    // Idle 20 min while awake: closed (outside git, at once).
    Object.assign(s, { background: [] });
    idle(8 * 60 * MIN + 20 * MIN);
    m.closeIdle();
    assert.deepEqual(stopped, ['id-w']);
  } finally {
    done();
  }
});
