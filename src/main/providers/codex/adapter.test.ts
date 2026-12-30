import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventQueue } from '../queue';
import type { AgentEvent, AgentInput, LaunchSpec } from '../types';
import { CodexProcess, isMissingThread } from './adapter';
import { CodexClient, RpcError } from './client';
import { sandboxPolicy, type SandboxMode } from './modes';

type Json = Record<string, unknown>;
function deferred() {
  let resolve!: (value: Json) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Json>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
class FakeClient {
  onNotification: (method: string, params: Json) => void = () => undefined;
  onRequest: (req: { id: number; method: string; params: Json }) => Promise<unknown> = async () => ({});
  onExit: (info: { closed: boolean; code: number | null; stderr: string }) => void = () => undefined;
  calls: { method: string; params: Json; response: ReturnType<typeof deferred> }[] = [];
  closed = false;
  threadReply: Json | undefined;
  start = async () => undefined;
  close = () => { this.closed = true; };
  request(method: string, params: Json) {
    if (method === 'model/list') return Promise.resolve({ data: [] });
    if (method === 'thread/start' || method === 'thread/resume') return Promise.resolve(this.threadReply ?? {
      thread: { id: 'thread' }, approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer,
      sandbox: sandboxPolicy(params.sandbox as SandboxMode, ['/tmp']),
    });
    const response = deferred();
    this.calls.push({ method, params, response });
    return response.promise;
  }
  emit(method: string, params: Json = {}) { this.onNotification(method, { threadId: 'thread', ...params }); }
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
async function fixture(compactTimeoutMs?: number, client = new FakeClient(), over: Partial<LaunchSpec> = {}) {
  const input = new EventQueue<AgentInput>();
  const spec: LaunchSpec = {
    role: 'worker', name: 'test', cwd: '/tmp', extraDirs: [], readDirs: [], readOnly: true,
    model: '', effort: null, ultracode: false, mode: null, instructions: '', stableInstructions: false,
    tools: [], mcp: null, executable: '', env: {}, conversation: { id: '', resume: false }, input,
    onSignal: () => undefined, onPermission: async () => ({ behavior: 'deny', message: '' }),
    onElicitation: async () => ({ action: 'decline' }),
    ...over,
  };
  const process = new CodexProcess(spec, client as unknown as CodexClient, compactTimeoutMs);
  const events: AgentEvent[] = [];
  const ended = (async () => { for await (const event of process.events) events.push(event); })();
  ended.catch(() => undefined);
  await process.ready();
  return {
    client, process, events,
    async send(content: string) { input.push({ content }); await flush(); },
    async done() { process.close(); input.close(); await ended; },
  };
}
const turns = (events: AgentEvent[]) => events.filter((e) => e.type === 'turn');

test('Codex acknowledges its sandbox and refuses missing or weakened startup policy', async () => {
  const f = await fixture();
  try {
    assert.equal(f.process.capabilities.transport, 'app-server');
    assert.equal(f.process.policy.status, 'applied');
    assert.equal(f.process.policy.effective.sandbox, 'read-only');
    assert.equal(f.process.policy.effective.network, 'restricted');
    await f.process.setMode('plan');
    assert.equal(f.process.policy.requested.mode, 'plan');
    f.client.threadReply = { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } };
    await assert.rejects(f.process.setMode('default'), /did not acknowledge/);
    assert.equal(f.process.policy.status, 'refused');
    assert.equal(f.process.policy.effective.mode, 'plan');
  } finally { await f.done(); }
  for (const response of [{ thread: { id: 'thread' } }, { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: true } }]) {
    const client = new FakeClient(); client.threadReply = response;
    await assert.rejects(fixture(undefined, client), /did not acknowledge/);
    assert.equal(client.closed, true);
    assert.ok(!client.calls.some(call => call.method === 'turn/start'));
  }
});

