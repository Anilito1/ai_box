import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KEEP_RETRY_MS, MASTER_RESTART_DELAY_MS } from '../shared/remote';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { TOGETHER_MS } from './outsideEnd';
import { SessionManager } from './sessions';

// The master kept reachable from the phone: its Remote Control comes back with each of its processes, unless the user
// turned it off or its account cannot have it; a master process that ends on its own starts again, within a budget.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const URL = 'https://claude.ai/code/session_01MASTER';

function hub(opts: { provider?: 'claude-code' | 'api-key'; keep?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-reach-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.masterRemote, false, 'off by default');
  cfg.workspaces = [work];
  cfg.provider = opts.provider ?? 'claude-code';
  cfg.masterRemote = opts.keep ?? true;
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
  const launches: string[] = [];
  inner.launch = async (s: Internal) => void launches.push(s.id);
  inner.refreshContext = async () => undefined;
  inner.refreshUsage = async () => undefined;
  const s = inner.create('master', 'master', 'maitre', '', work, '', null);
  return { m, inner, s, cfg, launches };
}

/** A new Claude Code process of the master, ready once onReady has run; its Remote Control answers when the test says. */
test('Remote Control is off on a new install, and once for settings saved when it was on by default', () => {
  const at = (saved: object | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-reach-cfg-'));
    if (saved) writeFileSync(join(dir, 'config.json'), JSON.stringify(saved));
    return loadConfig(dir, 'en').masterRemote;
  };
  assert.equal(at(null), false, 'a new install');
  assert.equal(at({ version: 2, masterRemote: true }), false, 'version 2 wrote the old default with every save: off');
  assert.equal(at({ masterRemote: true }), false, 'the first versions too');
  assert.equal(at({ version: 3, masterRemote: true }), true, 'turned on since: kept');
  assert.equal(at({ version: 3, masterRemote: false }), false);
});

async function start(inner: Internal, s: Internal) {
  const calls: { on: boolean; settle: (url: string) => void; fail: (err: Error) => void }[] = [];
  let end: (err?: Error) => void = () => undefined;
  const ended = new Promise<Error | undefined>((r) => (end = r));
  const q = {
    close: () => end(),
    interrupt: async () => undefined,
    context: never,
    totals: never,
    rateLimits: never,
    ready: async () => ({ models: [], commands: [] }),
    remoteControl: (on: boolean) => new Promise<string>((settle, fail) => void calls.push({ on, settle, fail })),
    events: (async function* () {
      const err = await ended;
      if (err) throw err;
    })(),
  };
  s.query = q;
  s.inbox = { close: () => undefined, pause: () => undefined, resume: () => undefined };
  s.status = 'starting';
  await inner.onReady(s, q);
  await tick();
  return { q, calls, end };
}

const notices = (s: Internal) => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => i.text as string);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const claude = { harness: 'claude' } as Internal;

test('kept reachable: asked as soon as the master is ready, said once per start of the app', async () => {
  const { m, inner, s } = hub();
  const { calls } = await start(inner, s);
  assert.deepEqual(calls.map((c) => c.on), [true]);
  calls[0].settle(URL);
  await tick();
  const view = m.snapshot().sessions.find((x) => x.id === 'master')!;
  assert.equal(view.remote?.state, 'on');
  assert.equal(view.remote?.url, URL);
  assert.deepEqual(notices(s).map((n) => n.slice(0, 50)), ['Remote Control is on: the master can be driven fro']);
  // The minute sweep asks nothing more of a Remote Control that is on.
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 1);
  // The next process gets it back without a word.
  inner.relaunch(s);
  const next = await start(inner, s);
  next.calls[0].settle(URL);
  await tick();
  assert.equal(notices(s).filter((n) => /Remote Control is on/.test(n)).length, 1);
});

test('off in the settings, or an account without it: never asked', async () => {
  for (const opts of [{ keep: false }, { provider: 'api-key' as const }]) {
    const { inner, s } = hub(opts);
    const { calls } = await start(inner, s);
    inner.keepReachable();
    assert.equal(calls.length, 0, JSON.stringify(opts));
    assert.equal(s.remote, null);
  }
});

test('a worker is not kept reachable: only the master', async () => {
  const { inner, s } = hub();
  const w = inner.create('w-reach001', 'worker', 'phone', 'A mission', s.cwd, '', null);
  const { calls } = await start(inner, w);
  assert.equal(calls.length, 0);
});

test('a new process of the master (restart, account switch): asked again, the end of the old one not announced', async () => {
  const { inner, s } = hub();
  const first = await start(inner, s);
  first.calls[0].settle(URL);
  await tick();
  inner.relaunch(s);
  assert.ok(!notices(s).some((n) => /ended with the session/.test(n)));
  const second = await start(inner, s);
  assert.deepEqual(second.calls.map((c) => c.on), [true]);
});

test('turned off by hand: left off by the sweep and the next process, back once the setting is turned on again', async () => {
  const { m, inner, s, cfg } = hub();
  const first = await start(inner, s);
  first.calls[0].settle(URL);
  await tick();
  m.setRemote('master', false);
  await tick();
  assert.ok(notices(s).some((n) => /comes back on at the next start of the AI Box/.test(n)));
  first.calls[1].settle('');
  await tick();
  assert.equal(s.remote, null);
  inner.keepReachable();
  inner.relaunch(s);
  const second = await start(inner, s);
  assert.equal(second.calls.length, 0);
  cfg.masterRemote = false;
  m.masterRemoteChanged();
  cfg.masterRemote = true;
  m.masterRemoteChanged();
  await tick();
  assert.deepEqual(second.calls.map((c) => c.on), [true]);
});

