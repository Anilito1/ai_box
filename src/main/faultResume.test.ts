import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FAULT_WAITS_MS, NETWORK_WAITS_MS } from '../shared/providerFault';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// A turn the provider cut is taken up again by the hub, a few times, without the worker passing for idle meanwhile.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const LONGEST = FAULT_WAITS_MS[FAULT_WAITS_MS.length - 1] * 1.25 + 1000;

/** `net`: the network as the manager sees it (online, its interfaces), with the clock mocked too. */
function fixture(t: TestContext, net?: { online: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'fault-resume-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const network = net && { interfaces: () => ({}), online: () => net.online };
  const options = { cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '', ...(network ? { network } : {}) };
  const manager = new SessionManager(options);
  const inner: Internal = manager;
  const s = inner.create('w-fault', 'worker', 'hub-fault', 'TASK_001', work, '', null);
  const q = { closed: 0, close() { this.closed++; }, interrupt: async () => undefined, context: never, totals: never, rateLimits: never };
  Object.assign(s, { started: true, status: 'idle', query: q, inbox: inner.deliveryInbox(s) });
  t.mock.timers.enable(net ? { apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 } : { apis: ['setTimeout', 'Date'], now: Date.now() });
  let again: Internal = null;
  t.after(() => {
    t.mock.timers.reset();
    manager.killAll();
    again?.killAll();
    return dropFolder(dir);
  });
  const cut = (error = 'overloaded', result = 'API Error: 529 Overloaded') => {
    inner.onEvent(s, q, { type: 'assistant', id: `err-${Math.random()}`, blocks: [{ type: 'text', text: result }], error, contextTokens: 0 });
    inner.onEvent(s, q, { type: 'turn', subtype: 'success', isError: true, result, queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  };
  const answers = () => {
    t.mock.timers.tick(1);
    inner.onEvent(s, q, { type: 'promptTaken', text: 'x' });
    inner.onEvent(s, q, { type: 'assistant', id: `ok-${Math.random()}`, blocks: [{ type: 'text', text: 'on it' }], error: '', contextTokens: 0 });
  };
  const take = async () => inner.onEvent(s, q, { type: 'promptTaken', text: (await s.inbox[Symbol.asyncIterator]().next()).value.content });
  const queued = () => s.deliveries.filter((e: Internal) => e.state === 'queued').map((e: Internal) => String(e.value.content));
  const notices = () => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => String(i.text));
  const reopen = () => {
    manager.killAll();
    const next: Internal = new SessionManager(options);
    const prompts: Record<string, string> = {};
    next.launch = async (x: Internal, _resume: boolean, first?: { text: string }) => {
      if (first) prompts[x.name] = first.text;
      Object.assign(x, { inbox: next.deliveryInbox(x), status: 'idle' });
    };
    next.startMaster();
    again = next;
    return { next, prompts };
  };
  return { manager, inner, s, q, cut, answers, take, queued, notices, reopen };
}

test('a turn cut by an overload is taken up again by the hub, and the worker counts as working until then', (t) => {
  const { manager, inner, s, cut, queued, notices } = fixture(t);
  cut();
  assert.equal(s.status, 'idle');
  assert.equal(inner.settled(s), false, 'neither put to sleep nor reported silent while it waits');
  assert.equal(manager.snapshot().sessions.find((x) => x.id === s.id)?.retrying, true);
  assert.ok(notices().some((n: string) => /taken up again automatically/.test(n)));
  assert.deepEqual(queued(), []);
  t.mock.timers.tick(FAULT_WAITS_MS[0] * 1.25 + 1000);
  assert.equal(queued().length, 1);
  assert.match(queued()[0], /temporary error/);
  assert.equal(s.outage, null);
});

test('a limit, a refused request or an interrupted turn is never taken up again', (t) => {
  const { inner, s, q, cut, queued } = fixture(t);
  cut('rate_limit', 'API Error: 429 rate limited');
  cut('invalid_request', 'API Error: 400 prompt is too long');
  inner.onEvent(s, q, { type: 'assistant', id: 'err', blocks: [], error: 'overloaded', contextTokens: 0 });
  inner.onEvent(s, q, { type: 'turn', subtype: 'error_during_execution', isError: true, result: '', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  assert.equal(s.outage, null);
  t.mock.timers.tick(LONGEST);
  assert.deepEqual(queued(), []);
});

test('a message that comes in during the wait takes the turn up: the hub adds nothing', (t) => {
  const { inner, s, cut, queued } = fixture(t);
  cut();
  inner.pushUser(s, { text: 'NEW_ORDER_001', images: [] });
  assert.equal(s.outage, null);
  t.mock.timers.tick(LONGEST);
  assert.deepEqual(queued(), ['NEW_ORDER_001']);
});

test('the user stopping the session ends the wait', (t) => {
  const { manager, s, cut, queued } = fixture(t);
  cut();
  manager.interrupt(s.id);
  assert.equal(s.outage, null);
  t.mock.timers.tick(LONGEST);
  assert.deepEqual(queued(), []);
});

test('cut again and again while its provider answers: after as many turns as there are waits, the hub gives up and says so once', async (t) => {
  const { inner, s, q, cut, answers, queued, notices } = fixture(t);
  for (let i = 0; i < FAULT_WAITS_MS.length; i++) {
    cut();
    assert.ok(s.outage, `try ${i + 1} is scheduled`);
    t.mock.timers.tick(LONGEST);
    assert.equal(queued().length, 1);
    // The process takes the prompt and starts the turn that will be cut again.
    const taken = (await s.inbox[Symbol.asyncIterator]().next()).value.content;
    inner.onEvent(s, q, { type: 'promptTaken', text: taken });
    answers();
  }
  cut();
  assert.equal(s.outage, null);
  assert.ok(notices().some((n: string) => /no longer taken up automatically/.test(n)));
  assert.equal(inner.settled(s), true, 'it may be put to sleep again');
  t.mock.timers.tick(LONGEST);
  assert.deepEqual(queued(), []);
});

test('a turn that ends well clears the count', (t) => {
  const { inner, s, q, cut } = fixture(t);
  cut();
  assert.equal(s.faults, 1);
  inner.onEvent(s, q, { type: 'assistant', id: 'fine', blocks: [{ type: 'text', text: 'done' }], error: '', contextTokens: 0 });
  inner.onEvent(s, q, { type: 'turn', subtype: 'success', isError: false, result: 'done', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  assert.equal(s.faults, 0);
});

test('a worker the master closed during the wait is not set to work again', (t) => {
  const { s, cut, queued } = fixture(t);
  cut();
  assert.ok(s.outage);
  s.closeWhenDone = true;
  t.mock.timers.tick(LONGEST);
  assert.deepEqual(queued(), []);
});

test('a worker closed before its turn was cut waits for nothing', (t) => {
  const { s, cut } = fixture(t);
  s.closeWhenDone = true;
  cut();
  assert.equal(s.outage, null);
});

// A connection cut (a Wi-Fi that drops, a phone's hotspot, sleep): taken up within seconds, or at once when the
// network changes; never twice, never while offline, within a ceiling; a process that may hold the old network's
// connections is started again on its conversation.
const LOST = 'API Error: Connection lost mid-response. The response above may be incomplete.';
const NET_LONGEST = NETWORK_WAITS_MS[NETWORK_WAITS_MS.length - 1] * 1.25 + 1000;

/** Replaces the launch of a new process: what it was asked. */
function launches(inner: Internal) {
  const calls: { resume: boolean; prompt: string }[] = [];
  inner.launch = async (_s: unknown, resume: boolean, prompt?: { text: string }) => {
    calls.push({ resume, prompt: prompt?.text ?? '' });
  };
  return calls;
}

test('a reply cut by the connection is taken up within seconds, not after the provider waits', (t) => {
  const { s, cut, queued, notices } = fixture(t, { online: true });
  cut('server_error', LOST);
  assert.equal(s.outage?.kind, 'network');
  assert.ok(notices().some((n: string) => /connection dropped/.test(n)));
  t.mock.timers.tick(NETWORK_WAITS_MS[0] * 1.25 + 10);
  assert.equal(queued().length, 1);
  assert.match(queued()[0], /connection to the provider dropped/);
});

test('the network coming back takes the cut turn up at once, and only once', (t) => {
  const { manager, s, cut, queued } = fixture(t, { online: true });
  s.faults = 2; // Its third cut in a row: a minute's wait.
  cut('', 'API Error: Connection error. (ECONNRESET)');
  s.launchedAt = Date.now() + 60 * 60_000; // A process started after the change: no restart.
  manager.networkChanged();
  manager.networkChanged();
  t.mock.timers.tick(5_000);
  assert.equal(queued().length, 1, 'taken up seconds after the change, not after its minute');
  assert.equal(s.outage, null);
  manager.networkChanged();
  t.mock.timers.tick(NET_LONGEST);
  assert.equal(queued().length, 1, 'never a second time');
});

test('offline, a try waits for the network and does not count', (t) => {
  const net = { online: false };
  const { manager, s, cut, queued } = fixture(t, net);
  cut('server_error', LOST);
  t.mock.timers.tick(10 * 60_000);
  assert.deepEqual(queued(), []);
  assert.equal(s.faults, 1);
  assert.ok(s.outage, 'still waiting');
  net.online = true;
  manager.networkChanged();
  t.mock.timers.tick(5_000);
  assert.equal(queued().length, 1);
});

test('connection cuts in a row, the provider answering in between, stop at the ceiling', async (t) => {
  const { inner, s, q, cut, answers, queued, notices } = fixture(t, { online: true });
  launches(inner);
  for (let i = 0; i < NETWORK_WAITS_MS.length; i++) {
    cut('server_error', LOST);
    assert.ok(s.outage, `try ${i + 1} is scheduled`);
    s.launchedAt = Date.now() + 60 * 60_000;
    t.mock.timers.tick(NET_LONGEST);
    assert.equal(queued().length, 1);
    const taken = (await s.inbox[Symbol.asyncIterator]().next()).value.content;
    inner.onEvent(s, q, { type: 'promptTaken', text: taken });
    answers();
  }
  cut('server_error', LOST);
  assert.equal(s.outage, null);
  assert.ok(notices().some((n: string) => /dropped \d+ times in a row/.test(n)));
  t.mock.timers.tick(NET_LONGEST);
  assert.deepEqual(queued(), []);
});

test('cut again by a process older than the network change: a new process takes the turn up on the same conversation', (t) => {
  const { manager, inner, s, q, cut, notices } = fixture(t, { online: true });
  const calls = launches(inner);
  s.faults = 1;
  cut('server_error', LOST);
  manager.networkChanged();
  t.mock.timers.tick(5_000);
  assert.equal(q.closed, 1, 'the old process is closed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resume, true, 'on its conversation');
  assert.match(calls[0].prompt, /connection to the provider dropped/);
  assert.ok(notices().some((n: string) => /started again on the same conversation/.test(n)));
});

test('after a network change, a turn that hears nothing from the model is started again; one that hears it is left alone', (t) => {
  const { manager, inner, s, q } = fixture(t, { online: true });
  const calls = launches(inner);
  inner.onEvent(s, q, { type: 'promptTaken', text: 'x' });
  assert.equal(s.status, 'busy');
  manager.networkChanged();
  // A tool at work: no word from the model is expected meanwhile.
  s.tools.set('tool-1', {});
  t.mock.timers.tick(3 * 60_000);
  assert.equal(calls.length, 0);
  s.tools.clear();
  inner.onEvent(s, q, { type: 'toolResults', blocks: [] });
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 0, 'the model gets its whole delay after the tool');
  t.mock.timers.tick(45_000);
  assert.equal(q.closed, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resume, true);
});

test('a turn the model answers after the network change is not started again', (t) => {
  const { manager, inner, s, q } = fixture(t, { online: true });
  const calls = launches(inner);
  inner.onEvent(s, q, { type: 'promptTaken', text: 'x' });
  manager.networkChanged();
  t.mock.timers.tick(10_000);
  inner.onEvent(s, q, { type: 'stream', textStart: true, delta: '' });
  t.mock.timers.tick(10 * 60_000);
  assert.equal(calls.length, 0);
  assert.equal(q.closed, 0);
  assert.equal(s.stallTimer, null);
});

test('Codex or Gemini: a turn given up on a connection cut or an overload is taken up, one given up on another error is not', (t) => {
  const { inner, s, q } = fixture(t, { online: true });
  const fail = (text: string) => {
    inner.onEvent(s, q, { type: 'assistant', id: `err-${Math.random()}`, blocks: [{ type: 'text', text }], error: 'server_error', contextTokens: 0 });
    inner.onEvent(s, q, { type: 'turn', subtype: 'error_during_execution', isError: true, result: '', failed: true, queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  };
  fail('internalServerError: something broke');
  assert.equal(s.outage, null);
  fail('serverOverloaded: the model is overloaded, try again later');
  assert.equal(s.outage?.kind, 'provider');
  inner.clearFault(s);
  fail('responseStreamDisconnected: stream disconnected before completion');
  assert.ok(s.outage);
  assert.equal(s.outage?.kind, 'network');
});

test('no network watch while no session works', (t) => {
  const { inner, s, q } = fixture(t, { online: true });
  assert.equal(inner.net.watching, false);
  inner.onEvent(s, q, { type: 'promptTaken', text: 'x' });
  assert.equal(inner.net.watching, true);
  inner.onEvent(s, q, { type: 'turn', subtype: 'success', isError: false, result: 'done', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  t.mock.timers.tick(10_000);
  assert.equal(inner.net.watching, false);
});

test('a reply proves its account works; an error frame proves nothing', (t) => {
  const { manager, inner, s, q, cut } = fixture(t);
  const account = inner.accountOf(s);
  cut();
  assert.equal(manager.answeredAt(account), 0);
  inner.onEvent(s, q, { type: 'assistant', id: 'reply', blocks: [{ type: 'text', text: 'OK' }], error: '', contextTokens: 0 });
  assert.ok(Date.now() - manager.answeredAt(account) < 1000);
  manager.killAll();
});

test('the app restarted during the wait: the cut turn is taken up, however long the provider had been down', (t) => {
  const { s, cut, reopen } = fixture(t);
  cut();
  assert.ok(s.outage);
  s.activeAt = Date.now() - 24 * 3_600_000;
  const { prompts } = reopen();
  assert.match(prompts['hub-fault'], /The hub restarted while you were working/);
});

test('the app restarted after a worker the master closed during the wait: it stays closed', (t) => {
  const { s, cut, reopen } = fixture(t);
  cut();
  s.closeWhenDone = true;
  assert.deepEqual(Object.keys(reopen().prompts), []);
});

test('between two tries the window is told what the session waits for, not that it is ready', (t) => {
  const { manager, inner, s, cut } = fixture(t);
  const view = () => manager.snapshot().sessions.find((x) => x.id === s.id)?.wait;
  assert.equal(view(), null);
  cut();
  assert.equal(view()?.why, 'provider');
  assert.ok(Math.abs((view()?.at ?? 0) - Date.now() - FAULT_WAITS_MS[0]) <= FAULT_WAITS_MS[0] / 4 + 1000);
  t.mock.timers.tick(FAULT_WAITS_MS[0] * 1.25 + 1000);
  inner.markBusy(s, true);
  assert.equal(view(), null);
});

test('a turn ended on a quota: the window hears when it opens again, until it is taken up again', (t) => {
  const { manager, inner, s, q, cut } = fixture(t, { online: true });
  const view = () => manager.snapshot().sessions.find((x) => x.id === s.id)?.wait;
  const opens = Date.now() / 1000 + 3600;
  inner.onLimit(s, q, { kind: 'quota', resetsAt: opens });
  cut('rate_limit', 'Limit reached');
  assert.deepEqual(view(), { why: 'quota', at: opens * 1000 });
  t.mock.timers.tick(3_616_000);
  inner.resumeQuotas();
  assert.equal(view(), null, 'at work again');
});

test('a passing limit on the rate of requests, with no time given, is no quota: the provider is waited for', (t) => {
  const { manager, inner, s, q, cut } = fixture(t);
  inner.onLimit(s, q, { kind: 'rate', resetsAt: null });
  cut('rate_limit', 'API Error: 429 rate limited');
  assert.equal(manager.snapshot().sessions.find((x) => x.id === s.id)?.wait?.why, 'provider');
});

test('offline, no time is promised: the session waits for the network', (t) => {
  const net = { online: false };
  const { manager, s, cut } = fixture(t, net);
  cut('unknown', 'Connection lost mid-response');
  assert.deepEqual(manager.snapshot().sessions.find((x) => x.id === s.id)?.wait, { why: 'network', at: null });
});

test('while its provider is down: what the hub sends is kept, the same word once; a mode change lets nothing go', async (t) => {
  const { inner, s, cut, queued } = fixture(t);
  cut();
  for (let i = 0; i < 3; i++) inner.deliver(s, { text: '[Hub] ROUND_001', images: [], from: 'hub' });
  inner.deliver(s, { text: 'REPORT_001', images: [], from: 'hub-other' });
  assert.deepEqual(queued(), ['[Hub] ROUND_001', 'REPORT_001']);
  assert.equal(s.status, 'idle', 'no turn starts');
  let taken: string | null = null;
  void s.inbox[Symbol.asyncIterator]().next().then((r: Internal) => (taken = r.value?.content ?? ''));
  await inner.accountTransition(s, undefined, async () => undefined);
  await Promise.resolve();
  assert.equal(taken, null);
  t.mock.timers.tick(FAULT_WAITS_MS[0] * 1.25 + 1000);
  await Promise.resolve();
  assert.match(String(taken), /temporary error[^]*ROUND_001/, 'both go with the word to take the turn up');
  assert.equal(s.status, 'busy');
});

test('one line tells the outage, up to its end; stopped by the user, it says so and what was kept goes', async (t) => {
  const { manager, inner, s, cut, answers, take, notices, queued } = fixture(t);
  cut();
  t.mock.timers.tick(FAULT_WAITS_MS[0] * 1.25 + 1000);
  await take();
  cut();
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /has not answered since .+ takes this work up as soon as it answers/);
  answers();
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /The work goes on\.$/);
  cut();
  inner.deliver(s, { text: 'KEPT', images: [], from: 'hub' });
  manager.interrupt(s.id);
  assert.equal(notices().length, 2);
  assert.match(notices()[1], /stopped before it did/);
  assert.deepEqual(queued(), ['KEPT']);
  await take();
  assert.equal(s.status, 'busy');
});

test('a long outage is told once to a master that still works, on another account', async (t) => {
  const { inner, s, cut, take } = fixture(t);
  const told: string[] = [];
  inner.notifyMaster = (shown: string) => void told.push(shown);
  inner.create('master', 'master', 'hub-master', '', s.cwd, '', null);
  for (let i = 0; i < 6; i++) {
    cut();
    t.mock.timers.tick(7 * 60_000);
    await take();
  }
  assert.equal(told.length, 1);
  assert.match(told[0], /take their work up by themselves: hub-fault/);
});
