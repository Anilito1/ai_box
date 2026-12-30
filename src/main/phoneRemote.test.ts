import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SessionView } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { RemoteRefused } from './providers/refused';
import { SessionManager } from './sessions';

// The master on Codex, driven from the ChatGPT app: off until the user agreed to it for ChatGPT, a refusal kept with
// its reason, a phone paired once, and a waiting request answered only by what the user wrote on the phone.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const PHONE = { id: 'p1', name: 'Test phone', seen: 0 };

setLang('en');

function hub(t: { after: (fn: () => void) => void }, cfgOver: Partial<ReturnType<typeof loadConfig>> = {}, role: 'master' | 'worker' = 'master') {
  const dir = mkdtempSync(join(tmpdir(), 'hub-chatgpt-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.masterRemoteChatgpt, false, 'off by default');
  cfg.workspaces = [work];
  cfg.accounts = [{ id: 'a-cdx00001', kind: 'codex', name: 'ChatGPT', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: true }];
  cfg.masterAccount = 'a-cdx00001';
  Object.assign(cfg, cfgOver);
  const m = new SessionManager({
    cfg,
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
  const inner: Internal = m;
  t.after(() => (inner.sessions.forEach((x: Internal) => x.pairing?.end()), m.killAll(), rmSync(dir, { recursive: true, force: true })));
  inner.launch = async () => undefined;
  inner.refreshContext = async () => undefined;
  inner.refreshUsage = async () => undefined;
  const s = inner.create(role === 'master' ? 'master' : 'w-1', role, role, '', work, '', null);
  s.accountId = 'a-cdx00001';
  const seen = (): SessionView => m.snapshot().sessions.find((x) => x.id === s.id)!;
  return { m, inner, s, cfg, work, seen };
}

/** A new Codex process of the session, ready: its Remote Control and its phones answer as `st` says. */
async function start(inner: Internal, s: Internal, st: { refuse?: Error | null; phones?: (typeof PHONE)[] } = {}) {
  const calls: string[] = [];
  const phones = {
    computer: () => 'Demo computer',
    list: async () => [...(st.phones ?? [])],
    pair: async () => (calls.push('code'), { code: 'ABCD-EFGH', until: Date.now() + 60_000 }),
    paired: async () => false,
    remove: async (id: string) => void (calls.push(`remove ${id}`), (st.phones = (st.phones ?? []).filter((p) => p.id !== id))),
    giveUp: () => void calls.push('giveUp'),
  };
  const q = {
    phones, close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never,
    ready: async () => ({ models: [], commands: [] }),
    remoteControl: async (on: boolean) => {
      calls.push(on ? 'on' : 'off');
      if (on && st.refuse) throw st.refuse;
      return '';
    },
    events: (async function* () { await never(); })(),
  };
  s.query = q;
  s.inbox = { close: () => undefined, pause: () => undefined, resume: () => undefined };
  s.status = 'starting';
  await inner.onReady(s, q);
  for (let i = 0; i < 5; i++) await tick();
  return { q, calls, st };
}
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const notices = (s: Internal) => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => i.text as string);

test('kept reachable for Claude: a master on ChatGPT stays off until the user agrees to it', async (t) => {
  const { m, inner, s, cfg, seen } = hub(t, { masterRemote: true });
  const { calls } = await start(inner, s);
  assert.deepEqual(calls, []);
  assert.deepEqual([seen().remoteCapable, seen().remoteApp], [true, 'chatgpt'], 'it can be turned on by hand');
  cfg.masterRemoteChatgpt = true;
  m.masterRemoteChanged();
  await settle();
  assert.deepEqual(calls, ['on']);
  assert.equal(seen().remote?.state, 'on');
});

test('agreed to: back on at each start of the master, on the phones already paired, with no new code', async (t) => {
  const { inner, s, seen } = hub(t, { masterRemote: true, masterRemoteChatgpt: true });
  const st = { phones: [PHONE] };
  await start(inner, s, st);
  s.remote = null;
  const again = await start(inner, s, st);
  assert.deepEqual(again.calls, ['on']);
  assert.deepEqual(seen().remote?.phones?.list, [PHONE]);
  assert.equal(notices(s).filter((n) => n.includes('(trial)')).length, 1, 'said once');
});

test('a worker on ChatGPT has none, whatever the settings', async (t) => {
  const { m, inner, s, seen } = hub(t, { masterRemote: true, masterRemoteChatgpt: true }, 'worker');
  const { calls } = await start(inner, s);
  m.setRemote(s.id, true);
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(seen().remoteCapable, false);
});

test('turned on by the user with no phone yet: a code; turned off: code and phones leave the screen at once', async (t) => {
  const { m, inner, s, seen } = hub(t);
  const { calls } = await start(inner, s);
  m.setRemote(s.id, true);
  await settle();
  assert.equal(seen().remote?.phones?.code, 'ABCD-EFGH');
  assert.equal(seen().remote?.phones?.computer, 'Demo computer');
  m.setRemote(s.id, false);
  await settle();
  assert.equal(seen().remote, null);
  assert.deepEqual(calls, ['on', 'code', 'giveUp', 'off']);
});

test('the phones are read, added to and removed from the panel only while it is on', async (t) => {
  const { m, inner, s, seen } = hub(t);
  const { calls } = await start(inner, s, { phones: [PHONE] });
  m.remotePhones(s.id, 'code', '');
  await settle();
  assert.deepEqual(calls, []);
  m.setRemote(s.id, true);
  await settle();
  m.remotePhones(s.id, 'remove', 'p1');
  await settle();
  assert.deepEqual(seen().remote?.phones?.list, []);
  assert.deepEqual(calls, ['on', 'remove p1']);
});

test('refused: the reason stays for the panel until asked again or put aside, and nothing is given up', async (t) => {
  const { m, inner, s, cfg, seen } = hub(t);
  cfg.accounts = [...cfg.accounts, { ...cfg.accounts[0], id: 'a-cdx00002' }];
  const { st } = await start(inner, s, { refuse: new RemoteRefused('mfa', 'HTTP 403') });
  m.setRemote(s.id, true);
  await settle();
  assert.equal(seen().remote, null);
  assert.deepEqual(seen().remoteRefused, { why: 'mfa', detail: 'HTTP 403' });
  assert.ok(notices(s).some((n) => n.includes('see what to do')));
  cfg.masterAccount = s.accountId = 'a-cdx00002';
  assert.equal(seen().remoteRefused, null, 'another account was not refused');
  cfg.masterAccount = s.accountId = 'a-cdx00001';
  assert.equal(seen().remoteRefused?.why, 'mfa');
  let told = 0;
  const { changed } = inner;
  inner.changed = () => (told++, changed.call(inner));
  m.setRemote(s.id, false);
  assert.equal(seen().remoteRefused, null);
  assert.ok(told > 0, 'the interface is told, or the explanation stays on screen');
  assert.equal(inner.masterRemote.declined, false, 'putting the explanation aside is not turning it off');
  st.refuse = null;
  m.setRemote(s.id, true);
  await settle();
  assert.equal(seen().remote?.state, 'on');
  assert.equal(seen().remoteRefused, null);
});

test('lost for good while on: off, with the reason', async (t) => {
  const { m, inner, s, seen } = hub(t);
  await start(inner, s);
  m.setRemote(s.id, true);
  await settle();
  inner.onEvent(s, s.query, { type: 'remote', state: 'reconnecting', detail: '' });
  assert.equal(seen().remote?.state, 'reconnecting');
  inner.onEvent(s, s.query, { type: 'remote', state: 'ready', detail: '' });
  assert.equal(seen().remote?.state, 'on');
  inner.onEvent(s, s.query, { type: 'remote', state: 'failed', detail: 'HTTP 401', why: 'signIn' });
  assert.equal(seen().remote, null);
  assert.equal(seen().remoteRefused?.why, 'signIn');
});

test('a waiting request is answered from the phone only by the code the user wrote there', async (t) => {
  const { m, inner, s, work } = hub(t);
  await start(inner, s);
  s.mode = 'bypassPermissions';
  const worker = inner.create('w-demo', 'worker', 'hub-demo', '', work, '', null);
  const inbox = new Inbox();
  Object.assign(worker, { started: true, status: 'busy', inbox });
  const asked = inner.askPermission(worker, { tool: 'Bash', input: { command: 'git push origin main' }, reason: '', canAlways: true, signal: new AbortController().signal }, inbox);
  const tools = inner.hubTools(s, 'codex') as { name: string; confirm?: boolean; handler: (a: object) => Promise<{ content: { text: string }[]; isError?: boolean }> }[];
  const call = async (name: string, args: object = {}) => {
    const r = await tools.find((x) => x.name === name)!.handler(args);
    return { error: !!r.isError, text: r.content[0].text };
  };
  const answer = { id: 1, choice: 'yes', from: 'hub-demo', request: 'Command: git push origin main' };
  assert.equal((await call('answer_confirmation', answer)).error, true, 'off: nothing');
  m.setRemote(s.id, true);
  await settle();
  const listed = (await call('pending_confirmations')).text;
  const lines = listed.split('\n').filter((l) => /^1( ·|[A-Z] =)/.test(l));
  assert.equal(lines[0], '1 · hub-demo · Command: git push origin main');
  const code = lines.find((l) => / = Allow/.test(l))!.split(' ')[0];
  // The master decides alone, or takes the user's "yes" for an answer: refused, with what to show.
  const alone = await call('answer_confirmation', answer);
  assert.equal(alone.error, true);
  assert.match(alone.text, /has not agreed/);
  inner.onEvent(s, s.query, { type: 'assistant', id: 'a1', blocks: [{ type: 'text', text: `Waiting:\n${lines.join('\n')}` }], parent: null });
  inner.onEvent(s, s.query, { type: 'remotePrompt', id: 'u1', blocks: [{ type: 'text', text: 'yes go' }] });
  assert.equal((await call('answer_confirmation', answer)).error, true);
  assert.equal(worker.pending.size, 1);
  inner.onEvent(s, s.query, { type: 'remotePrompt', id: 'u2', blocks: [{ type: 'text', text: code }] });
  assert.equal((await call('answer_confirmation', { ...answer, choice: 'no' })).error, true, 'the other choice is not what they wrote');
  const done = await call('answer_confirmation', answer);
  assert.equal(done.error, false, done.text);
  assert.equal((await asked).behavior, 'allow');
});

test('an approval of the phone\'s own turn is asked on both sides, even in "Allow everything"', async (t) => {
  const { inner, s } = hub(t);
  await start(inner, s);
  s.mode = 'bypassPermissions';
  const ask = (phone: boolean) => inner.askPermission(s, { tool: 'Bash', input: { command: 'ls' }, reason: '', canAlways: false, signal: new AbortController().signal, ...(phone ? { phone: true } : {}) }, s.inbox);
  assert.equal((await ask(false)).behavior, 'allow');
  void ask(true);
  assert.equal(s.pending.size, 1);
});
