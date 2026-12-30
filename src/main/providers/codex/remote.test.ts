import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RemoteRefused } from '../refused';
import type { AgentEvent } from '../types';
import { RpcError } from './client';
import { CodexRemote, refusalOf } from './remote';

type Json = Record<string, unknown>;
const MFA = 'remote control pairing failed at `https://chatgpt.com/backend-api/remote/control/server/enroll`: HTTP 403 Forbidden, body: {"detail":"Multi-factor authentication required"}';

/** Codex's side: `replies` answers a command (a function each time, an Error to refuse), every call is kept. */
function fake(replies: Record<string, unknown>, timing: { connectMs?: number; whyMs?: number } = {}) {
  const calls: { method: string; params: Json }[] = [];
  const events: AgentEvent[] = [];
  const ask = async (method: string, params: Json) => {
    calls.push({ method, params });
    const r = replies[method];
    const v = typeof r === 'function' ? await (r as (p: Json) => unknown)(params) : r;
    if (v instanceof Error) throw v;
    return v ?? {};
  };
  const remote = new CodexRemote(ask, (e) => events.push(e), timing);
  const said = (method: string) => calls.filter((c) => c.method === method).length;
  return { remote, calls, events, replies, said };
}
const status = (state: string, more: Json = {}) => ({ status: state, serverName: 'Demo computer', environmentId: 'env-1', ...more });
const refused = (why: string) => (err: unknown) => err instanceof RemoteRefused && err.why === why;
const tick = () => new Promise((r) => setImmediate(r));

test('each known refusal of ChatGPT is told apart, by the words that say it and not by the address', () => {
  const cases: [string, string][] = [
    [MFA, 'mfa'],
    ['HTTP 403 Forbidden, body: {"detail":"Two-factor authentication is required"}', 'mfa'],
    ['remote control requires ChatGPT authentication; API key auth is not supported', 'signIn'],
    ['HTTP 401 Unauthorized', 'signIn'],
    ['HTTP 403 Forbidden, body: {"detail":"Remote control is disabled by your workspace administrator"}', 'workspace'],
    ['HTTP 402 Payment Required', 'plan'],
    ['HTTP 403 Forbidden, body: {"detail":"Your plan does not include this"}', 'plan'],
    ['HTTP 409 Conflict, body: {"detail":"server already online"}', 'elsewhere'],
    ['Invalid request: unknown variant `remoteControl/enable`', 'version'],
    ['remoteControl/enable requires experimentalApi capability', 'version'],
    ['error sending request for url (https://chatgpt.com/backend-api/plan/admin/mfa)', 'network'],
    ['HTTP 503 Service Unavailable', 'network'],
    ['HTTP 418', 'other'],
    ['failed at `https://chatgpt.com/admin/workspace/409`: no luck', 'other'],
  ];
  for (const [text, why] of cases) assert.equal(refusalOf(text), why, text);
});

test('turned on for this process alone, answered once ChatGPT lets the computer in', async () => {
  const f = fake({ 'remoteControl/enable': status('connecting') });
  const on = f.remote.turnOn();
  await tick();
  f.remote.status(status('connected'));
  await on;
  assert.deepEqual(f.calls, [{ method: 'remoteControl/enable', params: { ephemeral: true } }]);
  assert.equal(f.remote.on, true);
  assert.equal(f.remote.computer(), 'Demo computer');
  assert.deepEqual(f.events, [], 'the answer says it, no event does');
});

test('refused: the reason comes with a code refused, nothing stays on, a new sign-in is read at the next try', async () => {
  const f = fake({ 'remoteControl/enable': status('errored'), 'remoteControl/pairing/start': new RpcError(MFA, -32603) });
  await assert.rejects(f.remote.turnOn(), refused('mfa'));
  assert.equal(f.remote.on, false);
  assert.equal(f.said('remoteControl/disable'), 1, 'Codex would go on trying');
  assert.equal(f.said('account/read'), 0);
  f.replies['remoteControl/enable'] = status('connected');
  await f.remote.turnOn();
  assert.deepEqual(f.calls.find((c) => c.method === 'account/read')?.params, { refreshToken: true });
  assert.equal(f.remote.on, true);
});

test('stopped while it tries again after a refusal: ChatGPT is not asked at all', async () => {
  let read: () => void = () => undefined;
  const f = fake({ 'remoteControl/enable': status('errored'), 'remoteControl/pairing/start': new RpcError(MFA, -32603), 'account/read': () => new Promise<void>((done) => (read = done)) });
  await assert.rejects(f.remote.turnOn(), refused('mfa'));
  const again = f.remote.turnOn();
  await tick();
  f.remote.giveUp();
  read();
  await assert.rejects(again, refused('other'));
  assert.equal(f.said('remoteControl/enable'), 1);
  await f.remote.turnOff();
  assert.equal(f.remote.on, false);
});

