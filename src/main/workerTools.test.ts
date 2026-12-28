import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

// Hub tools as sessions call them, on a hub that launches nothing.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
type Reply = { content: { text: string }[]; isError?: boolean };

function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-worker-tools-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const m: Internal = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  });
  /** A tool of a session, called as its program would. */
  const tool = (s: Internal, name: string) => async (args: unknown) => (await m.hubTools(s).find((x: Internal) => x.name === name).handler(args, {})) as Reply;
  return { m, work, tool, done: () => (m.killAll(), rmSync(dir, { recursive: true, force: true })) };
}

// topic_memory: read, then compact with version and covered_event left out, while other workers of the same topic
// write and the hub delivers messages to them.
test('read then compact passes while other workers of the topic write and get messages; a new note is still a conflict', async () => {
  const { m, work, tool, done } = hub();
  try {
    m.topics.linkOf = () => 'topic-a';
    const memoryOf = (name: string) => tool(m.create(`id-${name}`, 'worker', name, '', work, '', null), 'topic_memory');
    const a = memoryOf('hub-a'), b = memoryOf('hub-b');
    const ok = (r: Reply) => (assert.ok(!r.isError, r.content[0].text), JSON.parse(r.content[0].text));
    ok(await a({ action: 'update', anonymized: true, state: { objective: 'OBJECTIVE_001' } }));

    const read = ok(await a({ action: 'read' }));
    // Meanwhile: another worker updates the state, and the hub files messages to the topic's sessions.
    ok(await b({ action: 'update', anonymized: true, state: { tasks: ['TASK_B'] } }));
    for (let i = 0; i < 3; i++) m.contextMemory.trackEvent('topic-a');
    const done = ok(await a({ action: 'compact', anonymized: true, text: 'HANDOFF_A' }));
    assert.equal(done.state.summary, 'HANDOFF_A');
    assert.deepEqual(done.state.tasks, ['TASK_B']);
    assert.equal(m.contextMemory.hasFreshSummary('topic-a'), true);
    // The read's own covered_event, passed explicitly, still passes.
    ok(await a({ action: 'compact', anonymized: true, text: 'HANDOFF_A2', covered_event: read.lastEvent }));

    // A note another worker stored since the read: the handoff goes in all the same, keeps it and tells it back once.
    ok(await a({ action: 'read' }));
    ok(await b({ action: 'remember', anonymized: true, text: 'NOTE_B' }));
    const late = ok(await a({ action: 'compact', anonymized: true, text: 'HANDOFF_LATE' }));
    assert.deepEqual(late.notes_since_read, [{ from: 'hub-b', text: 'NOTE_B' }]);
    assert.ok(m.contextMemory.packet('topic-a').recent.some((n: { text: string }) => n.text === 'NOTE_B'), 'kept for the next reader');
    assert.equal(ok(await a({ action: 'compact', anonymized: true, text: 'HANDOFF_WITH_NOTE_B' })).notes_since_read, undefined);

    // An update or a decision counts as a read too: the notes it had not seen come back with it, never lost in between.
    ok(await b({ action: 'remember', anonymized: true, text: 'NOTE_B2' }));
    assert.deepEqual(ok(await a({ action: 'decision', anonymized: true, text: 'DECISION_A', source: 'MESSAGE_001' })).notes_since_read, [{ from: 'hub-b', text: 'NOTE_B2' }]);
    ok(await b({ action: 'remember', anonymized: true, text: 'NOTE_B3' }));
    assert.deepEqual(ok(await a({ action: 'update', anonymized: true, state: { nextStep: 'STEP_A' } })).notes_since_read, [{ from: 'hub-b', text: 'NOTE_B3' }]);
    assert.equal(ok(await a({ action: 'update', anonymized: true, state: { nextStep: 'STEP_A2' } })).notes_since_read, undefined, 'told once');
  } finally {
    done();
  }
});

