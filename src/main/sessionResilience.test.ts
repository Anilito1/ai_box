import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { OlderFrom } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { policyOf, refusedPolicy } from './providers/capabilities';
import { claudeAdapter } from './providers/claude/adapter';

// Access internal lifecycle operations without starting an installed provider or using personal data.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const processStub = () => ({ close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never });
const prompt = (text: string) => ({ text, images: [] });
const turn = { type: 'turn', subtype: 'success', isError: false, result: 'done', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } };
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'session-resilience-'));
  const work = join(dir, 'work'); mkdirSync(work);
  const cfg = loadConfig(dir, 'en'); cfg.workspaces = [work];
  const options = { cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '' };
  const manager = new SessionManager(options), inner: Internal = manager;
  const s = inner.create('w-fixture', 'worker', 'WORKER_001', 'TASK_001', work, '', null);
  const q = processStub(); Object.assign(s, { started: true, status: 'idle', query: q, inbox: inner.deliveryInbox(s) });
  return { dir, manager, inner, s, q, options, done: () => { manager.killAll(); rmSync(dir, { recursive: true, force: true }); } };
}

test('readiness blocks unacknowledged policy without consuming the journaled input', async () => {
  for (const acknowledged of [false, true]) {
    const { inner, s, q, done } = fixture();
    try {
      const requested = { mode: 'default' as const, readOnly: false, cwd: '/tmp', extraDirs: [], readDirs: [] };
      Object.assign(q, { ready: async () => ({ models: [], commands: [] }), context: async () => ({ tokens: 0, size: 0, model: '' }), policy: policyOf('claude', requested, acknowledged ? 'default' : undefined) });
      inner.pushUser(s, prompt('QUEUED_POLICY_001')); s.inbox.pause();
      await inner.onReady(s, q);
      assert.equal(s.deliveries[0].state, 'queued');
      if (acknowledged) assert.equal((await s.inbox[Symbol.asyncIterator]().next()).value.content, 'QUEUED_POLICY_001');
      else {
        assert.equal(s.query, null);
        assert.ok([...s.items.values()].some((item: Internal) => /permission policy was not applied/.test(item.detail ?? '')));
      }
    } finally { done(); }
  }
});

test('a refused mode keeps the old displayed mode and queued delivery', async () => {
  const { manager, inner, s, q, done } = fixture();
  try {
    const requested = { mode: 'default' as const, readOnly: false, cwd: '/tmp', extraDirs: [], readDirs: [] };
    Object.assign(q, { policy: policyOf('claude', requested, 'default'), setMode: async () => {
      (q as Internal).policy = refusedPolicy((q as Internal).policy, { ...requested, roots: [], mode: 'plan' }, 'refused');
      throw new Error('refused');
    } });
    s.mode = 'default';
    inner.pushUser(s, prompt('QUEUED_POLICY_002'));
    manager.setMode(s.id, 'plan');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.mode, 'default');
    assert.equal(s.query, null);
    assert.equal(s.deliveries[0].state, 'queued');
  } finally { done(); }
});