test('all start/completion response orders emit a single terminal and accept the next input', async () => {
  for (const order of [['started', 'reply', 'completed'], ['reply', 'started', 'completed'], ['started', 'completed', 'reply'], ['completed', 'reply']]) {
    const f = await fixture();
    try {
      await f.send('one');
      const first = f.client.calls[0];
      for (const step of order) {
        if (step === 'reply') first.response.resolve({ turn: { id: 'one' } });
        else f.client.emit(`turn/${step}`, { turn: { id: 'one', status: step === 'completed' ? 'completed' : 'inProgress' } });
        await flush();
      }
      f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
      await f.send('two');
      assert.equal(f.client.calls[1].method, 'turn/start', order.join(','));
      // A stale turn must not bind to the second input while its start is pending.
      f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
      f.client.calls[1].response.resolve({ turn: { id: 'two' } });
      await flush();
      f.client.emit('turn/completed', { turn: { id: 'two', status: 'completed' } });
      await flush();
      assert.deepEqual(turns(f.events).map((e) => e.subtype), ['success', 'success']);
      assert.ok(f.events.findIndex((e) => e.type === 'promptTaken') < f.events.findIndex((e) => e.type === 'turn'));
    } finally { await f.done(); }
  }
});

test('interrupt during start uses turn/started and is sent once despite the delayed RPC reply', async () => {
  const f = await fixture();
  try {
    await f.send('one');
    await f.process.interrupt();
    assert.equal(f.client.calls.length, 1);
    f.client.emit('turn/started', { turn: { id: 'one' } });
    assert.equal(f.client.calls[1].method, 'turn/interrupt');
    f.client.calls[0].response.resolve({ turn: { id: 'one' } });
    f.client.calls[1].response.resolve({});
    await flush();
    assert.equal(f.client.calls.filter((c) => c.method === 'turn/interrupt').length, 1);
    f.client.emit('turn/completed', { turn: { id: 'one', status: 'interrupted' } });
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.subtype), ['interrupted']);
  } finally { await f.done(); }
});

test('compact rejection clears busy and yields an error terminal; the next input proceeds', async () => {
  const f = await fixture();
  try {
    await f.send('/compact');
    f.client.calls[0].response.reject(new RpcError('compact refused', -32602));
    await flush();
    assert.deepEqual(f.events.filter((e) => e.type === 'compacting').map((e) => e.on), [true, false]);
    assert.equal(turns(f.events)[0].isError, true);
    await f.send('after');
    assert.equal(f.client.calls[1].method, 'turn/start');
    f.client.calls[1].response.resolve({ turn: { id: 'after' } });
  } finally { await f.done(); }
});

test('compact notification wins over late RPC rejection and duplicate completion', async () => {
  const f = await fixture();
  try {
    await f.send('/compact');
    f.client.emit('thread/compacted');
    f.client.emit('thread/compacted');
    f.client.calls[0].response.reject(new Error('late transport failure'));
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.subtype), ['success']);
    assert.equal(f.events.filter((e) => e.type === 'compacted').length, 1);
    assert.deepEqual(f.events.filter((e) => e.type === 'compacting').map((e) => e.on), [true, false]);
  } finally { await f.done(); }
});

test('compact timeout ends the operation and closes its generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(200);
  try {
    await f.send('/compact');
    f.client.calls[0].response.resolve({});
    await flush();
    t.mock.timers.tick(200);
    await flush();
    assert.equal(f.client.closed, true);
    assert.deepEqual(turns(f.events).map((e) => e.subtype), ['error_during_execution']);
    assert.deepEqual(f.events.filter((e) => e.type === 'compacting').map((e) => e.on), [true, false]);
    f.client.emit('thread/compacted');
    await flush();
    assert.equal(turns(f.events).length, 1);
  } finally { await f.done(); }
});

test('close emits one interruption and ignores late start responses and notifications', async () => {
  const f = await fixture();
  await f.send('one');
  await f.done();
  f.client.calls[0].response.resolve({ turn: { id: 'one' } });
  f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
  await flush();
  assert.deepEqual(turns(f.events).map((e) => e.subtype), ['interrupted']);
});

test('unexpected process exit emits a failed terminal once', async () => {
  const f = await fixture();
  await f.send('one');
  f.client.onExit({ closed: false, code: 1, stderr: 'failed' });
  f.client.calls[0].response.reject(new Error('exited'));
  await f.done();
  assert.deepEqual(turns(f.events).map((e) => e.subtype), ['error_during_execution']);
});

