import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

// A master and five workers whose provider stops answering, minute by minute: nothing is lost, one session at a time
// tries, each conversation tells it in one line, and the user's message is the first one answered.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const MIN = 60_000;
/** How long the program retries by itself before it ends a turn on the provider's error. */
const RETRIES_MS = 5.5 * MIN;
const never = () => new Promise<never>(() => undefined);
const real = setImmediate;
const flush = async (n = 2) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => real(r)); };

interface World { limit?: { kind: 'quota' | 'rate'; resetsAt: number | null }; down: boolean; code: string; text: string; turns: { name: string; from: number; ok: boolean; prompts: string[] }[] }

function hub(t: TestContext, code: string, text: string) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const dir = mkdtempSync(join(tmpdir(), 'outage-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const options = { cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, turn: () => undefined, mission: () => undefined } as unknown as CostLog,
    capabilities: async () => '', network: { interfaces: () => ({}), online: () => true } };
  const world: World = { down: false, code, text, turns: [] };
  const managers: Internal[] = [];
  const open = (): Internal => {
    const m: Internal = new SessionManager(options);
    m.launch = async (s: Internal, _resume: boolean, first?: Internal) => {
      agent(m, s, world);
      if (first) m.pushUser(s, m.withNote(s, first));
    };
    managers.push(m);
    return m;
  };
  t.after(() => {
    for (const m of managers) m.killAll();
    t.mock.timers.reset();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const pass = async (min: number) => { for (let i = 0; i < min * 12; i++) { t.mock.timers.tick(5000); await flush(); } };
  return { work, world, open, pass };
}

/** A stand-in program: takes its messages, retries on its own, then ends the turn on an answer or on the error. */
function agent(m: Internal, s: Internal, world: World): void {
  let closed = false;
  const q = { close: () => void (closed = true), interrupt: async () => undefined, context: never, totals: never, rateLimits: never };
  Object.assign(s, { started: true, status: 'idle', query: q, inbox: m.deliveryInbox(s), launchedAt: Date.now() });
  const box: string[] = [];
  let busy = false;
  let n = 0;
  const run = () => {
    if (busy || closed || box.length === 0) return;
    busy = true;
    const prompts = box.splice(0);
    const from = Date.now();
    m.onEvent(s, q, { type: 'promptTaken', text: prompts.join('\n') });
    setTimeout(() => {
      if (closed) return;
      busy = false;
      const ok = !world.down;
      if (!ok && world.limit) m.onEvent(s, q, { type: 'limit', signal: world.limit });
      const [text, error] = ok ? ['done', ''] : [world.text, world.code];
      world.turns.push({ name: s.name, from, ok, prompts });
      m.onEvent(s, q, { type: 'assistant', id: `f${n++}`, blocks: [{ type: 'text', text }], error, contextTokens: 0 });
      if (ok && s.role === 'worker' && s.owesReport) m.messageMaster(s, `report of ${s.name}`);
      m.onEvent(s, q, { type: 'turn', subtype: 'success', isError: !ok, result: text, queued: box.length, contextWindows: {}, usage: { cost: 0, models: {} } });
      run();
    }, world.down && !world.limit ? RETRIES_MS : 20_000);
  };
  void (async () => { for await (const v of s.inbox) { box.push(String(v.content)); run(); } })();
}

const items = (s: Internal, kind: string): string[] => [...s.items.values()].filter((i: Internal) => i.kind === kind).map((i: Internal) => String(i.text));

function team(m: Internal, work: string, known?: Internal) {
  const master = known ?? m.create('master', 'master', 'hub-master', '', work, '', null);
  const workers = [1, 2, 3, 4, 5].map((i) => m.create(`w${i}`, 'worker', `hub-w${i}`, 'M', work, '', null));
  return { master, workers };
}

for (const [label, down, code, text] of [
  ['5 minutes, overloaded', 5, 'overloaded', 'API Error: 529 Overloaded'],
  ['4 hours, overloaded', 240, 'overloaded', 'API Error: 529 Overloaded'],
  ['4 hours, no connection', 240, 'server_error', 'API Error: Connection error.'],
] as const) test(`an outage of ${label}: everyone finishes, soon after it ends`, async (t) => {
  const { work, world, open, pass } = hub(t, code, text);
  const m = open();
  const { master, workers } = team(m, work);
  for (const s of [master, ...workers]) agent(m, s, world);
  world.down = true;
  for (const s of workers) { s.owesReport = true; m.deliver(s, { text: `MISSION ${s.name}`, images: [], from: 'hub-master' }); }
  m.send('master', 'FIRST_QUESTION');
  await pass(down > 60 ? 200 : 2);
  m.send('master', 'URGENT_QUESTION');
  await pass(down - (down > 60 ? 200 : 2));
  const failed = world.turns.filter((x) => !x.ok);
  world.down = false;
  const back = Date.now();
  await pass(30);
  for (const s of [master, ...workers]) {
    const answer = world.turns.find((x) => x.name === s.name && x.ok);
    assert.ok(answer, `${s.name} answered`);
    assert.ok(answer.from - back < 13 * MIN, `${s.name} within ${Math.round((answer.from - back) / MIN)} min`);
    assert.equal(s.outage, null);
    assert.ok(items(s, 'notice').length <= 2, items(s, 'notice').join(' | '));
    assert.equal(items(s, 'peer').filter((x) => /Take up exactly/.test(x)).length, 0, 'the hub\'s own words stay out of the conversation');
  }
  assert.deepEqual(items(master, 'peer').filter((x) => /^report/.test(x)).sort(), workers.map((s) => `report of ${s.name}`), 'each report arrives, once');
  assert.ok(items(master, 'peer').every((x) => !/no longer resumes|stopped on an error/.test(x)), items(master, 'peer').join(' | '));
  // One session tries at a time: about a turn every ten minutes, where six sessions made one each.
  if (down > 60) assert.ok(failed.length <= 6 + 2 + down / 8, `${failed.length} failed turns`);
});

test('the user\'s message goes first, at once; what the workers sent meanwhile follows it', async (t) => {
  const { work, world, open, pass } = hub(t, 'overloaded', 'API Error: 529 Overloaded');
  const m = open();
  const { master, workers } = team(m, work);
  for (const s of [master, ...workers]) agent(m, s, world);
  world.down = true;
  m.send('master', 'FIRST_QUESTION');
  await pass(6);
  assert.ok(master.outage);
  m.messageMaster(workers[0], 'REPORT_1');
  m.messageMaster(workers[1], 'REPORT_2');
  await pass(0.1);
  assert.equal(world.turns.length, 1, 'kept: a report starts no turn that fails');
  m.send('master', 'URGENT_QUESTION');
  assert.equal(master.outage, null);
  await pass(0.5);
  world.down = false;
  await pass(20);
  const said = world.turns.filter((x) => x.name === 'hub-master').flatMap((x) => x.prompts).join('\n');
  assert.ok(said.indexOf('URGENT_QUESTION') > 0);
  assert.ok(said.indexOf('URGENT_QUESTION') < said.indexOf('REPORT_1'));
  assert.ok(said.indexOf('REPORT_1') < said.indexOf('REPORT_2'));
});

test('the app restarted in the middle of an outage: every turn, kept message and report comes through', async (t) => {
  const { work, world, open, pass } = hub(t, 'overloaded', 'API Error: 529 Overloaded');
  const first = open();
  const { master, workers } = team(first, work);
  for (const s of [master, ...workers]) agent(first, s, world);
  world.down = true;
  for (const s of workers) { s.owesReport = true; first.deliver(s, { text: `MISSION ${s.name}`, images: [], from: 'hub-master' }); }
  first.send('master', 'FIRST_QUESTION');
  await pass(60);
  first.messageMaster(workers[0], 'KEPT_REPORT');
  first.killAll();
  const m = open();
  m.startMaster();
  await pass(30);
  world.down = false;
  await pass(30);
  for (const name of ['hub-master', ...workers.map((s) => s.name)]) assert.ok(world.turns.some((x) => x.name === name && x.ok), `${name} answered`);
  const said = world.turns.filter((x) => x.name === 'hub-master' && x.ok).flatMap((x) => x.prompts).join('\n');
  const all = world.turns.filter((x) => x.name === 'hub-master').flatMap((x) => x.prompts).join('\n');
  assert.match(all, /KEPT_REPORT/);
  assert.match(all, /your reply was cut before its end/);
  for (const s of workers) assert.match(said, new RegExp(`report of ${s.name}`));
});

const LIMIT = ['rate_limit', "You've hit your limit"] as const;

for (const restarted of [false, true]) test(`a quota used up for 3 hours${restarted ? ', the app restarted meanwhile' : ''}: everyone goes on once it opens, one a minute`, async (t) => {
  const { work, world, open, pass } = hub(t, ...LIMIT);
  let m = open();
  m.startMaster();
  const master = m.sessions.get('master');
  const { workers } = team(m, work, master);
  for (const s of workers) agent(m, s, world);
  const opens = Date.now() + 180 * MIN;
  Object.assign(world, { down: true, limit: { kind: 'quota', resetsAt: opens / 1000 } });
  for (const s of workers) { s.owesReport = true; m.deliver(s, { text: `MISSION ${s.name}`, images: [], from: 'hub-master' }); }
  m.send('master', 'QUESTION');
  await pass(2);
  assert.deepEqual(items(workers[0], 'notice').length, 1, 'one line says it');
  assert.match(items(workers[0], 'notice')[0], /goes on by itself at \d\d:\d\d/);
  assert.equal(m.waitOf(workers[0]).at, opens);
  const before = world.turns.length;
  await pass(60);
  assert.equal(workers[0].query, null, 'put to sleep, its program is no use meanwhile');
  assert.equal(world.turns.length, before, 'nobody tries, nor writes a note, while the quota is used up');
  assert.ok(m.waitOf(workers[0]), 'asleep, it still says what it waits for');
  if (restarted) {
    m.killAll();
    await pass(1);
    m = open();
    m.startMaster();
    await pass(2);
    assert.match(items(m.sessions.get('master'), 'peer').join('\n'), /w1 — usage limit reached, goes on by itself at/);
  }
  await pass((opens - Date.now()) / MIN);
  Object.assign(world, { down: false, limit: undefined });
  await pass(15);
  const good = world.turns.filter((x) => x.ok);
  for (const name of ['hub-master', ...workers.map((s: Internal) => s.name)]) assert.ok(good.some((x) => x.name === name), `${name} went on`);
  const starts = workers.map((s: Internal) => good.find((x) => x.name === s.name)!.from).sort((a: number, b: number) => a - b);
  assert.ok(starts.every((at: number, i: number) => i === 0 || at - starts[i - 1] >= 0.9 * MIN), 'one a minute');
  const s = m.sessions.get('w1');
  assert.equal(s.quota, null);
  assert.match(items(s, 'notice').join('\n'), /The limit is lifted/);
  assert.deepEqual(items(m.sessions.get('master'), 'peer').filter((x) => /^report/.test(x)).sort(), workers.map((x: Internal) => `report of ${x.name}`));
});

test('a limit without a time is tried again, by one session at a time and in one line', async (t) => {
  const { work, world, open, pass } = hub(t, ...LIMIT);
  const m = open();
  m.opts.cfg.lifecycle.closeMin = 600;
  const { master, workers } = team(m, work);
  for (const s of [master, ...workers]) agent(m, s, world);
  Object.assign(world, { down: true, limit: { kind: 'quota', resetsAt: null } });
  for (const s of workers) m.deliver(s, { text: `MISSION ${s.name}`, images: [], from: 'hub-master' });
  const sweep = setInterval(() => m.resumeQuotas(), MIN);
  await pass(120);
  assert.ok(world.turns.length <= 5 + 4, `${world.turns.length} turns`);
  for (const s of workers) assert.equal(items(s, 'notice').length, 1, items(s, 'notice').join(' | '));
  Object.assign(world, { down: false, limit: undefined });
  await pass(40);
  for (const s of workers) assert.ok(world.turns.some((x) => x.name === s.name && x.ok));
  clearInterval(sweep);
});

test('a session stopped, or moved to another account, while its quota is used up is left alone', async (t) => {
  const { work, world, open, pass } = hub(t, ...LIMIT);
  const m = open();
  const { workers: [a, b] } = team(m, work);
  for (const s of [a, b]) agent(m, s, world);
  Object.assign(world, { down: true, limit: { kind: 'rate', resetsAt: null } });
  for (const s of [a, b]) m.deliver(s, { text: 'MISSION', images: [], from: 'hub-master' });
  await pass(1);
  assert.equal(m.waitOf(a).why, 'provider', 'too many requests is no quota used up');
  m.stop('w1');
  assert.match(items(a, 'notice').join('\n'), /was stopped/);
  b.quota.account = 'other'; // The one it was on when it was cut.
  Object.assign(world, { down: false, limit: undefined });
  await pass(10);
  m.resumeQuotas();
  await pass(2);
  assert.equal(world.turns.filter((x) => x.ok).length, 0);
  assert.deepEqual([a.quota, b.quota], [null, null]);
});

/** The answer of a command the program runs alone, like /context: no model is asked. */
function command(m: Internal, s: Internal): void {
  m.pushUser(s, { text: '/context', images: [], command: true });
  const [e] = s.deliveries.splice(s.deliveries.findIndex((x: Internal) => x.value.content === '/context'), 1);
  e.state = 'acknowledged';
  s.queued = 0;
  m.onEvent(s, s.query, { type: 'assistant', id: 'local', blocks: [{ type: 'text', text: '40% used' }], error: '', contextTokens: 0, local: true });
  m.onEvent(s, s.query, { type: 'turn', subtype: 'success', isError: false, result: '', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
}

test('a command that asks no model, meanwhile, leaves the cut turn waiting: outage or quota', async (t) => {
  const { work, world, open, pass } = hub(t, 'overloaded', 'API Error: 529 Overloaded');
  const m = open();
  const { workers: [a, b] } = team(m, work);
  for (const s of [a, b]) agent(m, s, world);
  world.down = true;
  m.deliver(a, { text: 'MISSION A', images: [], from: 'hub-master' });
  await pass(6);
  assert.ok(a.outage);
  command(m, a);
  assert.ok(a.outage, 'it still waits for its provider');
  Object.assign(world, { code: LIMIT[0], text: LIMIT[1], limit: { kind: 'quota', resetsAt: Date.now() / 1000 + 3600 } });
  m.deliver(b, { text: 'MISSION B', images: [], from: 'hub-master' });
  await pass(1);
  assert.ok(b.quota);
  command(m, b);
  assert.ok(b.quota, 'it still waits for its quota');
  assert.ok(b.quota.line);
});

test('moved to another account during an outage: its cut turn goes on there at once', async (t) => {
  const { work, world, open, pass } = hub(t, 'overloaded', 'API Error: 529 Overloaded');
  const m = open();
  const { workers: [a] } = team(m, work);
  agent(m, a, world);
  a.runAccount = m.accountOf(a);
  world.down = true;
  m.deliver(a, { text: 'MISSION A', images: [], from: 'hub-master' });
  await pass(6);
  assert.ok(a.outage);
  m.deliver(a, { text: 'KEPT', images: [], from: 'hub-master' });
  world.down = false;
  const before = a.query;
  a.runAccount = 'another'; // As if its account had just been changed.
  m.applyAccount(a);
  assert.notEqual(a.query, before);
  await pass(0.5);
  const said = world.turns.filter((x) => x.ok).flatMap((x) => x.prompts).join('\n');
  assert.match(said, /Take up exactly/);
  assert.match(said, /KEPT/);
  assert.match(items(a, 'notice').join('\n'), /goes on on another account/);
});

test('no money left on the account is not waited out; a limit without a time is, for a day', async (t) => {
  const { work, world, open, pass } = hub(t, 'billing_error', 'Credit balance is too low');
  const m = open();
  const { workers: [a, b] } = team(m, work);
  for (const s of [a, b]) agent(m, s, world);
  Object.assign(world, { down: true, limit: { kind: 'quota', resetsAt: null } });
  m.deliver(a, { text: 'MISSION A', images: [], from: 'hub-master' });
  await pass(1);
  assert.equal(a.quota, null);
  assert.equal(a.turnError.code, 'billing_error');
  Object.assign(world, { code: LIMIT[0], text: LIMIT[1] });
  m.deliver(b, { text: 'MISSION B', images: [], from: 'hub-master' });
  await pass(1);
  assert.ok(b.quota);
  const { cuts } = b.quota;
  Object.assign(b.quota, { since: Date.now() - 25 * 60 * MIN, at: 0 });
  m.cooldowns.clear(b.quota.account);
  const again = async () => { m.cooldowns.clear(b.quota.account); b.quota.at = 0; m.resumeQuotas(); await pass(1); };
  await again();
  assert.equal(b.quota?.cuts, cuts + 1, 'long, but hardly tried: the computer may have been off');
  b.quota.cuts = 10;
  await again();
  assert.equal(b.quota, null);
  assert.equal(items(b, 'notice').length, 1);
  assert.match(items(b, 'notice')[0], /refused this work for over a day/);
});

test('an outage told by a turn that another message follows has a true start', async (t) => {
  const { work, world, open } = hub(t, 'overloaded', 'API Error: 529 Overloaded');
  const m = open();
  const { workers: [a] } = team(m, work);
  agent(m, a, world);
  m.onEvent(a, a.query, { type: 'assistant', id: 'x', blocks: [{ type: 'text', text: world.text }], error: world.code, contextTokens: 0 });
  a.queued = 1;
  m.onEvent(a, a.query, { type: 'turn', subtype: 'success', isError: true, result: world.text, queued: null, contextWindows: {}, usage: { cost: 0, models: {} } });
  assert.equal(a.cutSince, Date.now());
  assert.equal(a.outage, null);
});
