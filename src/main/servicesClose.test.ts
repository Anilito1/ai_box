import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';
import { makeTrees } from './worktrees';

// A worker's close and its services: a real git worktree, a real process, on a hub that launches no agent.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const MIN = 60_000;
const pending = () => new Promise<never>(() => undefined);
const job = `"${process.execPath}" -e "setTimeout(()=>{},60000)"`;
async function until(what: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-services-close-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-b', 'main');
  writeFileSync(join(repo, 'kept.txt'), 'SYNTHETIC_FIXTURE');
  git('add', '.');
  git('-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', 'commit', '-m', 'Create fixture');
  const { primary } = await makeTrees([repo], 'fixture-post', 'fixture-task');
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [repo];
  const m: Internal = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  });
  const told: string[] = [];
  m.notifyMaster = (shown: string, note: string) => void told.push(`${shown}\n${note}`);
  const s = m.create('id-w', 'worker', 'hub-w', '', primary.cwd, '', null);
  const q = { close: () => undefined, interrupt: async () => undefined, context: pending, totals: pending, rateLimits: pending };
  // Idle for twenty minutes, its handoff note written, its program up.
  Object.assign(s, { tree: primary.tree, started: true, status: 'idle', owesReport: false, handoffDone: true, query: q, inbox: new Inbox(), exit: Promise.resolve(), activeAt: Date.now() - 20 * MIN });
  const done = async () => {
    for (const v of m.services.active()) await m.stopService(v.id, 'hub-w');
    await s.retiring;
    m.killAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  };
  return { m, s, dir, tree: primary.tree, told, done };
}

test('a closed worker keeps its worktree while its service runs there; the master is told once, the folder goes after it', async () => {
  const { m, s, tree, told, done } = await hub();
  try {
    await m.serviceStart(s, { command: job, name: 'long-job' });
    m.stop(s.id);
    await until(() => tree.state === 'kept');
    assert.deepEqual(tree.kept, ['service']);
    assert.ok(existsSync(join(tree.path, 'kept.txt')));
    m.tellOrphans();
    m.tellOrphans();
    assert.equal(told.length, 1);
    assert.match(told[0], /long-job/);
    const [v] = m.snapshot().services;
    assert.deepEqual([v.state, v.ownerClosed], ['running', true]);
    await m.stopService('long-job');
    await until(() => tree.state === 'removed');
    assert.equal(existsSync(join(tree.path, 'kept.txt')), false);
  } finally {
    await done();
  }
});

test('a job taken out of the queue lets go of the closed worker\'s worktree', async () => {
  const { m, s, tree, done } = await hub();
  try {
    // More memory than any computer has: it waits.
    await m.serviceStart(s, { command: job, name: 'train', heavy: 'cpu', ram_gb: 4096 });
    m.stop(s.id);
    await until(() => tree.state === 'kept');
    assert.deepEqual(tree.kept, ['service']);
    await m.stopService('train');
    await until(() => tree.state === 'removed');
  } finally {
    await done();
  }
});

test('a job\'s owner hears that the user stopped it, not its own stop; and what ended while the app was closed', async () => {
  const { m, s, told, done } = await hub();
  const heard: string[] = [];
  m.deliver = (to: { name: string }, p: { shown: string }) => void heard.push(`${to.name}: ${p.shown}`);
  try {
    await m.serviceStart(s, { command: job, name: 'scan' });
    await m.stopService('scan', 'hub-w');
    assert.deepEqual(heard, []);
    await m.serviceStart(s, { command: job, name: 'train' });
    await m.stopService('train');
    assert.equal(heard.length, 1);
    assert.match(heard[0], /^hub-w: Your job train \(id \w+\) was stopped by the user/);

    const end = { why: 'exited', code: 0, at: Date.now() };
    const service = { id: 'a1', name: 'night-scan', owner: 'hub-w', kind: 'job', url: null, end };
    m.services.endedAway = () => [{ service, output: 'ok' }, { service: { ...service, id: 'b2', owner: 'hub-gone', end: { ...end, why: 'lost', code: null } }, output: '' }];
    await m.tellEndedAway();
    assert.match(heard[1], /^hub-w: Your job night-scan \(id a1\) ended while AI Box was closed, code 0\.$/);
    assert.match(told[0], /^Job night-scan \(id b2\) of hub-gone, closed, was cut while AI Box was closed/);
  } finally {
    await done();
  }
});

