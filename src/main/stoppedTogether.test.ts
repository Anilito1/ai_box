import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MASTER_RESTARTS } from '../shared/remote';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { memoryKills, outsideEnd, RAN_MS, TOGETHER_MS } from './outsideEnd';
import { claudeAdapter } from './providers/claude/adapter';
import { SessionManager } from './sessions';

// Programs ended from outside at the same moment: said once, with its cause, and every session started again.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const TERM = 'Claude Code process terminated by signal SIGTERM';

test('how a program ended from outside, in the words of each provider\'s client', () => {
  assert.deepEqual(outsideEnd(TERM), { signal: 'SIGTERM' });
  assert.deepEqual(outsideEnd('Claude Code process exited with code 143'), { signal: 'SIGTERM' });
  assert.deepEqual(outsideEnd('Claude Code process exited with code 137'), { signal: 'SIGKILL' });
  assert.deepEqual(outsideEnd('Claude Code process exited with code 1'), { code: 1 });
  assert.deepEqual(outsideEnd('codex exited (SIGKILL)'), { signal: 'SIGKILL' });
  assert.deepEqual(outsideEnd('gemini exited (1)'), { code: 1 });
  assert.equal(outsideEnd('API Error: 529 Overloaded'), null);
  assert.equal(outsideEnd('Invalid API key'), null);
  assert.equal(outsideEnd(''), null);
});

test('Linux\'s count of programs ended for lack of memory; none elsewhere', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vmstat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'vmstat'), 'nr_free_pages 12\noom_kill 3\nnuma_hit 4\n');
  assert.equal(memoryKills(join(dir, 'vmstat')), 3);
  assert.equal(memoryKills(join(dir, 'missing')), null);
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'stopped-together-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const options = { cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '' };
  const m: Internal = new SessionManager(options);
  m.memoryKills = null;
  const launches: { name: string; resume: boolean; text: string | null }[] = [];
  m.launch = async (s: Internal, resume: boolean, first?: { text: string }) => {
    launches.push({ name: s.name, resume, text: first ? m.withNote(s, first).text : null });
    Object.assign(s, { inbox: m.deliveryInbox(s), status: 'idle' });
  };
  const told: string[] = [];
  m.notifyMaster = (shown: string) => void told.push(shown);
  const session = (id: string, role: 'worker' | 'master', busy: boolean) => {
    const s = m.create(id, role, id === 'master' ? 'hub-master' : `hub-${id}`, 'TASK_001', work, '', null);
    let end!: (failure: string) => void;
    const ended = new Promise<string>((r) => (end = r));
    const q = { close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never,
      events: (async function* () { throw new Error(await ended); })() };
    Object.assign(s, { started: true, status: 'idle', query: q, inbox: m.deliveryInbox(s), launchedAt: Date.now() - 2 * RAN_MS });
    if (busy) m.markBusy(s, true);
    const over = m.consume(s, q, () => false, claudeAdapter);
    return { s, end: async (failure: string) => (end(failure), over) };
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    t.mock.timers.reset();
    m.killAll();
    rmSync(dir, { recursive: true, force: true });
  });
  const notices = (s: Internal) => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => String(i.text));
  return { dir, m, session, launches, told, notices };
}

test('sessions stopped together: one line each with the cause, all started again, the master told once', async (t) => {
  const { m, session, launches, told, notices } = fixture(t);
  const master = session('master', 'master', true);
  const [busy, idle] = [session('busy', 'worker', true), session('idle', 'worker', false)];
  busy.s.owesReport = true;
  for (const x of [master, busy, idle]) await x.end(TERM);
  assert.equal(launches.length, 0, 'looked at together a moment later');
  t.mock.timers.tick(TOGETHER_MS);
  for (const x of [master, busy, idle]) {
    assert.equal(notices(x.s).length, 1);
    assert.match(notices(x.s)[0]!, /^3 sessions were stopped at the same moment, at .+: another program .+\(signal SIGTERM\)\. They all start again/);
    assert.equal(x.s.error, '');
  }
  const of = (name: string) => launches.find((l) => l.name === name);
  assert.equal(launches.length, 3);
  assert.ok(launches.every((l) => l.resume));
  assert.match(of('hub-busy')!.text!, /your turn was cut: check where you were/);
  assert.equal(of('hub-idle')!.text, null, 'back, with nothing to do');
  assert.match(of('hub-master')!.text!, /hub-busy, hub-idle/);
  assert.equal(busy.s.owesReport, true);
  assert.deepEqual(told, [], 'no crash report on top');
  assert.equal(m.stopped.length, 0);
});