test('a Codex without these commands, or that never connects: refused in time, with its reason', async () => {
  const old = fake({ 'remoteControl/enable': new RpcError('Invalid request: unknown variant `remoteControl/enable`', -32600) });
  await assert.rejects(old.remote.turnOn(), refused('version'));
  const gone = fake({ 'remoteControl/enable': new RpcError('Nope', -32601) });
  await assert.rejects(gone.remote.turnOn(), refused('version'));
  const silent = fake({ 'remoteControl/enable': status('connecting') }, { connectMs: 20 });
  await assert.rejects(silent.remote.turnOn(), refused('network'));
  const renamed = fake({ 'remoteControl/enable': status('connected'), 'remoteControl/pairing/start': { qrOnly: true } });
  await renamed.remote.turnOn();
  await assert.rejects(renamed.remote.pair(), refused('version'), 'an answer without a code to type');
});

test('what Codex says right after its answer, read before it, is not undone by it', async () => {
  let f = fake({});
  const overtaken = (state: string) => () => {
    f.remote.status(status(state));
    return status('connecting');
  };
  f = fake({ 'remoteControl/enable': overtaken('errored'), 'remoteControl/pairing/start': new RpcError(MFA, -32603) }, { connectMs: 200 });
  await assert.rejects(f.remote.turnOn(), refused('mfa'));
  f = fake({ 'remoteControl/enable': overtaken('connected') }, { connectMs: 200 });
  await f.remote.turnOn();
  assert.equal(f.remote.on, true);
  // The end of the time before, told late, is no answer to this one.
  f = fake({ 'remoteControl/enable': overtaken('disabled') });
  const on = f.remote.turnOn();
  await tick();
  f.remote.status(status('connected'));
  await on;
  assert.equal(f.remote.on, true);
});

test('given up while ChatGPT takes its time: ended at once, and off', async () => {
  const f = fake({ 'remoteControl/enable': status('connecting') });
  const on = assert.rejects(f.remote.turnOn(), refused('other'));
  await tick();
  f.remote.giveUp();
  await on;
  await f.remote.turnOff();
  f.remote.status(status('connected'));
  assert.equal(f.remote.on, false);
  assert.deepEqual(f.events, [], 'a late word of Codex changes nothing');
  f.replies['remoteControl/enable'] = status('connected', { serverName: 'Again' });
  f.remote.status(status('disabled'));
  await f.remote.turnOn();
  assert.equal(f.remote.on, true, 'it can be turned on again');
});

test('the network goes and comes back: reconnecting, then ready, and nothing asked of the user', async () => {
  const f = fake({ 'remoteControl/enable': status('connected'), 'remoteControl/pairing/start': new RpcError('error sending request for url (https://chatgpt.com/x)', -32603) });
  await f.remote.turnOn();
  f.remote.status(status('connecting'));
  f.remote.status(status('errored'));
  await tick();
  f.remote.status(status('errored'));
  f.remote.status(status('connected'));
  assert.deepEqual(f.events.map((e) => (e.type === 'remote' ? e.state : '')), ['reconnecting', 'reconnecting', 'ready']);
  assert.equal(f.said('remoteControl/pairing/start'), 1, 'why is asked once in a while only');
  assert.equal(f.remote.on, true);
});

test('lost for a reason that lasts: ended, with the reason', async () => {
  const f = fake({ 'remoteControl/enable': status('connected'), 'remoteControl/pairing/start': new RpcError('HTTP 401 Unauthorized', -32603) });
  await f.remote.turnOn();
  f.remote.status(status('errored'));
  await tick();
  await tick();
  const last = f.events.at(-1);
  assert.ok(last?.type === 'remote' && last.state === 'failed' && last.why === 'signIn');
  assert.equal(f.remote.on, false);
  assert.equal(f.said('remoteControl/disable'), 1);
});

test('the phones: listed, a code with its end, claimed or not', async () => {
  const f = fake({
    'remoteControl/enable': status('connected'),
    'remoteControl/client/list': { data: [{ clientId: 'c1', displayName: 'Test phone', lastSeenAt: 1_700_000_000 }, { clientId: 'c2', platform: 'android' }, { displayName: 'no id' }] },
    'remoteControl/pairing/start': { manualPairingCode: 'ABCD-EFGH', environmentId: 'env-1', expiresAt: 1_700_000_600 },
    'remoteControl/pairing/status': { claimed: true },
  });
  await f.remote.turnOn();
  assert.deepEqual(await f.remote.list(), [{ id: 'c1', name: 'Test phone', seen: 1_700_000_000_000 }, { id: 'c2', name: 'android', seen: 0 }]);
  assert.deepEqual(await f.remote.pair(), { code: 'ABCD-EFGH', until: 1_700_000_600_000 });
  assert.equal(await f.remote.paired('ABCD-EFGH'), true);
});

test('a phone removed: ChatGPT is told to forget it', async () => {
  const f = fake({ 'remoteControl/enable': status('connected') });
  await f.remote.turnOn();
  await f.remote.remove('c1');
  assert.deepEqual(f.calls.at(-1), { method: 'remoteControl/client/revoke', params: { environmentId: 'env-1', clientId: 'c1' } });
  assert.equal(f.remote.on, true);
});