test('the setting turned off: the master\'s Remote Control stops now', async () => {
  const { m, inner, s, cfg } = hub();
  const { calls } = await start(inner, s);
  calls[0].settle(URL);
  await tick();
  cfg.masterRemote = false;
  m.masterRemoteChanged();
  await tick();
  assert.deepEqual(calls.map((c) => c.on), [true, false]);
});

test('the setting turned off leaves a Remote Control the user turned on by hand', async () => {
  const { m, inner, s, cfg } = hub({ keep: false });
  const { calls } = await start(inner, s);
  m.setRemote('master', true);
  await tick();
  calls[0].settle(URL);
  await tick();
  cfg.masterRemote = true;
  m.masterRemoteChanged();
  cfg.masterRemote = false;
  m.masterRemoteChanged();
  await tick();
  assert.deepEqual(calls.map((c) => c.on), [true]);
  assert.equal(s.remote?.state, 'on');
});

test('pressed on while the hub\'s own is on its way: still the hub\'s, the setting turned off stops it', async () => {
  const { m, inner, s, cfg } = hub();
  const { calls } = await start(inner, s);
  m.setRemote('master', true);
  calls[0].settle(URL);
  await tick();
  cfg.masterRemote = false;
  m.masterRemoteChanged();
  await tick();
  assert.deepEqual(calls.map((c) => c.on), [true, false]);
});

test('its next process cannot have it (moved off claude.ai): the end is said', async () => {
  const { inner, s, cfg } = hub();
  const { calls } = await start(inner, s);
  calls[0].settle(URL);
  await tick();
  cfg.provider = 'api-key';
  inner.teardown(s);
  assert.ok(notices(s).some((n) => /ended with the session/.test(n)));
});

test('refused: said once, asked again after a wait that grows, never before', async () => {
  const { inner, s } = hub();
  const { calls } = await start(inner, s);
  calls[0].fail(new Error('Remote Control is not enabled for this organization'));
  await tick();
  assert.equal(s.remote, null);
  assert.equal(notices(s).filter((n) => /could not be turned on to keep the master reachable/.test(n)).length, 1);
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 1, 'not before the wait');
  inner.masterRemote.lastTry -= KEEP_RETRY_MS[0];
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 2);
  calls[1].fail(new Error('again'));
  await tick();
  assert.equal(notices(s).filter((n) => /could not be turned on/.test(n)).length, 1, 'said once');
  inner.masterRemote.lastTry -= KEEP_RETRY_MS[0];
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 2, 'the second wait is longer');
});

test('the connection lost while on: asked again by the sweep; forbidden by policy: left off', async () => {
  const { inner, s } = hub();
  const { q, calls } = await start(inner, s);
  calls[0].settle(URL);
  await tick();
  inner.onEvent(s, q, { type: 'remote', state: 'failed', detail: 'server unreachable' });
  assert.equal(s.remote, null);
  inner.masterRemote.lastTry -= KEEP_RETRY_MS[0];
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 2);
  calls[1].settle(URL);
  await tick();
  inner.onEvent(s, q, { type: 'remote', state: 'policy_disabled', detail: 'disabled by your organization' });
  inner.masterRemote.lastTry = 0;
  inner.keepReachable();
  await tick();
  assert.equal(calls.length, 2);
});

test('the master process ends on its own: started again on its conversation, at most 3 times in 10 minutes', async (t) => {
  const { inner, s, launches } = hub();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.after(() => t.mock.timers.reset());
  for (let i = 0; i < 4; i++) {
    const { q, end } = await start(inner, s);
    const done = inner.consume(s, q, () => false, claude);
    end(new Error('Claude Code process exited with code 1'));
    await done;
    assert.equal(s.inbox, null);
    t.mock.timers.tick(TOGETHER_MS); // Nothing else ended with it.
    t.mock.timers.tick(MASTER_RESTART_DELAY_MS[i] ?? 600_000);
  }
  assert.deepEqual(launches, ['master', 'master', 'master']);
  assert.ok(notices(s).some((n) => /not restarted by itself any more/.test(n)));
});

test('a restart waiting is replaced by the next one: its wait is never cut short by an older timer', async (t) => {
  const { inner, s, launches } = hub();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.after(() => t.mock.timers.reset());
  let p = await start(inner, s);
  let done = inner.consume(s, p.q, () => false, claude);
  p.end(new Error('crash 1'));
  await done;
  // Started by a message 2 s later, it ends again: the second restart waits its own 30 s.
  t.mock.timers.tick(2_000);
  p = await start(inner, s);
  done = inner.consume(s, p.q, () => false, claude);
  p.end(new Error('crash 2'));
  await done;
  t.mock.timers.tick(MASTER_RESTART_DELAY_MS[0]);
  assert.deepEqual(launches, []);
  t.mock.timers.tick(MASTER_RESTART_DELAY_MS[1]);
  assert.deepEqual(launches, ['master']);
});

test('stopped by the hub, a missing program or the app quitting: not restarted', async (t) => {
  const { m, inner, s, launches } = hub();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.after(() => t.mock.timers.reset());
  let p = await start(inner, s);
  let done = inner.consume(s, p.q, () => false, claude);
  m.stop('master');
  await done;
  p = await start(inner, s);
  done = inner.consume(s, p.q, () => true, claude);
  p.end(new Error('spawn claude ENOENT'));
  await done;
  p = await start(inner, s);
  done = inner.consume(s, p.q, () => false, claude);
  inner.quitting = true;
  p.end(new Error('killed'));
  await done;
  t.mock.timers.tick(600_000);
  assert.deepEqual(launches, []);
});
