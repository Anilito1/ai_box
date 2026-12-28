import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { pulseState } from '../shared/pulse';
import type { ChatItem, SessionView, TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { translate } from './providers/claude/events';
import { CodexStream } from './providers/codex/events';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// What the working line reads, from the events of a process to the view the windows get.

interface Fake {
  id: string;
  status: string;
  query: unknown;
  inbox: unknown;
  started: boolean;
  closeWhenDone: boolean;
  owesReport: boolean;
  nudged: boolean;
  activeAt: number;
  runAccount: string;
  signalAt: number | null;
  limit: { resetsAt: number | null } | null;
  retrying: boolean;
  agents: number;
  pending: Map<string, (d: { behavior: 'allow'; always: boolean } | null) => void>;
  tools: Map<string, unknown>;
  items: Map<string, ChatItem>;
  lastMessage: string;
  outage: unknown;
}
interface Inner {
  sessions: Map<string, Fake>;
  createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  onEvent(s: Fake, q: unknown, ev: unknown): void;
  consume(s: Fake, q: unknown, isMissing: () => boolean, adapter: unknown): Promise<void>;
  askPermission(s: Fake, req: unknown, inbox: unknown): Promise<unknown>;
  pushUser(s: Fake, prompt: unknown): void;
  deliver(s: Fake, prompt: { text: string }): void;
  notifyMaster(shown: string, note: string, about?: Fake): void;
  closeIdle(): void;
}

const pending = () => new Promise<never>(() => undefined);
const fakeProcess = (events?: AsyncGenerator<unknown>) => ({ events, close: () => undefined, interrupt: async () => undefined, context: pending, totals: pending, rateLimits: pending });

async function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-pulse-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const m = new SessionManager({
    cfg,
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: { today: () => 0 } as unknown as CostLog,
    capabilities: async () => '',
  });
  const inner = m as unknown as Inner;
  await inner.createRole({ name: 'securite', description: 'security', folders: [work] }, new AbortController().signal);
  const role = cfg.team.find((r) => r.name === 'securite') as TeamRole;
  const s = inner.sessions.get(role.id) as Fake;
  const q = fakeProcess();
  Object.assign(s, { sessionId: 'conv', started: true, status: 'idle', owesReport: false, query: q, inbox: new Inbox() });
  const feed = (...evs: unknown[]) => evs.forEach((ev) => inner.onEvent(s, q, ev));
  const frame = (msg: unknown) => feed(...translate(msg as SDKMessage));
  const view = () => m.snapshot().sessions.find((x) => x.id === s.id) as SessionView;
  return { inner, s, q, cfg, feed, frame, view, done: () => (m.killAll(), dropFolder(dir)) };
}

const toolUse = (id: string, name = 'Agent') => ({ type: 'assistant', id: `reply-${id}`, blocks: [{ type: 'tool_use', id, name, input: {} }], error: '', contextTokens: 0 });
const started = { type: 'stream', textStart: false, delta: '' };
const turnEnd = { type: 'turn', subtype: 'success', isError: false, result: 'done', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } };
const refused = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_900_000_000, rateLimitType: 'five_hour' } };
const heartbeat = { type: 'tool_progress', heartbeat: true, tool_use_id: 't1', tool_name: 'Agent', parent_tool_use_id: null, elapsed_time_seconds: 30 };