test('only explicit thread absence discards a conversation link', () => {
  assert.ok(isMissingThread(new RpcError('thread not found', -32602)));
  // Codex 0.174: thread/read and thread/resume of a thread without rollout.
  assert.ok(isMissingThread(new RpcError('thread not loaded: 01a1ee3a-57fe-7e80-8233-1448e45bc494', -32600)));
  assert.ok(isMissingThread(new RpcError('no rollout found for thread id 01a1ee3a-57fe-7e80-8233-1448e45bc494', -32600)));
  assert.ok(isMissingThread(new RpcError('thread with id abc was not found', -32602)));
  for (const error of [new RpcError('invalid request', -32602), new RpcError('unauthorized', -32000), new RpcError('failed to read thread: permission denied', -32603), new Error('connection closed')]) {
    assert.equal(isMissingThread(error), false);
  }
});

test('a thread whose rollout is gone is replaced by a new one instead of failing the launch', async () => {
  const client = new FakeClient();
  const asked: string[] = [];
  const request = client.request.bind(client);
  client.request = (method: string, params: Json) => {
    asked.push(method);
    if (method === 'thread/resume') return Promise.reject(new RpcError(`no rollout found for thread id ${String(params.threadId)}`, -32600));
    return request(method, params);
  };
  const input = new EventQueue<AgentInput>();
  const process = new CodexProcess({
    role: 'worker', name: 'test', cwd: '/tmp', extraDirs: [], readDirs: [], readOnly: true,
    model: '', effort: null, ultracode: false, mode: null, instructions: 'post', stableInstructions: true,
    tools: [], mcp: null, executable: '', env: {}, conversation: { id: 'gone', resume: true }, input,
    onSignal: () => undefined, onPermission: async () => ({ behavior: 'deny', message: '' }),
    onElicitation: async () => ({ action: 'decline' }),
  }, client as unknown as CodexClient);
  const events: AgentEvent[] = [];
  const ended = (async () => { for await (const event of process.events) events.push(event); })();
  try {
    assert.equal((await process.ready()).conversationLost, true);
    assert.deepEqual(asked.filter((m) => m.startsWith('thread/')), ['thread/resume', 'thread/start']);
    await flush();
    assert.deepEqual(events.filter((e) => e.type === 'conversation').map((e) => (e as { id: string }).id), ['thread']);
  } finally {
    process.close(); input.close(); await ended.catch(() => undefined);
  }
});

test('a non-retry error is terminal even when turn/completed never arrives', async () => {
  const f = await fixture();
  try {
    await f.send('one');
    f.client.emit('error', { turnId: 'one', error: { message: 'failed', codexErrorInfo: 'internalServerError' }, willRetry: false });
    f.client.calls[0].response.resolve({ turn: { id: 'one' } });
    f.client.emit('turn/completed', { turn: { id: 'one', status: 'failed' } });
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.subtype), ['error_during_execution']);
  } finally { await f.done(); }
});

test('interrupt cancels compaction without a turn id and clears busy', async () => {
  const f = await fixture();
  await f.send('/compact');
  await f.process.interrupt();
  f.client.calls[0].response.resolve({});
  await f.done();
  assert.equal(f.client.closed, true);
  assert.deepEqual(turns(f.events).map((e) => e.subtype), ['interrupted']);
  assert.deepEqual(f.events.filter((e) => e.type === 'compacting').map((e) => e.on), [true, false]);
});

test('completion before turn/started cannot reuse the previous turn answer', async () => {
  const f = await fixture();
  try {
    await f.send('one');
    f.client.calls[0].response.resolve({ turn: { id: 'one' } });
    f.client.emit('item/completed', { turnId: 'one', item: { id: 'answer-one', type: 'agentMessage', text: 'old answer' } });
    f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
    await f.send('two');
    f.client.emit('turn/completed', { turn: { id: 'two', status: 'completed' } });
    f.client.calls[1].response.resolve({ turn: { id: 'two' } });
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.result), ['old answer', '']);
  } finally { await f.done(); }
});

