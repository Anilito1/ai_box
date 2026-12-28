import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { cgroupOf, JOB_ENV, startOf } from './procTree';
import { SessionManager } from './sessions';
import { leftByLastRun, ownerOf, type StateOwner } from './stateOwner';
import { alive } from './updateExec';

// What a hub's start may end: the programs of an earlier run of its own folder, now over. Never those of a hub at work.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const linux = process.platform === 'linux';
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean): Promise<boolean> {
  for (let i = 0; i < 100 && !ok(); i++) await later(50);
  return ok();
}

/** A hub's folder whose state lists one real program, started for this test under a hub's mark. */
function lastRun(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'state-owner-'));
  const dir = join(root, 'data');
  const work = join(root, 'work');
  mkdirSync(dir);
  mkdirSync(work);
  const options = (dataDir: string) => {
    const cfg = loadConfig(dataDir, 'en');
    cfg.workspaces = [work];
    return { cfg, dataDir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '' };
  };
  const job = `AIBox-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { env: { ...process.env, [JOB_ENV]: job }, stdio: 'ignore' });
  const program = { pid: child.pid as number, startedAt: Date.now(), job, cgroup: cgroupOf('self') };
  const first: Internal = new SessionManager(options(dir));
  first.create('w-owner', 'worker', 'hub-owner', 'TASK_001', work, '', null).started = true;
  first.killAll();
  const file = join(dir, 'state.json');
  const write = (change: (state: Internal) => void) => {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    state.sessions[0].procs = [program];
    change(state);
    writeFileSync(file, JSON.stringify(state));
  };
  const managers: SessionManager[] = [];
  t.after(() => {
    child.kill('SIGKILL');
    for (const m of managers) m.killAll();
    rmSync(root, { recursive: true, force: true });
  });
  const open = (dataDir = dir) => {
    const m: Internal = new SessionManager(options(dataDir));
    managers.push(m);
    return m;
  };
  return { root, dir, program, child, write, open };
}
/** A hub that is over: a PID nothing runs under. */
const over = (o: StateOwner): StateOwner => ({ ...o, pid: 999_999_999 });

test('a real leftover of this folder\'s last run is ended', { skip: !linux }, async (t) => {
  const { dir, program, write, open } = lastRun(t);
  write((state) => (state.owner = over(ownerOf(dir))));
  open();
  assert.ok(await until(() => !alive(program.pid)));
});

test('a state copied to another folder ends nothing, whether its hub still runs or not', { skip: !linux }, async (t) => {
  const { root, dir, program, write, open } = lastRun(t);
  write((state) => (state.owner = over(ownerOf(dir))));
  const copy = join(root, 'copy');
  cpSync(dir, copy, { recursive: true });
  const m = open(copy);
  await later(1500);
  assert.ok(alive(program.pid));
  assert.ok(m.sessions.get('w-owner'), 'the conversation is there all the same');
  assert.deepEqual(m.sessions.get('w-owner').procs, [], 'nor is it ended later, when the session closes');
});

test('a folder another hub at work holds, and a state that does not say who wrote it, end nothing', { skip: !linux }, async (t) => {
  const { dir, program, child, write, open } = lastRun(t);
  // Its hub: a process alive under the PID and start written down.
  write((state) => (state.owner = { ...ownerOf(dir), pid: child.pid, started: startOf(child.pid as number) }));
  open();
  write((state) => delete state.owner);
  const m = open();
  await later(1500);
  assert.ok(alive(program.pid));
  assert.ok(m.sessions.get('w-owner'));
});

test('a program that started at another time than the one written down is not it', { skip: !linux }, async (t) => {
  const { dir, program, write, open } = lastRun(t);
  write((state) => {
    state.owner = over(ownerOf(dir));
    state.sessions[0].procs = [{ ...program, startedAt: program.startedAt - 60_000 }];
  });
  open();
  await later(1500);
  assert.ok(alive(program.pid));
});

test('proof of a last run: same folder, and its hub over, whatever got its PID since', async (t) => {
  const { dir, child } = lastRun(t);
  const owner = ownerOf(dir);
  const running = { ...owner, pid: child.pid as number, started: linux ? startOf(child.pid as number) : Date.now() };
  assert.equal(await leftByLastRun(over(owner), dir), true);
  assert.equal(await leftByLastRun(over({ ...owner, dir: `${owner.dir}-other` }), dir), false);
  assert.equal(await leftByLastRun(running, dir), false);
  // A Mac lists no start of a process: a PID that runs may be the hub's, and nothing is ended there anyway.
  assert.equal(await leftByLastRun({ ...running, started: running.started - (linux ? 1 : 3_600_000) }, dir), process.platform !== 'darwin', 'its PID went to another process');
  if (linux) assert.equal(await leftByLastRun({ ...running, started: 0 }, dir), false, 'a start nobody could read proves nothing');
  for (const unsaid of [undefined, null, {}, { dir: owner.dir }, { ...owner, started: undefined }]) assert.equal(await leftByLastRun(unsaid, dir), false);
});
