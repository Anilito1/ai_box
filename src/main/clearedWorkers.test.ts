import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CLEARED_MAX, ClearedWorkers } from './clearedWorkers';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// An ad-hoc worker the user cleared from the list: gone from the screen, but the master's message starts it again on
// its conversation, also after a restart of the hub.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

/** The hubs a test opened: closed before its folder goes. */
const hubs: SessionManager[] = [];

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'hub-cleared-'));
  t.after(() => {
    for (const m of hubs.splice(0)) m.killAll();
    return dropFolder(dir);
  });
  return dir;
}

function hub(dir: string): { m: SessionManager; inner: Internal } {
  const m = new SessionManager({
    cfg: loadConfig(dir, 'en'),
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog,
    capabilities: async () => '',
  });
  hubs.push(m);
  const inner = m as Internal;
  inner.launch = async () => undefined;
  return { m, inner };
}

function closed(inner: Internal, dir: string, id: string, name: string, more: object = {}): Internal {
  const s = inner.create(id, 'worker', name, 'Fix the login', dir, 'opus', 'high');
  return Object.assign(s, { status: 'exited', started: true, sessionId: `conv-${id}`, lastMessage: 'Done.', ...more });
}

test('a cleared worker is reached by message_worker, on its conversation, also after a restart', async (t) => {
  const dir = folder(t);
  const first = hub(dir);
  closed(first.inner, dir, 'w-1', 'hub-login');
  first.m.remove(['w-1']);
  assert.equal(first.inner.sessions.has('w-1'), false, 'gone from the list');
  assert.throws(() => first.inner.findWorker('hub-login'), /message_worker/, 'said, rather than "not found"');
  first.m.killAll();

  const { inner } = hub(dir);
  assert.equal(inner.sessions.has('w-1'), false, 'still gone after a restart');
  const sent: Internal[] = [];
  inner.deliver = (s: Internal, p: Internal) => sent.push([s, p]);
  const answer = await inner.messageWorker({ name: 'login', message: 'One more thing' });
  const s = inner.sessions.get('w-1');
  assert.deepEqual([s.name, s.sessionId, s.started, s.fixedModel, s.fixedEffort, s.mission], ['hub-login', 'conv-w-1', true, 'opus', 'high', 'Fix the login']);
  assert.equal(sent[0][0], s);
  assert.match(answer, /restarted with its conversation/);
  assert.match(answer, /cleared hub-login/);
  assert.equal(inner.cleared.find('hub-login'), undefined);
});

test('one whose worktree was removed is not started again; a live worker of the same name comes first', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  closed(inner, dir, 'w-1', 'hub-api', { tree: { state: 'removed', kept: [], branch: 'api' } });
  m.remove(['w-1']);
  await assert.rejects(inner.messageWorker({ name: 'hub-api', message: 'Go on' }));
  assert.equal(inner.sessions.has('w-1'), false);
  closed(inner, dir, 'w-2', 'hub-api');
  assert.equal(inner.findWorker('api').id, 'w-2');
});

test('it waits for the look at its worktree, which may end with its removal', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  closed(inner, dir, 'w-1', 'hub-api', { tree: { state: 'active', kept: [], branch: 'api' } });
  inner.retire = async (s: Internal) => {
    await new Promise((r) => setTimeout(r, 10));
    s.tree = { ...s.tree, state: 'removed' };
    return '';
  };
  m.remove(['w-1']);
  await assert.rejects(inner.messageWorker({ name: 'hub-api', message: 'Go on' }));
  assert.equal(inner.sessions.has('w-1'), false);
});

test("the user's own conversation and a worker that never started are not kept; the oldest go first", (t) => {
  const dir = folder(t);
  const list = new ClearedWorkers(join(dir, 'cleared.json'));
  const s = (id: string, more: object = {}) => ({ id, name: `hub-${id}`, cwd: dir, started: true, extraTrees: [], ...more }) as Internal;
  list.add([s('mine', { userOpened: true }), s('unborn', { started: false })]);
  assert.equal(list.find('mine'), undefined);
  assert.equal(list.find('unborn'), undefined);
  list.add(Array.from({ length: CLEARED_MAX + 1 }, (_, i) => s(`n${i}`)));
  assert.equal(list.find('n0'), undefined);
  assert.equal(new ClearedWorkers(join(dir, 'cleared.json')).find(`n${CLEARED_MAX}`)?.id, `n${CLEARED_MAX}`);
});

test('an unreadable file is set aside, never overwritten', (t) => {
  const file = join(folder(t), 'cleared.json');
  writeFileSync(file, '{"half');
  assert.equal(new ClearedWorkers(file).find('x'), undefined);
  assert.ok(existsSync(`${file}.corrupt`));
});

test('one cleared while away on a fallback account comes back on its own', (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  closed(inner, dir, 'w-1', 'hub-login', { accountId: 'paid', home: 'own', fallbackModel: 'big' });
  m.remove(['w-1']);
  assert.equal(inner.cleared.find('hub-login').accountId, 'own');
});

test('a cleared worker keeps the orders it was given; one cleared before they were kept has its mission', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  inner.deliver = () => undefined;
  const orders = [{ ids: ['d-1'], mission: true, from: 'hub-master', text: 'Fix the login. Never touch legacy.ts.' }];
  closed(inner, dir, 'w-1', 'hub-login', { orders });
  closed(inner, dir, 'w-2', 'hub-old', { orders });
  m.remove(['w-1', 'w-2']);
  delete inner.cleared.find('hub-old').orders;
  await inner.messageWorker({ name: 'hub-login', message: 'Go on.' });
  await inner.messageWorker({ name: 'hub-old', message: 'Go on.' });
  assert.equal(inner.sessions.get('w-1').orders[0].text, orders[0].text);
  assert.equal(inner.sessions.get('w-2').orders[0].text, 'Fix the login');
});

test('a message refused leaves a cleared worker cleared', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  closed(inner, dir, 'w-1', 'hub-login');
  m.remove(['w-1']);
  await assert.rejects(inner.messageWorker({ name: 'hub-login', message: 'Go on.', account: 'no-such-account' }));
  assert.equal(inner.sessions.has('w-1'), false);
  assert.ok(inner.cleared.find('hub-login'));
});