test('a subagent stopped by a limit stays shown as stopped: only a frame of its own says it went on', async () => {
  const { s, feed, frame, done } = await hub();
  try {
    feed(started, toolUse('t1'));
    frame(refused);
    assert.ok(s.limit && s.retrying);
    frame(heartbeat);
    frame({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });
    frame({ type: 'system', subtype: 'task_updated', task_id: 'x', patch: { status: 'running' } });
    frame({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 9, estimated_tokens_delta: 9 });
    frame({ type: 'user', parent_tool_use_id: 't1', message: { content: [] } });
    frame({ type: 'assistant', parent_tool_use_id: 't1', error: 'rate_limit', message: { content: [] } });
    assert.ok(s.limit, 'nothing here is an answer of the model');
    assert.ok(s.retrying);
    frame({ type: 'stream_event', parent_tool_use_id: 't1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } } });
    assert.equal(s.limit, null);
    assert.equal(s.retrying, false);
  } finally {
    await done();
  }
});

test('a background subagent going on ends its own limit too', async () => {
  const { s, feed, frame, done } = await hub();
  try {
    feed(started, { type: 'agentTask', id: 'bg', state: 'start' });
    frame(refused);
    assert.ok(s.limit);
    frame({ type: 'assistant', parent_tool_use_id: 'x', uuid: 'u', message: { content: [] } });
    assert.equal(s.limit, null);
  } finally {
    await done();
  }
});

test('a process that was replaced asks nothing of the session', async () => {
  const { inner, s, done } = await hub();
  try {
    Object.assign(s, { status: 'exited', query: null, inbox: null });
    const answer = await inner.askPermission(s, { tool: 'Bash', input: {}, reason: '', canAlways: false, signal: new AbortController().signal }, new Inbox());
    assert.equal((answer as { behavior: string }).behavior, 'deny');
    assert.equal(s.status, 'exited');
    assert.equal(s.pending.size, 0);
  } finally {
    await done();
  }
});

test('a replaced process leaves no ghost: what it still says is dropped', async () => {
  const { inner, s, q, done } = await hub();
  try {
    const old = fakeProcess(
      (async function* () {
        yield toolUse('ghost', 'Bash');
        yield { type: 'limit', signal: { kind: 'rate', resetsAt: null, source: 'test' } };
        yield started;
      })(),
    );
    assert.notEqual(s.query, old);
    await inner.consume(s, old, () => false, {});
    assert.equal(s.tools.size, 0);
    assert.equal(s.limit, null);
    assert.equal(s.status, 'idle');
    assert.equal(s.query, q, 'the session runs on');
  } finally {
    await done();
  }
});

test('a stopped session is not brought back to busy by what its process still says', async () => {
  const { inner, s, done } = await hub();
  try {
    const old = fakeProcess(
      (async function* () {
        yield started;
      })(),
    );
    Object.assign(s, { status: 'exited', query: null, inbox: null });
    await inner.consume(s, old, () => false, {});
    assert.equal(s.status, 'exited');
  } finally {
    await done();
  }
});

test('a turn the process starts by itself opens on a signal, not on a silence', async () => {
  const { s, feed, view, done } = await hub();
  try {
    // The adapter stamps the frame as it reads it; the manager gets it a moment later.
    s.signalAt = Date.now() - 3;
    feed(started);
    const state = pulseState(view(), Date.now() + 2000);
    assert.equal(state?.silent, false);
  } finally {
    await done();
  }
});

test('a prompt the process has not answered is a silence, not a signal', async () => {
  const { inner, s, view, done } = await hub();
  try {
    inner.pushUser(s, { text: 'hello', images: [], from: 'user' });
    assert.equal(s.status, 'busy');
    const state = pulseState(view(), Date.now() + 2000);
    assert.equal(state?.silent, true);
  } finally {
    await done();
  }
});

test('hidden thinking counts for the turn only when nothing else can be thinking', async () => {
  const { feed, frame, view, done } = await hub();
  const thinking = { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 100, estimated_tokens_delta: 100 };
  try {
    feed(started);
    frame(thinking);
    assert.equal(view().pulse.tokens, 100);
    feed({ type: 'agentTask', id: 'bg', state: 'start' });
    frame(thinking);
    assert.equal(view().pulse.tokens, 100, 'a background subagent thinks on its own account');
    feed({ type: 'agentTask', id: 'bg', state: 'done' }, toolUse('t1'));
    frame(thinking);
    assert.equal(view().pulse.tokens, 100, 'as does the subagent of a tool');
  } finally {
    await done();
  }
});

test('what the stream gives of the reply itself counts, even with a first tool of that reply running', async () => {
  const { feed, frame, view, done } = await hub();
  try {
    feed(started, toolUse('t1', 'Read'));
    frame({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'x'.repeat(400) } } });
    assert.equal(view().pulse.tokens, 100);
  } finally {
    await done();
  }
});