// The refusals the master and its workers met (Dec 2026): a handoff after the session's own note, after a read with
// the version and covered_event it gave, with an older covered_event; a decision on a topic only the topic tool declared.
test('topic_memory writes go through in the cases where the master was refused', async () => {
  const { m, work, tool, done } = hub();
  try {
    const master = m.create('master', 'master', 'hub-master', '', work, '', null);
    const memory = tool(master, 'topic_memory');
    const ok = (r: Reply) => (assert.ok(!r.isError, r.content[0].text), r.content[0].text.startsWith('{') ? JSON.parse(r.content[0].text) : r.content[0].text);
    ok(await tool(master, 'topic')({ id: 'audit', title: 'Audit' }));
    assert.equal(ok(await memory({ topic: 'audit', action: 'read' })).packet.state.version, 1, 'declared: known to the memory');
    ok(await memory({ topic: 'audit', action: 'decision', anonymized: true, source: 'MESSAGE_001', text: 'DECISION_1' }));
    const typo = await memory({ topic: 'audti', action: 'decision', anonymized: true, source: 'MESSAGE_001', text: 'DECISION_1' });
    assert.match(typo.content[0].text, /Unknown topic "audti"/, 'a topic nobody declared never becomes a memory');
    ok(await memory({ topic: 'audit', action: 'remember', anonymized: true, text: 'NOTE_OWN' }));
    assert.equal(ok(await memory({ topic: 'audit', action: 'compact', anonymized: true, text: 'HANDOFF_1' })).notes_since_read, undefined, 'its own note is covered');

    m.topics.linkOf = (name: string) => (name === 'hub-w' ? 'audit' : undefined);
    const worker = tool(m.create('id-w', 'worker', 'hub-w', '', work, '', null), 'topic_memory');
    const read = ok(await memory({ topic: 'audit', action: 'read' }));
    // Meanwhile a worker of the topic stores a note and a task, and the hub delivers messages.
    ok(await worker({ action: 'remember', anonymized: true, text: 'NOTE_W' }));
    ok(await worker({ action: 'update', anonymized: true, state: { tasks: ['TASK_W'] } }));
    for (let i = 0; i < 3; i++) m.contextMemory.trackEvent('audit');
    const late = ok(await memory({ topic: 'audit', action: 'compact', anonymized: true, text: 'HANDOFF_2', version: read.packet.state.version, covered_event: read.lastEvent }));
    assert.deepEqual(late.notes_since_read, [{ from: 'hub-w', text: 'NOTE_W' }]);
    assert.deepEqual(late.state.tasks, ['TASK_W']);
    ok(await memory({ topic: 'audit', action: 'compact', anonymized: true, text: 'HANDOFF_3', covered_event: Math.max(0, read.lastEvent - 5) }));
    // The handoff is what the next reader gets, messages delivered since or not.
    m.contextMemory.trackEvent('audit');
    assert.equal(ok(await worker({ action: 'read' })).packet.state.summary, 'HANDOFF_3');
    // A worker on a topic nothing was stored for yet: a note goes in.
    m.topics.linkOf = () => 'fresh-topic';
    ok(await worker({ action: 'remember', anonymized: true, text: 'FIRST_NOTE' }));
  } finally {
    done();
  }
});

test('list_workers folds the ended workers past the 5 most recent into a count; all=true lists them', async () => {
  const { m, work, tool, done } = hub();
  try {
    const master = m.create('master', 'master', 'hub-master', '', work, '', null);
    m.create('id-live', 'worker', 'live', '', work, '', null);
    for (let i = 0; i < 8; i++) Object.assign(m.create(`id-old${i}`, 'worker', `old${i}`, '', work, '', null), { inbox: null, tree: { state: 'removed' }, activeAt: 1000 + i });
    const list = tool(master, 'list_workers');
    const text = (await list({})).content[0].text;
    assert.match(text, /- live ·/);
    for (let i = 3; i < 8; i++) assert.match(text, new RegExp(`- old${i} ·`));
    for (let i = 0; i < 3; i++) assert.doesNotMatch(text, new RegExp(`- old${i} ·`));
    assert.match(text, /\+3 ended worker\(s\) not shown/);
    const all = (await list({ all: true })).content[0].text;
    for (let i = 0; i < 8; i++) assert.match(all, new RegExp(`- old${i} ·`));
    assert.doesNotMatch(all, /not shown/);
    // By name, a folded one is still found.
    assert.match((await list({ name: 'old0' })).content[0].text, /old0 ·/);
  } finally {
    done();
  }
});

test('web_search is there only where the provider runs none, counts per mission and says when it cannot run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-web-search-'));
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [dir];
  cfg.webSearchLimit = 2;
  const logged: Internal[] = [], asked: string[] = [];
  let fails = false;
  const m: Internal = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: (r: unknown) => logged.push(r) } as unknown as CostLog, capabilities: async () => '',
    searchWeb: async (_host, query) => fails ? { text: 'did not run', error: true, totals: null } : (asked.push(query), { text: `links for ${query}`, error: false, totals: { cost: 0.013, models: { 'claude-haiku-5-5': { cost: 0.013, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } } } }),
  });
  try {
    const s = m.create('id-w', 'worker', 'hub-w', '', dir, '', null);
    assert.ok(!m.hubTools(s, 'claude').some((x: Internal) => x.name === 'web_search'), 'a Claude worker keeps its own WebSearch');
    const find = () => m.hubTools(s, 'claude', true).find((x: Internal) => x.name === 'web_search');
    const call = async (query: string) => (await find().handler({ query }, {})) as Reply;
    m.missions.set(s.id, { id: 'm-1', tools: 0, errors: 0, since: 0 });
    assert.equal((await call('one')).content[0].text, 'links for one');
    assert.ok(!(await call('two')).isError);
    const third = await call('three');
    assert.ok(third.isError && /2 searches/.test(third.content[0].text), third.content[0].text);
    assert.deepEqual(asked, ['one', 'two']);
    assert.deepEqual(logged.map((r) => [r.kind, r.mission, r.provider, r.name]), [['search', 'm-1', 'anthropic', 'hub-w'], ['search', 'm-1', 'anthropic', 'hub-w']]);
    m.missions.set(s.id, { id: 'm-2', tools: 0, errors: 0, since: 0 });
    assert.ok(!(await call('again')).isError, 'a new mission has its own searches');

    fails = true;
    for (let i = 0; i < 3; i++) assert.equal((await call('broken')).content[0].text, 'did not run', 'a search that did not run is not counted');
    fails = false;
    assert.ok(!(await call('second')).isError);

    m.setProviderStates({ anthropic: { connected: false, accountId: '', method: '' } });
    const off = await call('signed out');
    assert.ok(off.isError && /no Claude account/.test(off.content[0].text), off.content[0].text);
    assert.equal(asked.length, 4);
  } finally {
    m.killAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