test('a permission mode picked for a session outlives its program and the app; an accepted plan, its post\'s new mode do not wait for it', () => {
  const { dir, manager, inner, s, q, options, done } = fixture();
  let restored: SessionManager | undefined;
  try {
    options.cfg.permissionMode = 'bypassPermissions';
    assert.equal(inner.modeOf(s), 'bypassPermissions');
    Object.assign(s, { query: null, inbox: null, status: 'exited' });
    manager.setMode(s.id, 'default');
    assert.equal(inner.modeOf(s), 'default', 'picked asleep: it wakes up in it');
    manager.killAll();
    restored = new SessionManager(options);
    const back: Internal = (restored as Internal).sessions.get(s.id);
    assert.deepEqual([back.mode, (restored as Internal).modeOf(back)], ['default', 'default']);
    restored.setMode(s.id, 'plan');
    back.query = q;
    (restored as Internal).onEvent(back, q, { type: 'conversation', id: back.sessionId, mode: 'acceptEdits', effort: null, model: '' });
    assert.equal((restored as Internal).modeOf(back), 'bypassPermissions', 'the plan accepted, it does not go back to planning');
    back.query = null;
    restored.setMode(s.id, 'default');
    restored.killAll();
    const file = join(dir, 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    const entry = state.sessions.find((e: Internal) => e.id === s.id);
    for (const saved of ['anything', undefined]) {
      entry.userMode = saved;
      writeFileSync(file, JSON.stringify(state));
      const next = new SessionManager(options) as Internal;
      assert.equal(next.modeOf(next.sessions.get(s.id)), 'bypassPermissions', 'a value that is no mode, or a state from before');
      next.killAll();
    }
  } finally { restored?.killAll(); done(); }
});

test('state survives stop/restart with queued and sent inputs; provider queue counts do not replace receipts', async () => {
  const { dir, manager, inner, s, q, options, done } = fixture();
  let restored: SessionManager | undefined;
  try {
    inner.pushUser(s, prompt('FIRST_001'));
    await s.inbox[Symbol.asyncIterator]().next();
    inner.pushUser(s, prompt('SECOND_002'));
    inner.onEvent(s, q, turn);
    assert.equal(s.queued, 2, 'turn completion alone is not an input receipt');
    manager.killAll();
    restored = new SessionManager(options);
    const next: Internal = restored;
    const resumed = next.sessions.get(s.id);
    assert.deepEqual(resumed.deliveries.map((entry: Internal) => entry.state), ['unknown', 'queued']);
    resumed.inbox = next.deliveryInbox(resumed); resumed.query = processStub();
    assert.equal((await resumed.inbox[Symbol.asyncIterator]().next()).value.content, 'SECOND_002');
    next.onEvent(resumed, resumed.query, { type: 'promptTaken', text: 'FIRST_001' });
    assert.equal(resumed.queued, 1);
    const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    assert.deepEqual(saved.sessions.find((entry: Internal) => entry.id === s.id).deliveries.map((entry: Internal) => entry.state), ['acknowledged', 'sent']);
  } finally { restored?.killAll(); done(); }
});

test('a state saved by a version with the remote server loads without it, and a worker moved there gets its own conversation back', () => {
  const { dir, manager, s, options, done } = fixture();
  let restored: SessionManager | undefined;
  try {
    manager.killAll();
    const file = join(dir, 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    const entry = state.sessions.find((e: Internal) => e.id === s.id);
    Object.assign(entry, {
      sessionId: 'SERVER_CONV_001',
      remoteRun: { state: 'detached', conv: 'SERVER_CONV_001', seq: 4 },
      away: { localSessionId: 'LOCAL_CONV_001', localStarted: true, slug: 'o/r', branch: 'b', base: 'x', remoteCwd: '/r', since: 1 },
      awayPaused: true, awayOwes: true, sentIds: ['CALL_001'],
    });
    writeFileSync(file, JSON.stringify({ ...state, away: { since: 1, auto: false, phase: 'away' } }));
    restored = new SessionManager(options);
    const back: Internal = (restored as Internal).sessions.get(s.id);
    assert.equal(back.sessionId, 'LOCAL_CONV_001');
    assert.equal(back.started, true);
    for (const key of ['remoteRun', 'away', 'awayPaused', 'awayOwes', 'sentIds']) assert.equal(key in back, false, key);
    restored.killAll();
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal('away' in saved, false);
    assert.equal(JSON.stringify(saved).includes('SERVER_CONV_001'), false);
  } finally { restored?.killAll(); done(); }
});

test('a first input is journaled before asynchronous startup and remains queued when launch is stopped', async () => {
  const { dir, inner, s, done } = fixture();
  let release!: () => void;
  try {
    s.inbox = null; s.query = null; s.started = false;
    s.retiring = new Promise<void>(resolve => { release = resolve; });
    const start = inner.start(s, false, prompt('MISSION_BEFORE_START'));
    const persisted = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    assert.equal(persisted.sessions.find((entry: Internal) => entry.id === s.id).deliveries[0].state, 'queued');
    inner.stop(s.id); release(); await start;
    assert.equal(s.inbox, null);
    assert.equal(s.deliveries[0].state, 'queued');
    assert.equal(s.queued, 1);
  } finally { release?.(); done(); }
});

test('a finished parent stays active for agents, compaction, retries, approvals and transitions', () => {
  const { inner, s, q, done } = fixture();
  try {
    assert.equal(inner.settled(s), true);
    inner.onEvent(s, q, { type: 'agentTask', id: 'AGENT_001', state: 'start' });
    inner.onEvent(s, q, turn);
    assert.equal(inner.settled(s), false);
    assert.equal(inner.isWorking(s), true);
    inner.onEvent(s, q, { type: 'agentTask', id: 'AGENT_001', state: 'done' });
    assert.equal(inner.settled(s), true);
    for (const key of ['compacting', 'retrying', 'transitioning']) {
      s[key] = true;
      assert.equal(inner.settled(s), false, key); assert.equal(inner.isWorking(s), true, key);
      s[key] = false;
    }
    s.pending.set('APPROVAL_001', () => undefined);
    assert.equal(inner.settled(s), false);
  } finally { done(); }
});

test('concurrent fallback returns share one transition and retain every queued message', async () => {
  const { inner, s, done } = fixture();
  let finish!: (note: string) => void;
  try {
    s.home = ''; s.runAccount = 'default';
    let summaries = 0, switches = 0;
    inner.handoffNote = () => { summaries++; return new Promise<string>(resolve => { finish = resolve; }); };
    inner.switchProcess = () => { switches++; };
    const first = inner.goHome(s, prompt('FIRST'));
    const second = inner.goHome(s, prompt('SECOND'));
    assert.equal(summaries, 1); assert.equal(inner.settled(s), false);
    assert.deepEqual(s.deliveries.map((entry: Internal) => entry.state), ['queued', 'queued']);
    finish('HANDOFF'); await Promise.all([first, second]);
    assert.equal(switches, 1);
    assert.equal(s.deliveries[0].value.content, 'HANDOFF\n\nFIRST');
    assert.equal(s.deliveries[1].value.content, 'SECOND');
    assert.equal(s.transitioning, false);
  } finally { finish?.('HANDOFF'); done(); }
});

test('a fallback summary completing after stop cannot replace the stopped process', async () => {
  const { inner, s, done } = fixture();
  let finish!: (note: string) => void;
  try {
    s.home = ''; s.runAccount = 'default';
    let switches = 0;
    inner.handoffNote = () => new Promise<string>(resolve => { finish = resolve; });
    inner.switchProcess = () => { switches++; };
    const returning = inner.goHome(s, prompt('PENDING_001'));
    inner.stop(s.id); finish('STALE_HANDOFF'); await returning;
    assert.equal(switches, 0); assert.equal(s.query, null);
    assert.equal(s.deliveries[0].state, 'queued');
  } finally { finish?.('HANDOFF'); done(); }
});

test('late context responses cannot mutate the replacement conversation', async () => {
  const { inner, s, done } = fixture();
  let finish!: (context: unknown) => void;
  try {
    const old = { context: () => new Promise(resolve => { finish = resolve; }) };
    s.query = old;
    const refreshing = inner.refreshContext(s, old);
    s.query = processStub(); s.metrics = null;
    finish({ tokens: 999, size: 1000, model: 'old-model' }); await refreshing;
    assert.equal(s.metrics, null);
  } finally { done(); }
});

test('queued deliveries keep every isolated worktree available for resumption', async () => {
  const { inner, s, done } = fixture();
  try {
    inner.pushUser(s, prompt('UNRECEIVED_001'));
    s.inbox.close(); s.inbox = null; s.query = null;
    s.tree = { path: '/SYNTHETIC_PRIMARY', state: 'active', kept: [] };
    s.extraTrees = [{ path: '/SYNTHETIC_SECONDARY', state: 'active', kept: [] }];
    const result = await inner.retire(s);
    assert.match(result, /accusé de réception/);
    assert.equal(s.tree.state, 'kept'); assert.equal(s.extraTrees[0].state, 'kept');
    assert.equal(s.deliveries[0].state, 'queued');
  } finally { done(); }
});

test('messages that waited during a turn and came back coalesced leave the session idle, /clear allowed', async () => {
  const { manager, inner, s, q, done } = fixture();
  try {
    const next = s.inbox[Symbol.asyncIterator]();
    inner.onEvent(s, q, { type: 'promptTaken', text: 'MISSION_001' });
    inner.pushUser(s, { ...prompt('[Worker A] REPORT_A'), from: 'hub' }); await next.next();
    inner.pushUser(s, { ...prompt('[Worker B] REPORT_B'), from: 'hub' }); await next.next();
    inner.onEvent(s, q, { ...turn, queued: 2 }); // Both still wait in the provider.
    // Claude Code takes both together: one user message, one echo, their texts joined.
    inner.onEvent(s, q, { type: 'promptTaken', text: '[Worker A] REPORT_A\n[Worker B] REPORT_B' });
    inner.onEvent(s, q, turn);
    assert.equal(s.queued, 0);
    assert.equal(inner.isWorking(s), false);
    assert.deepEqual(manager.snapshot().sessions.find(v => v.id === s.id)?.busy, []);
  } finally { done(); }
});

test('a turn end settles inputs taken without a matching echo, and an unknown input never keeps a session working', async () => {
  const { inner, s, q, done } = fixture();
  try {
    const next = s.inbox[Symbol.asyncIterator]();
    inner.pushUser(s, prompt('FIRST_001')); await next.next();
    inner.pushUser(s, prompt('SECOND_002')); await next.next();
    inner.onEvent(s, q, { type: 'promptTaken', text: 'an echo worded otherwise' });
    inner.onEvent(s, q, turn);
    assert.equal(s.queued, 0, 'the provider holds nothing more: what was sent before its echo was taken');
    assert.equal(inner.isWorking(s), false);
    s.deliveries.push({ id: 'LOST_001', value: { content: 'LOST' }, state: 'unknown', createdAt: 0, updatedAt: 0 });
    inner.pushUser(s, prompt('THIRD_003')); await next.next();
    inner.onEvent(s, q, { type: 'promptTaken', text: 'THIRD_003' });
    inner.onEvent(s, q, turn);
    assert.equal(s.queued, 0);
    assert.equal(inner.isWorking(s), false);
  } finally { done(); }
});

test('/clear refused while the session itself works says why; forced, it says what it stopped', async () => {
  const { manager, inner, s, q, done } = fixture();
  try {
    let launched = 0;
    inner.launch = async () => { launched++; };
    inner.onEvent(s, q, { type: 'promptTaken', text: 'WORK_001' });
    inner.onEvent(s, q, { type: 'background', tasks: ['npm run dev'] });
    inner.pushUser(s, { ...prompt('[Worker A] REPORT_A'), from: 'hub' }); await s.inbox[Symbol.asyncIterator]().next();
    manager.clear(s.id);
    const notices = () => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => i.text);
    assert.match(notices().at(-1), /still working \(a turn in progress · 1 message not taken in yet · 1 background task: npm run dev\)/);
    assert.equal(launched, 0);
    manager.clear(s.id, true);
    assert.match(notices().at(-2), /stopping what was still under way: a turn in progress · 1 background task: npm run dev\.$/);
    assert.match(notices().at(-1), /1 message it had not taken in yet goes to the new conversation/);
    assert.deepEqual(s.deliveries.map((e: Internal) => e.state), ['queued'], 'the new conversation gets it');
    assert.deepEqual(inner.busyOf(s), [], 'the old process is gone');
    assert.equal(launched, 1);
  } finally { done(); }
});

// Reopen the real journal but intercept provider launches, including the master's.
function reopen(options: ReturnType<typeof fixture>['options']) {
  const next: Internal = new SessionManager(options);
  const launches: string[] = [];
  const reports: string[] = [];
  const prompts: string[] = [];
  next.launch = async (s: Internal, _resume: boolean, first?: { text: string }) => {
    if (first) prompts.push(first.text);
    if (s.role === 'worker') launches.push(s.name);
    Object.assign(s, { inbox: next.deliveryInbox(s), query: processStub(), status: 'idle' });
  };
  next.notifyMaster = (shown: string) => reports.push(shown);
  next.startMaster();
  return { next, launches, reports, prompts };
}

test('recreating a missing working folder never restarts its undelivered mission', async () => {
  const { manager, inner, s, options, done } = fixture();
  let next: Internal;
  try {
    manager.stop(s.id);
    s.started = false;
    rmSync(s.cwd, { recursive: true });
    await inner.launch(s, false, prompt('OLD_CLEANUP_MISSION'));
    assert.match(s.error, /folder not found/i);
    assert.equal(s.deliveries[0].state, 'queued');
    s.activeAt -= 2 * 86400_000;
    manager.killAll();
    mkdirSync(s.cwd);
    const boot = reopen(options);
    next = boot.next;
    assert.deepEqual(boot.launches, []);
    const back = next.sessions.get(s.id);
    assert.equal(back.status, 'exited');
    assert.match(back.error, /folder/i);
    assert.equal(back.queued, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.match(boot.reports.join('\n'), /WORKER_001.*folder/i);
    next.deliver(back, prompt('NEW_MESSAGE'));
    assert.deepEqual(boot.launches, [s.name]);
    assert.doesNotMatch(boot.prompts.join(' '), /OLD_CLEANUP_MISSION|TASK_001/);
  } finally { next?.killAll(); done(); }
});

for (const [label, patch, reason] of [
  ['closed worker with a pending message', { closed: true }, /closed/],
  ['finished worker', { status: 'idle', turnOver: true }, /finished/],
  ['failed turn with a leftover background task', { turnFailed: true, background: ['job'] }, /error/],
  ['worker being closed by the master', { closeWhenDone: true }, /closed/],
  ['worker with old activity', { activeAt: Date.now() - 4 * 3_600_000 }, /old/],
  ['worker waiting for permission', { status: 'attention' }, /approval/],
  ['worker with only a queued mission', { started: false }, /confirmed/],
] as const) {
  test(`restart leaves a ${label} stopped`, () => {
    const { manager, inner, s, options, done } = fixture();
    let next: Internal;
    try {
      if ('closed' in patch || 'started' in patch) inner.pushUser(s, prompt('pending'));
      else inner.markBusy(s, true);
      Object.assign(s, patch);
      if ('closed' in patch) manager.stop(s.id);
      manager.killAll();
      const boot = reopen(options);
      next = boot.next;
      assert.deepEqual(boot.launches, []);
      assert.match(boot.reports.join('\n'), reason);
    } finally { next?.killAll(); done(); }
  });
}

test('restart picks up all 14 interrupted workers, with one line each for turns and background tasks', () => {
  const { manager, inner, s, options, done } = fixture();
  let next: Internal;
  try {
    const names: string[] = [];
    for (let i = 0; i < 14; i++) {
      const current = i ? inner.create(`id-${i}`, 'worker', `hub-${i}`, 'mission', s.cwd, '', null) : s;
      Object.assign(current, { query: processStub(), inbox: inner.deliveryInbox(current), started: true, status: 'idle' });
      if (i % 2) current.background = ['build'];
      else inner.markBusy(current, true);
      names.push(current.name);
    }
    manager.killAll();
    const boot = reopen(options);
    next = boot.next;
    assert.deepEqual(boot.launches, names);
    assert.equal(boot.reports.length, 1);
    const lines = boot.reports[0].split('\n');
    assert.equal(lines.length, 14);
    lines.forEach((line, i) => assert.match(line, i % 2 ? /background/ : /interrupted turn/));
  } finally { next?.killAll(); done(); }
});

test('legacy restart accepts recent interrupted work but never a queue or a mission marker alone', () => {
  const { dir, manager, s, options, done } = fixture();
  let next: Internal;
  try {
    manager.killAll();
    const path = join(dir, 'state.json');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    const worker = data.sessions.find((entry: Internal) => entry.id === s.id);
    delete worker.restart;
    const queued = { id: 'old', value: { content: 'old' }, state: 'queued', createdAt: 0, updatedAt: 0 };
    data.sessions = [
      { ...worker, deliveries: [queued] },
      { ...worker, id: 'mission', name: 'hub-mission', resume: 'mission', started: false },
      { ...worker, id: 'work', name: 'hub-work', resume: 'work' },
      { ...worker, id: 'expired', name: 'hub-expired', resume: 'work', activeAt: 1 },
    ];
    writeFileSync(path, JSON.stringify(data));
    const boot = reopen(options);
    next = boot.next;
    assert.deepEqual(boot.launches, ['hub-work']);
    assert.equal(next.sessions.get(s.id).queued, 0);
    assert.equal(boot.reports[0].split('\n').length, 4);
  } finally { next?.killAll(); done(); }
});

test('figures alone are saved every ten seconds, anything else at the next save', () => {
  const { inner, s, done } = fixture();
  try {
    const saves: Internal[] = [];
    const idle: string[] = [];
    inner.stateWriter.write = (text: string) => saves.push(JSON.parse(text).sessions.find((entry: Internal) => entry.id === s.id));
    inner.stateWriter.seen = () => idle.push('seen');
    const due = () => { clearTimeout(inner.saveTimer); inner.saveChanges(); };
    due();
    assert.equal(saves.length, 1);
    s.lastMessage = 'a new line'; s.activeAt += 5000;
    due();
    assert.equal(saves.length, 1, 'a moving message rewrites the whole file');
    assert.deepEqual(idle, ['seen'], 'the next start must still read when the hub last ran');
    assert.ok(inner.saveTimer, 'the figure would never reach the disk');
    s.status = 'busy'; s.turnConfirmed = true; s.turnOver = false;
    due();
    assert.equal(saves.length, 2, 'a turn that starts waits');
    assert.equal(saves[1].restart, 'turn');
    assert.equal(saves[1].lastMessage, 'a new line');
    s.lastMessage = 'another';
    inner.savedAt -= 10_000;
    due();
    assert.equal(saves[2].lastMessage, 'another');
  } finally { done(); }
});

test('a turn ended after an immediate save is saved at the next one', () => {
  const { inner, s, done } = fixture();
  try {
    const saves: string[] = [];
    inner.stateWriter.write = (text: string) => saves.push(text);
    const due = () => { clearTimeout(inner.saveTimer); inner.saveChanges(); };
    due();
    s.status = 'busy'; s.turnConfirmed = true; s.turnOver = false;
    inner.save();
    s.status = 'idle'; s.turnOver = true;
    due();
    assert.equal(saves.length, 2, 'the disk still says the turn runs: a crash would run it again');
  } finally { done(); }
});

test('stopped before it moved to another account, a session can still move at its next limit', () => {
  const { inner, s, q, options, done } = fixture();
  try {
    options.cfg.fallback = { ...options.cfg.fallback, enabled: true };
    inner.nextStep = () => ({ account: 'a-other001', model: '' });
    const moves: string[] = [];
    inner.runFallback = async (x: Internal) => { moves.push(x.fallbackPending.step.account); };
    s.turnOver = false; s.status = 'busy';
    inner.onLimit(s, q, { kind: 'quota', resetsAt: null });
    assert.ok(s.fallbackPending);
    inner.stop(s.id);
    assert.equal(s.fallbackPending, null);

    const next = processStub();
    Object.assign(s, { status: 'idle', turnOver: true, query: next, inbox: inner.deliveryInbox(s) });
    inner.onLimit(s, next, { kind: 'quota', resetsAt: null });
    assert.deepEqual(moves, ['a-other001']);
  } finally { done(); }
});

test('a process replaced while the history is read: the conversation still shows it', async () => {
  const { inner, s, done } = fixture();
  const real = claudeAdapter.history;
  let finish!: () => void;
  try {
    claudeAdapter.history = () => new Promise((resolve) => { finish = () => resolve([{ role: 'user', id: 'u1', blocks: [{ type: 'text', text: 'EARLIER' }] }]); });
    const reading = inner.loadHistory(s);
    s.generation++;
    finish();
    await reading;
    assert.deepEqual([...s.items.values()].map((i: Internal) => i.text), ['EARLIER']);

    // Another conversation meanwhile: the old one does not come into it.
    s.items.clear(); s.historyLoad = null;
    const late = inner.loadHistory(s);
    s.sessionId = 'another';
    finish();
    await late;
    assert.equal(s.items.size, 0);
  } finally { claudeAdapter.history = real; done(); }
});

test('older messages are read from where the conversation starts, filed by topic, and leave the live state alone', async () => {
  const { inner, options, done } = fixture();
  const real = { history: claudeAdapter.history, older: claudeAdapter.older };
  const text = (role: 'user' | 'assistant', id: string, said: string) => ({ role, id, blocks: [{ type: 'text', text: said }] });
  const call = (id: string, name: string, input: object) => ({ role: 'assistant' as const, id: `f-${id}`, blocks: [{ type: 'tool_use', id, name, input }] });
  const asked: (string | number)[] = [];
  try {
    const master = inner.create('master', 'master', 'Master', '', options.cfg.workspaces[0], '', null);
    inner.topics.declare({ id: 'export', title: 'Export du jour', workers: [], awaiting: false });
    claudeAdapter.history = async () => [text('user', 'u9', 'La suite')];
    claudeAdapter.older = async (_id, _cwd, _ctx, before) => {
      asked.push(before);
      return before === 'u9'
        ? { messages: [text('user', 'u5', 'Et le ménage ?'), call('t5', 'Bash', { command: 'ls' }), text('assistant', 'a5', 'Fait.')], next: 700 }
        : { messages: [text('user', 'u1', "L'export ?"), call('d1', 'mcp__hub__topic', { id: 'export', title: 'Vieux titre', workers: [] }), text('assistant', 'a1', 'Prêt.')], next: null };
    };
    await inner.loadHistory(master);
    const all = await inner.older(master.id, null, null);
    assert.deepEqual([all.items.map((i: Internal) => i.id), all.next], [['u1', 'a1:0', 'u5', 't5', 'a5:0'], null]);
    assert.equal(all.items[3].result, '', 'a step of long ago is not running');
    asked.length = 0;
    const filed = await inner.older(master.id, 'export', null);
    assert.deepEqual(filed.items.map((i: Internal) => i.id), ['u1', 'a1:0']);
    assert.deepEqual(asked, ['u9', 700], 'it looks further back when a page has little of the topic');
    assert.equal(inner.topics.list()[0].title, 'Export du jour');
    assert.equal(master.items.size, 1);

    // The oldest items leave a long conversation: it goes on from the first step it still holds.
    for (let i = 0; i < 1600; i++) inner.upsert(master, { kind: i % 3 ? 'assistant' : 'tool', id: `n${i}`, name: 'Bash', summary: '', detail: '', diff: false, result: 'ok', isError: false, text: 'x', live: false });
    asked.length = 0;
    await inner.older(master.id, null, null);
    assert.equal(asked[0], [...master.items.keys()][0]);
    assert.equal(master.items.get(asked[0]).kind, 'tool');
    claudeAdapter.older = async () => { throw new Error('locked'); };
    assert.equal(await inner.older(master.id, null, null), null);
    assert.deepEqual(await inner.older('unknown', null, null), { items: [], next: null });
  } finally { Object.assign(claudeAdapter, real); done(); }
});

test('a message the agent has not read waits, in the thread again after a restart, until it is taken', async () => {
  const { manager, inner, s, q, options, done } = fixture();
  const { history } = claudeAdapter;
  const waiting = (m: Internal) => m.snapshot().sessions.find((x: Internal) => x.id === s.id).waiting;
  let next: Internal;
  try {
    inner.markBusy(s, true);
    assert.equal(waiting(inner), undefined);
    const say = (text: string) => { inner.pushUser(s, prompt(text)); return s.deliveries.at(-1).id; };
    const [one, two] = [say('PREMIER'), say('SECOND')];
    inner.pushUser(s, { ...prompt('[Hub] note'), from: 'hub' });
    assert.deepEqual(waiting(inner), [one, two], 'its own messages only');
    await s.inbox[Symbol.asyncIterator]().next();
    assert.deepEqual(waiting(inner), [one, two], 'sent is not read');
    inner.onEvent(s, q, { type: 'promptTaken', text: 'PREMIER' });
    assert.deepEqual(waiting(inner), [two]);
    manager.killAll();
    next = reopen(options).next;
    claudeAdapter.history = async () => [{ role: 'user', id: 'u1', blocks: [{ type: 'text', text: 'PREMIER' }] }];
    const back = next.sessions.get(s.id);
    back.historyLoad = null;
    back.items = new Map();
    await next.loadHistory(back);
    assert.deepEqual([...back.items.values()].map((i: Internal) => i.text), ['PREMIER', 'SECOND']);
    assert.deepEqual(waiting(next), [two]);
  } finally { claudeAdapter.history = history; next?.killAll(); done(); }
});

test('a command the program runs itself does not wait once it is sent', async () => {
  const { inner, s, done } = fixture();
  const waiting = () => inner.snapshot().sessions.find((x: Internal) => x.id === s.id).waiting;
  try {
    inner.markBusy(s, true);
    inner.pushUser(s, prompt('/context'));
    assert.deepEqual(waiting(), [s.deliveries.at(-1).id]);
    await s.inbox[Symbol.asyncIterator]().next();
    assert.equal(s.deliveries.at(-1).state, 'sent');
    assert.equal(waiting(), undefined);
  } finally { done(); }
});

test('the first message of a session that never started is in its thread after a restart', () => {
  const { manager, inner, s, options, done } = fixture();
  let next: Internal;
  try {
    inner.markBusy(s, true);
    inner.pushUser(s, prompt('PREMIER'));
    s.started = false;
    manager.killAll();
    next = reopen(options).next;
    const back = next.sessions.get(s.id);
    assert.equal(back.started, false);
    assert.deepEqual([...back.items.values()].filter((i: Internal) => i.kind === 'user').map((i) => i.text), ['PREMIER']);
  } finally { next?.killAll(); done(); }
});

test('older messages of a conversation that changed program are read where each part is written; a whole history is read once for all its pages', async () => {
  const { inner, s, done } = fixture();
  const real = { history: claudeAdapter.history, older: claudeAdapter.older };
  const tools = (name: string, n: number) => { for (let i = 0; i < n; i++) inner.upsert(s, { kind: i % 3 ? 'assistant' : 'tool', id: `${name}${i}`, name: 'Bash', summary: '', detail: '', diff: false, result: 'ok', isError: false, text: 'x', live: false }); };
  const asked: [string, string | number][] = [];
  let reads = 0;
  try {
    claudeAdapter.older = async (id, _cwd, _ctx, before) => { asked.push([id, before]); return { messages: [], next: null }; };
    const first = s.sessionId;
    tools('a', 1000);
    s.sessionId = 'second-conversation';
    tools('b', 502);
    await inner.older(s.id, null, null);
    assert.deepEqual(asked.at(-1), [first, [...s.items.keys()][0]]);
    tools('c', 1200);
    await inner.older(s.id, null, null);
    assert.deepEqual(asked.slice(-2), [['second-conversation', [...s.items.keys()][0]], [first, Number.MAX_SAFE_INTEGER]], 'then the end of the one it goes on from');

    // A place in the first conversation stays in it, though the oldest items held are now of the second.
    asked.length = 0;
    await inner.older(s.id, null, { conversation: first, before: 700 });
    assert.deepEqual(asked, [[first, 700]]);
    assert.equal(await inner.older(s.id, null, { conversation: 'unknown', before: 700 }), null);

    // The first conversation is gone from the disk: what the second one holds is still given.
    claudeAdapter.older = async (id) => (id === first ? null : { messages: [{ role: 'user', id: 'u1', blocks: [{ type: 'text', text: 'x' }] }], next: null });
    const kept = await inner.older(s.id, null, null);
    assert.deepEqual([kept.items.length, kept.next], [1, { conversation: first, before: Number.MAX_SAFE_INTEGER }]);
    assert.equal(await inner.older(s.id, null, kept.next), null);

    const [before] = s.items.keys();
    claudeAdapter.older = undefined;
    claudeAdapter.history = async (id) => {
      if (id === first) return [{ role: 'user' as const, id: 'z0', blocks: [{ type: 'text', text: 'first' }] }];
      reads++;
      return [...Array.from({ length: 700 }, (_, i) => ({ role: 'user' as const, id: `h${i}`, blocks: [{ type: 'text', text: `m${i}` }] })), { role: 'assistant' as const, id: 'x', blocks: [{ type: 'tool_use', id: before, name: 'Bash', input: {} }] }];
    };
    let from: OlderFrom | null = null;
    const got: string[] = [];
    do {
      const page: Internal = await inner.older(s.id, null, from);
      got.unshift(...page.items.map((i: Internal) => i.id));
      from = page.next;
    } while (from !== null);
    assert.deepEqual([got.length, got[0], got[1], reads], [701, 'z0', 'h0', 1]);
  } finally { Object.assign(claudeAdapter, real); done(); }
});

for (const [label, cut] of [['during a turn of the master', true], ['while the master was idle', false]] as const) {
  test(`restarted ${label}: its next message ${cut ? 'says its reply was cut' : 'says nothing of it'}`, () => {
    const { manager, inner, options, done } = fixture();
    let next: Internal;
    try {
      const master = inner.create('master', 'master', 'Master', '', options.cfg.workspaces[0], '', null);
      Object.assign(master, { started: true, status: 'idle', query: processStub(), inbox: inner.deliveryInbox(master) });
      if (cut) inner.markBusy(master, true);
      manager.killAll();
      next = reopen(options).next;
      const back = next.sessions.get('master');
      next.deliver(back, prompt('NEXT_MESSAGE'));
      const sent = String(back.deliveries.at(-1).value.content);
      assert.match(sent, /NEXT_MESSAGE/);
      assert.equal(/<hub-note>\nThe hub restarted during your last turn/.test(sent), cut);
      next.deliver(back, prompt('LATER'));
      assert.equal(String(back.deliveries.at(-1).value.content), 'LATER', 'said once');
    } finally { next?.killAll(); done(); }
  });
}