test('a session on an account whose model may think in silence is not called stuck', async () => {
  const { s, cfg, feed, view, done } = await hub();
  try {
    feed(started);
    assert.equal(pulseState(view(), Date.now() + 200_000)?.tone, 'stuck');
    cfg.accounts.push({ id: 'a-codex001', kind: 'codex', name: 'ChatGPT', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: false });
    s.runAccount = 'a-codex001';
    assert.equal(pulseState(view(), Date.now() + 200_000)?.tone, 'slow');
  } finally {
    await done();
  }
});

async function approvalAfterTurn(t: TestContext, setup: (s: Fake) => void, check: (s: Fake) => void) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { inner, s, feed, done } = await hub();
  try {
    setup(s);
    feed(started);
    void inner.askPermission(s, { tool: 'Bash', input: { command: 'ls' }, reason: '', canAlways: false, signal: new AbortController().signal }, s.inbox);
    assert.equal(s.status, 'attention');
    feed(turnEnd);
    assert.equal(s.status, 'attention', 'a background subagent still waits for its approval');
    t.mock.timers.tick(6_000);
    for (const finish of s.pending.values()) finish({ behavior: 'allow', always: false });
    assert.equal(s.status, 'idle');
    t.mock.timers.tick(6_000);
    t.mock.timers.tick(6_000);
    check(s);
  } finally {
    await done();
    t.mock.timers.reset();
  }
}

test('a session held open by an approval after its turn goes on to close once it is answered', async (t) => {
  await approvalAfterTurn(
    t,
    (s) => (s.closeWhenDone = true),
    (s) => assert.equal(s.query, null, 'closed'),
  );
});

test('a worker held by an approval after its turn is still asked for its report', async (t) => {
  await approvalAfterTurn(
    t,
    (s) => (s.owesReport = true),
    (s) => assert.equal(s.nudged, true, 'chased'),
  );
});

test('a worker whose background tasks held its report back is asked for it when they end', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { s, feed, done } = await hub();
  try {
    s.owesReport = true;
    feed(started, { type: 'background', tasks: ['a long build'] }, turnEnd);
    t.mock.timers.tick(6_000);
    assert.equal(s.owesReport, true, 'it still works');
    feed({ type: 'background', tasks: [] });
    t.mock.timers.tick(6_000);
    t.mock.timers.tick(6_000);
    assert.equal(s.nudged, true);
  } finally {
    await done();
    t.mock.timers.reset();
  }
});

/** A worker that owes its report, with what the hub then sends: reminders to it, alerts to the master. */
async function silentWorker(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const h = await hub();
  const reminders: string[] = [];
  const alerts: string[] = [];
  h.inner.deliver = (to, prompt) => void (to === h.s && reminders.push(prompt.text));
  h.inner.notifyMaster = (shown) => void alerts.push(shown);
  h.s.owesReport = true;
  const quiet = () => (t.mock.timers.tick(6_000), t.mock.timers.tick(6_000));
  return { ...h, reminders, alerts, quiet, done: () => (t.mock.timers.reset(), h.done()) };
}

test('a silent worker is reminded of its report once; the master only hears of a second silence', async (t) => {
  const { s, feed, reminders, alerts, quiet, done } = await silentWorker(t);
  try {
    feed(started, turnEnd);
    quiet();
    assert.equal(reminders.length, 1);
    assert.match(reminders[0], /message_master/);
    assert.deepEqual(alerts, [], 'the master is not told yet');
    assert.equal(s.owesReport, true, 'the report is still owed');
    // The reminder's own turn ends without a report either.
    feed(started, turnEnd);
    quiet();
    assert.equal(reminders.length, 1, 'one reminder per turn asked, never a loop');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /without writing to you/);
    assert.equal(s.owesReport, false);
    feed(started, turnEnd);
    quiet();
    assert.deepEqual([reminders.length, alerts.length], [1, 1], 'nothing more until the master writes again');
  } finally {
    await done();
  }
});