test('a worker held open by its uncommitted work still owns its service', async () => {
  const { m, s, tree, told, done } = await hub();
  try {
    await m.serviceStart(s, { command: job, name: 'long-job' });
    writeFileSync(join(tree.path, 'NEW_WORK.ts'), 'export const x = 1;\n');
    s.activeAt = Date.now() - m.opts.cfg.lifecycle.staleHours * 60 * MIN;
    m.closeIdle();
    await until(() => !s.dirtyChecking);
    assert.ok(s.inbox, 'held');
    assert.equal(tree.state, 'active');
    assert.equal(told.length, 1);
    assert.match(told[0], /NEW_WORK\.ts/);
    m.tellOrphans();
    assert.equal(told.length, 1, 'its service is not an orphan');
    assert.equal(m.snapshot().services[0].ownerClosed, undefined);
  } finally {
    await done();
  }
});

test('an idle worker is not closed while a job of its own runs; a server alone does not hold it', async () => {
  const { m, s, done } = await hub();
  const { tree } = s;
  try {
    await m.serviceStart(s, { command: job, name: 'long-job' });
    s.activeAt = Date.now() - 20 * MIN;
    m.closeIdle();
    await until(() => !s.dirtyChecking);
    assert.ok(s.inbox, 'its job runs');
    await m.stopService('long-job', 'hub-w');
    s.activeAt = Date.now() - 20 * MIN;
    m.closeIdle();
    await until(() => !s.inbox && tree.state === 'removed');
  } finally {
    await done();
  }
});

test('a worker closed after hours, or by the app\'s stop, is woken by the end of its job; one the master closed is not', async () => {
  const { m, s, dir, tree, told, done } = await hub();
  const heard: string[] = [];
  m.deliver = (to: { name: string }, p: { text: string }) => void heard.push(`${to.name}: ${p.text}`);
  const saved = () => m.persisted().find((x: { id: string }) => x.id === s.id).awaitsJobs;
  // A job that ends when the test says so: one that lasted a set time was over too early on a loaded machine.
  const endsOn = (flag: string) =>
    `"${process.execPath}" -e "setInterval(()=>{if(require('fs').existsSync(process.argv[1])){console.log('RESULT_7');process.exit(3)}},50)" "${join(dir, flag)}"`;
  const end = (flag: string) => writeFileSync(join(dir, flag), '');
  try {
    await m.serviceStart(s, { command: endsOn('first'), name: 'long-job' });
    assert.equal(saved(), true, 'the app stopped now would leave a worker to wake');
    s.activeAt = Date.now() - m.opts.cfg.lifecycle.staleHours * 60 * MIN;
    m.closeIdle();
    await until(() => !s.inbox);
    assert.equal(saved(), true);
    assert.equal(s.retiring, null, 'its worktree waits with it');
    m.tellOrphans();
    assert.deepEqual(told, [], 'nobody has to look after its job');
    end('first');
    await until(() => heard.length > 0);
    assert.match(heard[0], /^hub-w: .*long-job.*code 3[\s\S]*RESULT_7/);
    assert.deepEqual(told, []);

    Object.assign(s, { inbox: new Inbox(), status: 'idle' });
    tree.state = 'active';
    await m.serviceStart(s, { command: endsOn('second'), name: 'other-job' });
    m.stop(s.id);
    assert.equal(saved(), false);
    end('second');
    await until(() => told.some((x) => /other-job/.test(x) && /RESULT_7/.test(x)));
    assert.equal(heard.length, 1);
  } finally {
    await done();
  }
});