test('a conversation opened again says the usage of its last turn: the prompt just sent is not taken for that turn', async () => {
  const f = await fixture();
  try {
    await f.send('one');
    f.client.emit('thread/tokenUsage/updated', { turnId: 'before', tokenUsage: { total: { inputTokens: 100, outputTokens: 10 }, last: { inputTokens: 100, outputTokens: 10 } } });
    f.client.calls[0].response.resolve({ turn: { id: 'one' } });
    f.client.emit('turn/started', { turn: { id: 'one' } });
    f.client.emit('item/completed', { turnId: 'one', item: { id: 'answer-one', type: 'agentMessage', text: 'answer' } });
    f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.result), ['answer'], 'or it stays at work for ever');
  } finally { await f.done(); }
});

test('a duplicate turn/started does not erase the answer already received', async () => {
  const f = await fixture();
  try {
    await f.send('one');
    f.client.calls[0].response.resolve({ turn: { id: 'one' } });
    f.client.emit('turn/started', { turn: { id: 'one' } });
    f.client.emit('item/completed', { turnId: 'one', item: { id: 'answer-one', type: 'agentMessage', text: 'answer' } });
    f.client.emit('turn/started', { turn: { id: 'one' } });
    f.client.emit('turn/completed', { turn: { id: 'one', status: 'completed' } });
    await flush();
    assert.deepEqual(turns(f.events).map((e) => e.result), ['answer']);
  } finally { await f.done(); }
});

// ---------- driven from the ChatGPT app too ----------

/** The master with a phone let in: `spec.phone`, Remote Control on. */
async function phoneFixture(over: Partial<LaunchSpec> = {}) {
  const f = await fixture(undefined, new FakeClient(), { phone: true, ...over });
  const on = f.process.remoteControl(true, 'Master');
  await flush();
  f.client.calls.at(-1)!.response.resolve({ status: 'connected', serverName: 'Demo computer', environmentId: 'env-1' });
  await flush();
  const name = f.client.calls.at(-1)!;
  name.response.resolve({});
  await on;
  assert.deepEqual([name.method, name.params.name], ['thread/name/set', 'Master'], 'the conversation is found by that name on the phone');
  f.client.calls.length = 0;
  return f;
}
const wrote = (id: string, text: string, clientId: string | null) => ({ item: { type: 'userMessage', id, clientId, content: [{ type: 'text', text }] } });

test('a message written on the phone shows once in the open conversation, with the answer to it', async () => {
  const f = await phoneFixture();
  f.client.emit('turn/started', { turn: { id: 'p1' } });
  f.client.emit('item/started', { turnId: 'p1', ...wrote('u1', 'How is the team?', null) });
  f.client.emit('item/completed', { turnId: 'p1', ...wrote('u1', 'How is the team?', null) });
  f.client.emit('item/completed', { turnId: 'p1', item: { type: 'agentMessage', id: 'a1', text: 'All is well.' } });
  f.client.emit('turn/completed', { turn: { id: 'p1', status: 'completed' } });
  await flush();
  const prompts = f.events.filter((e) => e.type === 'remotePrompt');
  assert.equal(prompts.length, 1);
  assert.deepEqual(prompts[0].type === 'remotePrompt' && prompts[0].blocks, [{ type: 'text', text: 'How is the team?' }]);
  assert.ok(f.events.some((e) => e.type === 'assistant' && JSON.stringify(e.blocks).includes('All is well.')));
  assert.equal(turns(f.events).length, 1, 'its turn ends like any other');
  await f.done();
});

