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

    // A note the summary could not have seen is a conflict, until read again.
    ok(await a({ action: 'read' }));
    ok(await b({ action: 'remember', anonymized: true, text: 'NOTE_B' }));
    const stale = await a({ action: 'compact', anonymized: true, text: 'HANDOFF_STALE' });
    assert.match(stale.content[0].text, /event conflict/);
    ok(await a({ action: 'read' }));
    ok(await a({ action: 'compact', anonymized: true, text: 'HANDOFF_WITH_NOTE_B' }));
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