test('a worker that reports after the reminder raises no alert', async (t) => {
  const { s, feed, reminders, alerts, quiet, done } = await silentWorker(t);
  try {
    feed(started, turnEnd);
    quiet();
    assert.equal(reminders.length, 1);
    feed(started, { type: 'assistant', id: 'r', blocks: [{ type: 'tool_use', id: 'm', name: 'SendMessage', input: { to: 'hub-master' } }], error: '', contextTokens: 0 }, turnEnd);
    quiet();
    assert.equal(s.owesReport, false);
    assert.deepEqual(alerts, []);
  } finally {
    await done();
  }
});

test('a worker whose turn ended on an error is not reminded: the master hears of it as before', async (t) => {
  const { s, feed, reminders, alerts, quiet, done } = await silentWorker(t);
  try {
    feed(started, { ...turnEnd, subtype: 'error_during_execution', isError: true, result: '' });
    quiet();
    assert.deepEqual(reminders, []);
    assert.equal(alerts.length, 1);
    assert.equal(s.owesReport, false);
  } finally {
    await done();
  }
});

test('a turn Codex refused is told as cut, with the reason, never as done with the answer of the turn before', async (t) => {
  const { inner, s, feed, reminders, quiet, done } = await silentWorker(t);
  try {
    const told: { shown: string; note: string }[] = [];
    inner.notifyMaster = (shown: string, note: string) => void told.push({ shown, note });
    s.lastMessage = 'All delivered, 46 tests pass.';
    // What the app-server sent on 22 December: the error, then the end of the turn.
    const codex = new CodexStream(() => 'gpt-6.3-astra');
    const refusal = { message: 'This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.', codexErrorInfo: 'cyberPolicy' };
    feed(started, ...codex.handle('error', { error: refusal, willRetry: false, turnId: 't1' }), ...codex.handle('turn/completed', { turn: { id: 't1', status: 'failed', error: refusal } }));
    const notice = [...s.items.values()].find((i) => i.kind === 'notice' && i.tone === 'error');
    assert.match(notice?.kind === 'notice' ? notice.text : '', /safety filter refused/);
    assert.match(notice?.kind === 'notice' ? (notice.detail ?? '') : '', /flagged for possible cybersecurity risk/);
    assert.equal(s.outage, null, 'the same request would be refused again: never sent back by itself');
    quiet();
    assert.deepEqual(reminders, []);
    assert.equal(told.length, 1);
    assert.match(told[0].shown, /stopped on an error: .*safety filter refused/);
    assert.match(told[0].note, /flagged for possible cybersecurity risk/);
    assert.doesNotMatch(told[0].note, /46 tests pass/);
  } finally {
    await done();
  }
});

test('an idle post sleeps after the time of the settings, or after its own', async () => {
  const { inner, s, q, cfg, done } = await hub();
  try {
    const idle = (min: number) => Object.assign(s, { query: q, inbox: new Inbox(), status: 'idle', activeAt: Date.now() - min * 60_000 });
    idle(4);
    inner.closeIdle();
    assert.equal(s.query, q, 'under the 5 minutes it always had');
    idle(6);
    inner.closeIdle();
    assert.equal(s.query, null, 'asleep');
    cfg.lifecycle.sleepMin = 30;
    idle(6);
    inner.closeIdle();
    assert.equal(s.query, q, 'the setting moved it to 30 minutes');
    (cfg.team[0] as TeamRole).sleepMin = 2;
    idle(3);
    inner.closeIdle();
    assert.equal(s.query, null, 'its own 2 minutes win over the setting');
  } finally {
    await done();
  }
});
