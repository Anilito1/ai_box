import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// The screen says who decided a worker's model and effort, and one click drops what the user picked by hand.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

/** The hubs a test opened: all closed before a folder goes, two of them can share one. */
const hubs: SessionManager[] = [];

function hub(t: TestContext, dir = mkdtempSync(join(tmpdir(), 'hub-decided-'))) {
  const cfg = loadConfig(dir, 'en');
  Object.assign(cfg.worker, { model: 'sonnet', effort: 'high' });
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
  const inner = m as Internal;
  inner.launch = async () => undefined;
  hubs.push(m);
  t.after(() => {
    for (const open of hubs.splice(0)) open.killAll();
    return dropFolder(dir);
  });
  const post = (model: string, effort: string) => {
    cfg.team = [{ id: 'p-1', name: 'api', description: '', instructions: '', folders: [dir], model, effort, mode: '', enabled: true, skills: [], ultracode: false } as Internal];
    const s = inner.create('w-1', 'worker', 'hub-api', '', dir, model || cfg.worker.model, effort || cfg.worker.effort);
    return Object.assign(s, { roleId: 'p-1' });
  };
  const by = (id: string) => {
    const v = m.snapshot().sessions.find((s) => s.id === id)!;
    return [v.modelBy, v.effortBy];
  };
  return { dir, cfg, m, inner, post, by };
}

test('an effort picked by hand shows as such, and one click gives the post its own back', (t) => {
  const { m, post, by } = hub(t);
  const s = post('opus', 'xhigh');
  assert.deepEqual(by('w-1'), ['post', 'post']);
  m.setEffort('w-1', 'low');
  assert.deepEqual(by('w-1'), ['post', 'user']);
  m.resetChoice('w-1');
  assert.deepEqual([...by('w-1'), s.fixedModel, s.fixedEffort], ['post', 'post', 'opus', 'xhigh']);
});

test('without a post setting it goes back to the master’s pick, else to the settings', (t) => {
  const { m, post, by } = hub(t);
  const s = post('', '');
  assert.deepEqual(by('w-1'), ['setting', 'setting']);
  Object.assign(s, { askedModel: 'opus', fixedModel: 'opus' });
  assert.deepEqual(by('w-1'), ['master', 'setting']);
  m.setModel('w-1', 'haiku');
  m.setEffort('w-1', 'low');
  m.resetChoice('w-1');
  assert.deepEqual([...by('w-1'), s.fixedModel, s.fixedEffort], ['master', 'setting', 'opus', 'high']);
});

test('an extra instance goes back to the master’s pick before its post’s setting', (t) => {
  const { dir, m, inner, post, by } = hub(t);
  post('opus', 'xhigh');
  const s = Object.assign(inner.create('w-2', 'worker', 'hub-api-login', '', dir, 'sonnet', 'high'), { instanceOf: 'p-1', askedModel: 'sonnet', askedEffort: 'high' });
  m.setModel('w-2', 'haiku');
  assert.deepEqual(by('w-2'), ['user', 'master']);
  m.resetChoice('w-2');
  assert.deepEqual([...by('w-2'), s.fixedModel], ['master', 'master', 'sonnet']);
});

test('a running worker takes it at once; with nothing set, it restarts once its turn is over', (t) => {
  const { cfg, m, inner, post } = hub(t);
  const s = post('opus', '');
  const said: string[] = [];
  s.query = { setModel: async (v: string) => void said.push(v), setEffort: async (v: string) => void said.push(v), close: () => undefined };
  s.runAccount = inner.accountOf(s);
  inner.refreshContext = async () => undefined;
  m.setModel('w-1', 'haiku');
  m.setEffort('w-1', 'low');
  said.length = 0;
  m.resetChoice('w-1');
  assert.deepEqual(said, ['opus', 'high']);

  cfg.worker.effort = '';
  const again: unknown[] = [];
  inner.relaunch = (...a: unknown[]) => again.push(a[1]);
  m.setEffort('w-1', 'low');
  inner.settled = () => false;
  m.resetChoice('w-1');
  assert.deepEqual([again.length, s.choicePending, s.fixedEffort], [0, true, null], 'at work: not cut');
  inner.settled = () => true;
  s.activeAt = 0;
  inner.switchIfDone(s, s.query);
  assert.deepEqual([again, s.choicePending], [['notice.choiceRestarted'], false]);
  s.query = null;
});