test('the hub\'s own message is not shown again as the phone\'s, and joins a turn the phone started', async () => {
  const f = await phoneFixture();
  await f.send('From the desk');
  const start = f.client.calls.at(-1)!;
  assert.equal(start.method, 'turn/start');
  const id = start.params.clientUserMessageId as string;
  assert.ok(id);
  start.response.resolve({ turn: { id: 'h1' } });
  f.client.emit('turn/started', { turn: { id: 'h1' } });
  f.client.emit('item/completed', { turnId: 'h1', ...wrote('u1', 'From the desk', id) });
  f.client.emit('turn/completed', { turn: { id: 'h1', status: 'completed' } });
  await flush();
  assert.equal(f.events.filter((e) => e.type === 'remotePrompt').length, 0);
  f.client.emit('turn/started', { turn: { id: 'p1' } });
  await f.send('And this');
  const steer = f.client.calls.at(-1)!;
  assert.deepEqual([steer.method, steer.params.expectedTurnId], ['turn/steer', 'p1']);
  steer.response.resolve({});
  await f.done();
});

test('a turn the hub did not start changes nothing while no phone is let in', async () => {
  const f = await fixture(undefined, new FakeClient(), { phone: true });
  f.client.emit('turn/started', { turn: { id: 'p1' } });
  f.client.emit('turn/completed', { turn: { id: 'p1', status: 'completed' } });
  await flush();
  assert.equal(turns(f.events).length, 0);
  await f.done();
});

test('a worker has no Remote Control on Codex, and its messages are sent as before', async () => {
  const f = await fixture();
  assert.equal(f.process.phones, undefined);
  await assert.rejects(f.process.remoteControl(true, 'x'));
  await f.send('Hello');
  assert.equal('clientUserMessageId' in f.client.calls.at(-1)!.params, false);
  await f.done();
});

test('an approval asked during a turn of the phone\'s says so; one of another conversation is left to the phone', async () => {
  const asked: { tool: string; phone?: boolean }[] = [];
  const f = await phoneFixture({ onPermission: async ({ tool, phone }) => (asked.push({ tool, phone }), { behavior: 'allow', always: false }) });
  f.client.emit('turn/started', { turn: { id: 'p1' } });
  const answer = await f.client.onRequest({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', turnId: 'p1', command: 'ls', cwd: '/tmp' } });
  assert.deepEqual(answer, { decision: 'accept' });
  assert.deepEqual(asked, [{ tool: 'Bash', phone: true }]);
  let answered = false;
  void f.client.onRequest({ id: 2, method: 'item/commandExecution/requestApproval', params: { threadId: 'other', turnId: 'x', command: 'ls' } }).then(() => (answered = true));
  await flush();
  assert.equal(answered, false);
  f.process.phones!.on = false;
  await assert.rejects(f.client.onRequest({ id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: 'other', turnId: 'x', command: 'ls' } }), 'no phone is let in: nobody else would answer');
  assert.equal(asked.length, 1);
  await f.done();
});

test('a question of Codex\'s own waits for the phone in its turn, and is answered at once otherwise', async () => {
  const f = await phoneFixture();
  f.client.emit('turn/started', { turn: { id: 'p1' } });
  let answered = false;
  const there = f.client.onRequest({ id: 7, method: 'item/tool/requestUserInput', params: { threadId: 'thread', turnId: 'p1' } }).then(() => (answered = true));
  await flush();
  assert.equal(answered, false, 'the phone has it');
  f.client.emit('serverRequest/resolved', { requestId: 7 });
  await there;
  f.client.emit('turn/completed', { turn: { id: 'p1', status: 'completed' } });
  await f.send('Hi');
  f.client.calls.at(-1)!.response.resolve({ turn: { id: 'h1' } });
  await flush();
  assert.deepEqual(await f.client.onRequest({ id: 8, method: 'item/tool/requestUserInput', params: { threadId: 'thread', turnId: 'h1' } }), { answers: {} });
  await f.done();
});

test('archived on the phone: taken back at once; deleted there: the program ends and says so', async () => {
  const f = await phoneFixture();
  f.client.emit('thread/archived');
  await flush();
  const back = f.client.calls.at(-1)!;
  assert.equal(back.method, 'thread/unarchive');
  back.response.resolve({});
  await flush();
  await f.send('Still here?');
  assert.equal(f.client.calls.at(-1)!.method, 'turn/start');
  f.client.emit('thread/deleted');
  await flush();
  assert.equal(f.client.closed, true);
  await assert.rejects(f.done(), /deleted from the phone/);
});