test('one session alone keeps its own error, as before', async (t) => {
  const { session, launches, told, notices } = fixture(t);
  const one = session('one', 'worker', true);
  await one.end(TERM);
  t.mock.timers.tick(TOGETHER_MS);
  assert.deepEqual(launches, []);
  assert.equal(told.length, 1);
  assert.ok(one.s.error);
  assert.ok(notices(one.s).every((n) => !/same moment/.test(n)));
});

test('programs that end with a code as soon as they start are not started again together', async (t) => {
  const { session, launches } = fixture(t);
  const both = [session('a', 'worker', true), session('b', 'worker', true)];
  for (const x of both) x.s.launchedAt = Date.now();
  for (const x of both) await x.end('Claude Code process exited with code 1');
  t.mock.timers.tick(TOGETHER_MS);
  assert.deepEqual(launches, []);
  assert.ok(both.every((x) => x.s.error));
});

test('stopped together again and again: no more restarts than the master may have', async (t) => {
  const { m, session, launches } = fixture(t);
  m.groupStops = Array.from({ length: MASTER_RESTARTS.max }, () => Date.now());
  const both = [session('a', 'worker', true), session('b', 'worker', true)];
  for (const x of both) await x.end(TERM);
  t.mock.timers.tick(TOGETHER_MS);
  assert.deepEqual(launches, []);
  assert.ok(both.every((x) => x.s.error));
});

test('a message that came first starts its session: it is not started twice', async (t) => {
  const { m, session, launches } = fixture(t);
  const both = [session('a', 'worker', true), session('b', 'worker', true)];
  for (const x of both) await x.end(TERM);
  m.send('a', 'NEW_MESSAGE');
  t.mock.timers.tick(TOGETHER_MS);
  assert.deepEqual(launches.map((l) => l.name), ['hub-a', 'hub-b']);
  assert.match(launches[0]!.text!, /NEW_MESSAGE/);
  assert.match(both[0]!.s.deliveries.map((e: Internal) => e.value.content).join() + both[0]!.s.backNote, /your turn was cut/, 'it hears of the cut too');
});

test('a session that was closing is not said to start again: it says how it ended, alone', async (t) => {
  const { session, launches, told, notices } = fixture(t);
  const [going, closing] = [session('going', 'worker', true), session('closing', 'worker', true)];
  closing.s.closeWhenDone = true;
  const master = session('master', 'master', true);
  for (const x of [going, closing, master]) await x.end(TERM);
  t.mock.timers.tick(TOGETHER_MS);
  assert.deepEqual(launches.map((l) => l.name), ['hub-going', 'hub-master']);
  assert.doesNotMatch(launches[1]!.text!, /hub-closing/);
  assert.ok(closing.s.error);
  assert.ok(notices(closing.s).every((n) => !/start again/.test(n)));
  assert.equal(told.length, 1, 'the master hears of that one');
});

test('stopped before its conversation existed: it gets its mission again', async (t) => {
  const { m, session, launches } = fixture(t);
  const [young, old] = [session('young', 'worker', true), session('old', 'worker', true)];
  young.s.started = false;
  m.pushUser(young.s, { text: 'MISSION_001', images: [], from: 'hub-master' });
  for (const e of young.s.deliveries) e.state = 'sent';
  for (const x of [young, old]) await x.end(TERM);
  t.mock.timers.tick(TOGETHER_MS);
  assert.equal(launches.find((l) => l.name === 'hub-young')!.resume, false);
  assert.deepEqual(young.s.deliveries.map((e: Internal) => [e.state, e.value.content]), [['queued', 'MISSION_001']]);
});

test('its own job still runs when its program is stopped: the state says so, and the end of the job wakes it', async (t) => {
  const { dir, m, session } = fixture(t);
  m.services.active = () => [{ kind: 'job', owner: 'hub-a' }];
  const a = session('a', 'worker', false);
  await a.end(TERM);
  m.killAll();
  assert.equal(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).sessions[0].awaitsJobs, true);
});

test('the computer shutting down ends the programs, then the app: their turns are saved as cut, to be taken up', async (t) => {
  const { dir, m, session } = fixture(t);
  const both = [session('a', 'worker', true), session('b', 'worker', true)];
  for (const x of both) await x.end(TERM);
  m.killAll();
  const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  assert.deepEqual(saved.sessions.map((s: Internal) => s.restart), ['turn', 'turn']);
});