test('a worker raised above its post says so, for what was raised only', (t) => {
  const { post, by } = hub(t);
  Object.assign(post('opus', 'high'), { raised: true, fixedEffort: 'xhigh' });
  assert.deepEqual(by('w-1'), ['post', 'raised']);
});

test('the raise of a failed delivery ends with its mission, for what the post leaves in Auto too', async (t) => {
  const { inner, post, by } = hub(t);
  const s = Object.assign(post('opus', ''), { started: true, status: 'exited', raised: true, fixedEffort: 'xhigh' });
  inner.deliver = () => undefined;
  await inner.messageWorker({ name: 'api', message: 'Another job' });
  assert.deepEqual([...by('w-1'), s.fixedModel, s.fixedEffort, s.raised], ['post', 'setting', 'opus', 'high', false]);
  // Raised again, then the master names an effort for the rest of the same mission: that one is its pick.
  Object.assign(s, { raised: true, fixedEffort: 'max', owesReport: true });
  await inner.messageWorker({ name: 'api', message: 'Go on', effort: 'medium' });
  assert.deepEqual([...by('w-1'), s.fixedEffort], ['post', 'master', 'medium']);
});

test('a setting that the post’s account cannot run leaves its usual model', (t) => {
  const { cfg, inner, post } = hub(t);
  const s = post('', '');
  cfg.worker.model = 'gpt-5-codex';
  inner.followSettings(s, inner.accountOf(s));
  assert.equal(s.fixedModel, '');
});

test('a post in Auto wakes on the workers’ settings of now; a pick of the user or the master stays', (t) => {
  const { cfg, inner, post } = hub(t);
  const s = post('', '');
  Object.assign(cfg.worker, { model: 'haiku', effort: 'low' });
  inner.followSettings(s, inner.accountOf(s));
  assert.deepEqual([s.fixedModel, s.fixedEffort], ['haiku', 'low']);
  Object.assign(s, { askedModel: 'opus', fixedModel: 'opus', userEffort: true, fixedEffort: 'max' });
  Object.assign(cfg.worker, { model: 'sonnet', effort: 'high' });
  inner.followSettings(s, inner.accountOf(s));
  assert.deepEqual([s.fixedModel, s.fixedEffort], ['opus', 'max']);
});

test('sessions saved before this: a model that is not the settings’ is kept as the master’s pick', (t) => {
  const first = hub(t);
  first.inner.create('w-1', 'worker', 'hub-y', 'Fix', first.dir, 'sonnet', 'high');
  first.inner.create('w-2', 'worker', 'hub-x', 'Fix', first.dir, 'opus', 'high');
  first.inner.create('w-3', 'worker', 'hub-z', '', first.dir, 'opus', 'high'); // A post never given a mission.
  first.m.killAll();
  const file = first.inner.stateFile as string;
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const s of state.sessions) {
    delete s.askedModel;
    delete s.askedEffort;
  }
  writeFileSync(file, JSON.stringify(state));
  writeFileSync(join(first.dir, 'config.json'), JSON.stringify({ worker: { model: 'sonnet', effort: 'high' } }));
  const { inner } = hub(t, first.dir);
  const of = (id: string) => inner.sessions.get(id);
  assert.deepEqual([of('w-2').askedModel, of('w-2').askedEffort], ['opus', null]);
  assert.deepEqual([of('w-1').askedModel, of('w-1').askedEffort], ['', null]);
  assert.equal(of('w-3').askedModel, '');
});

test('a model that is the account’s own is said as such, not as the post’s setting', (t) => {
  const { post, by } = hub(t);
  const s = post('opus', 'high');
  s.fixedModel = ''; // Moved to an account that does not have it.
  assert.deepEqual(by('w-1'), ['account', 'post']);
  Object.assign(s, { fixedModel: 'opus', home: '', fallbackModel: 'sonnet' });
  assert.deepEqual(by('w-1'), ['account', 'post']);
});

test('a post in Auto on another program is given no Claude model', (t) => {
  const { cfg, inner, post } = hub(t);
  const s = post('', '');
  cfg.worker.model = 'opus';
  cfg.accounts.push({ id: 'a-codex', name: 'Codex', kind: 'codex' } as Internal);
  s.fixedModel = '';
  inner.followSettings(s, 'a-codex');
  assert.equal(s.fixedModel, '');
});
