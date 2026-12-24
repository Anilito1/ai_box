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
    for (const v of m.services.active()) await m.stopService(v.id);
    await s.retiring;
    m.killAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  };
  return { m, s, tree: primary.tree, told, done };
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

test('a worker held open by its uncommitted work still owns its service', async () => {
  const { m, s, tree, told, done } = await hub();
  try {
    await m.serviceStart(s, { command: job, name: 'long-job' });
    writeFileSync(join(tree.path, 'NEW_WORK.ts'), 'export const x = 1;\n');
    s.activeAt = Date.now() - 20 * MIN;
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
