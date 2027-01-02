import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isTriageMission } from '../shared/triage';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { claudeAdapter } from './providers/claude/adapter';
import type { LaunchSpec } from './providers/types';
import { PurgeService } from './purge';
import { activityFacts } from './purgeIndex';
import type { TriageLaunch } from './purgeTriage';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';
import { triageMission } from './triagePrompt';

// The worker that sorts ephemeral files, as the hub launches it: what it may do, on which model, and how it ends.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

const TOOLS = ['triage_items', 'triage_verdicts'];

function hub(t: TestContext, set: (cfg: ReturnType<typeof loadConfig>) => void = () => undefined) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hub-tri-')));
  const repo = join(dir, 'shop');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [dir];
  set(cfg);
  // A program that takes the hub's prompts and answers nothing.
  const launches: LaunchSpec[] = [];
  const never = () => new Promise<never>(() => undefined);
  const was = { start: claudeAdapter.start, hasConversation: claudeAdapter.hasConversation, history: claudeAdapter.history, defaultMode: claudeAdapter.defaultMode };
  Object.assign(claudeAdapter, {
    hasConversation: async () => false,
    history: async () => [],
    defaultMode: async () => 'default',
    start: (spec: LaunchSpec) => {
      launches.push(spec);
      return { ready: never, close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never, events: { [Symbol.asyncIterator]: () => ({ next: never }) } };
    },
  });
  const ended: [string, string][] = [];
  const m = new SessionManager({
    cfg, dataDir: dir, executable: () => process.execPath, codexExecutable: () => '', geminiExecutable: () => '',
    mcpHub: { register: () => ({ url: '', token: '', dispose: () => undefined }) } as unknown as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
    triage: {
      tools: (run: string) => TOOLS.map((name) => ({ name, description: run, shape: {}, handler: async () => ({ content: [] }) })),
      ended: (run: string, error: string) => void ended.push([run, error]),
    },
  } as never);
  t.after(() => {
    m.killAll();
    Object.assign(claudeAdapter, was);
    return dropFolder(dir);
  });
  const inner: Internal = m;
  const job = (over: Partial<TriageLaunch> = {}): TriageLaunch => ({ run: 'run-1', target: 'shop', cwd: repo, dirs: [join(dir, 'copy')], label: 'shop', mission: triageMission({ trees: false, total: 2, pages: 1 }, 'en'), ...over });
  const launched = async (n: number) => {
    for (let i = 0; i < 400 && launches.length < n; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(launches.length, n);
    return launches[n - 1];
  };
  const start = (over: Partial<TriageLaunch> = {}) => {
    const r = m.startTriage(job(over));
    assert.ok('id' in r, JSON.stringify(r));
    return inner.sessions.get(r.id);
  };
  return { m, inner, dir, repo, ended, launched, start, job };
}

test('it is launched to look only: no tool that writes or runs, no message to the others, on the best model at high', async (t) => {
  const { inner, repo, dir, launched, start } = hub(t);
  const s = start();
  const spec = await launched(1);
  assert.deepEqual([spec.readOnly, spec.observer, spec.lookOnly, spec.chrome], [true, true, [repo, join(dir, 'copy')], false], 'it reads in the folders to sort, and nowhere else');
  assert.deepEqual([spec.model, spec.effort], ['opus', 'high']);
  assert.deepEqual([spec.cwd, spec.extraDirs.includes(join(dir, 'copy'))], [repo, true]);
  assert.match(spec.instructions, /# Sorting mode/);
  assert.deepEqual(spec.tools.map((x) => x.name).sort(), ['list_workers', ...TOOLS]);
  assert.deepEqual([s.owesReport, s.closeWhenDone], [false, true], 'the verdicts are its report; it closes once done');
  const prompt = s.deliveries.map((e: Internal) => String(e.value.content)).join('\n');
  assert.ok(isTriageMission(prompt), 'the scan will know this conversation for what it is');
  // The others keep their own tools and prompts.
  const w = inner.create('w-1', 'worker', 'hub-w', 'TASK', repo, '', null);
  assert.ok(!inner.hubTools(w).some((x: { name: string }) => TOOLS.includes(x.name)));
});

test('its model and effort stay within what the user allows the workers', async (t) => {
  const { launched, start } = hub(t, (cfg) => Object.assign(cfg, { workerMaxEffort: 'medium', workerModels: ['sonnet', 'haiku'] }));
  start();
  const spec = await launched(1);
  assert.deepEqual([spec.model, spec.effort], ['sonnet', 'medium']);
});

const CODEX = { id: 'a-codex', kind: 'codex', name: 'Codex', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: true };

test('it only starts on Claude Code, the one program whose every call is checked', async (t) => {
  const { m, inner, launched, start, job } = hub(t, (cfg) => void (cfg.accounts as Internal[]).push(CODEX));
  assert.equal(m.canTriage(), true);
  const s = start();
  await launched(1);
  // Moved to another program since, by a limit or by hand: it stops there.
  m.stop(s.id);
  s.accountId = CODEX.id;
  await inner.launch(s, false, { text: 'Go on.', images: [], from: 'user' });
  assert.match(s.error, /Claude Code/);
  assert.equal(s.inbox, null);
  await launched(1);
  inner.opts.cfg.workerAccount = CODEX.id;
  assert.equal(m.canTriage(), false);
  assert.deepEqual(m.startTriage(job()), { error: 'claudeOnly' });
});

test('at the workers limit it does not start, and says so', (t) => {
  const { m, inner, repo, job } = hub(t, (cfg) => void (cfg.parallel = { ...cfg.parallel, maxWorkers: 1 }));
  Object.assign(inner.create('w-1', 'worker', 'hub-w', 'TASK', repo, '', null), { inbox: { close: () => undefined }, status: 'busy' });
  const r = m.startTriage(job());
  assert.ok('error' in r && /limit|1/.test(r.error), JSON.stringify(r));
});

test('the end of its turn ends the sorting; a turn that failed leaves that to the end of its program', async (t) => {
  const { inner, ended, launched, start } = hub(t);
  const s = start();
  await launched(1);
  const turn = (isError: boolean) => ({ type: 'turn', subtype: 'success', isError, result: isError ? 'overloaded' : 'Done.', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  inner.onEvent(s, s.query, turn(true));
  assert.deepEqual(ended, []);
  inner.onEvent(s, s.query, turn(false));
  assert.deepEqual(ended, [['run-1', '']]);
});

test('it is no reason to keep the copies it sorts, nor a session whose files are still of use', async (t) => {
  const { m, inner, dir, repo, launched, start } = hub(t);
  const s = start();
  await launched(1);
  const copy = { path: join(repo, '..', 'shop-old'), repo, branch: 'hub/old' };
  s.activeAt = Date.now();
  assert.equal(m.treeHold(copy as never), null);
  assert.deepEqual(m.openSessions(), []);
  assert.deepEqual(m.sessionFolders(), []);
  const w = inner.create('w-1', 'worker', 'hub-w', 'TASK', repo, '', null);
  Object.assign(w, { inbox: { close: () => undefined }, status: 'busy' });
  assert.equal(m.treeHold(copy as never), 'repoBusy', 'a worker at work there still is');
  assert.deepEqual(m.openSessions().map((x) => x.name), ['hub-w']);
  // Asleep, its program closed: a message wakes it up in the same scratch. So do those its removed worktree left.
  const left = join(dir, 'left');
  Object.assign(w, { inbox: null, status: 'idle', scratch: null, busySince: null, tree: { path: join(dir, 'gone'), repo, branch: 'hub/w', state: 'removed', scratch: [left] } });
  // All that came to its own folders since it is there may be of use to it, those of its worktree included.
  const folders = [repo, join(dir, 'gone')].map((d) => ({ dir: d, since: w.createdAt }));
  assert.deepEqual(m.openSessions(), [{ name: 'hub-w', conversations: [w.sessionId], scratch: [join(repo, '.aibox', 'scratch', 'hub-w'), left], cwd: repo, busySince: null, folders }]);
});

/** A render of the project above, written now, and who holds it back: the hub's sessions and journal, as the app puts them together. */
async function withRender(t: TestContext) {
  const h = hub(t);
  const purge: PurgeService = new PurgeService({
    dataDir: join(h.dir, 'data'),
    index: { all: async () => activityFacts(purge.activityRecords()), counts: () => ({ claude: 0, codex: 0, gemini: 0, activity: 0 }) },
    trash: async () => assert.fail('nothing goes'), known: () => [{ root: h.repo, source: 'repo' }], broad: () => [h.dir], busyScratch: () => h.m.busyScratch(),
    git: (cwd, args) => new Promise((ok, ko) => execFile('git', ['-C', cwd, ...args], { windowsHide: true }, (err, out) => (err ? ko(err) : ok(out)))),
    now: () => Date.now() + 60 * MIN, systemDirs: [join(h.dir, 'system')],
  });
  h.inner.opts.onActivity = (r: never) => purge.recordActivity(r);
  mkdirSync(join(h.repo, 'out', 'frames'), { recursive: true });
  writeFileSync(join(h.repo, 'out', 'frames', 'f_001.png'), 'SYNTHETIC');
  purge.projects();
  const { scanId } = await purge.scan(h.repo);
  const holders = async () => {
    const look = await purge.look(scanId, h.m.openSessions(), true);
    const [file] = look?.files ?? [];
    assert.equal(file?.rel, 'out/frames/f_001.png');
    return file.alive ? file.sessions : [];
  };
  const program = { close: () => undefined };
  /** An hour ago, a turn of ten minutes that leaves a task running: the render comes fifty minutes after its last message. */
  const turnWithTask = (make: () => Internal) => {
    const began = Date.now() - 60 * MIN;
    t.mock.timers.enable({ apis: ['Date'], now: began });
    const s = make();
    Object.assign(s, { query: program, busySince: began, status: 'busy' });
    h.inner.onEvent(s, program, { type: 'background', tasks: ['node render.mjs'] });
    t.mock.timers.setTime(began + 10 * MIN);
    h.inner.wentIdle(s);
    t.mock.timers.reset();
    return s;
  };
  const taskOver = (s: Internal) => h.inner.onEvent(s, program, { type: 'background', tasks: [] });
  return { ...h, holders, turnWithTask, taskOver };
}
const MIN = 60_000;

test('what a background task writes once the turn is over is held, while it runs and after: for a worker', async (t) => {
  const { inner, repo, holders, turnWithTask, taskOver } = await withRender(t);
  assert.deepEqual(await holders(), [], 'nobody in the list was there');
  const w = turnWithTask(() => inner.create('w-1', 'worker', 'hub-w', 'TASK', repo, '', null));
  assert.deepEqual(await holders(), ['hub-w']);
  taskOver(w);
  assert.deepEqual(await holders(), ['hub-w']);
});

test('and for the master, whose folder holds every project: its tasks and its services count, not its mere presence', async (t) => {
  const { inner, dir, holders, turnWithTask, taskOver } = await withRender(t);
  const master = inner.create('master', 'master', 'hub-maitre', '', dir, '', null);
  master.createdAt = Date.now() - 24 * 60 * MIN;
  assert.deepEqual(await holders(), [], 'at rest since the day before');
  const since = turnWithTask(() => master).tasksSince;
  assert.ok(since < Date.now() - 50 * MIN);
  assert.deepEqual(await holders(), ['hub-maitre']);
  taskOver(master);
  assert.equal(master.tasksSince, null);
  assert.deepEqual(await holders(), ['hub-maitre'], 'in the journal once it is over');
});

test('a service holds back what comes to its folder while it runs, whoever asked for it; then it is work of its owner', async (t) => {
  const { inner, dir, repo, holders } = await withRender(t);
  inner.create('master', 'master', 'hub-maitre', '', dir, '', null);
  const service = (owner: string) => ({ id: 's-1', name: 'render', owner, cwd: repo, kind: 'job', state: 'running', createdAt: Date.now() - 60 * MIN, startedAt: Date.now() - 50 * MIN });
  const { active } = inner.services;
  inner.services.active = () => [service('hub-gone')];
  assert.deepEqual(await holders(), ['hub-gone']);
  inner.services.active = active;
  inner.serviceEnded({ ...service('hub-gone'), state: 'ended', end: { why: 'stopped', code: 0, at: Date.now() } }, '');
  assert.deepEqual(await holders(), [], 'its owner is closed');
  inner.serviceEnded({ ...service('hub-maitre'), state: 'ended', end: { why: 'stopped', code: 0, at: Date.now() } }, '');
  assert.deepEqual(await holders(), ['hub-maitre']);
});

test('a new pass on the same files takes the place of the one before in the list', async (t) => {
  const { m, inner, launched, start } = hub(t);
  const first = start();
  await launched(1);
  m.stop(first.id);
  const second = start({ run: 'run-2' });
  start({ run: 'run-3', target: 'trees', label: 'copies' });
  const left = [...inner.sessions.values()].filter((s: Internal) => s.triageOf).map((s: Internal) => s.triageOf.run);
  assert.deepEqual(left, ['run-2', 'run-3']);
  assert.ok(second.name.startsWith('hub-tri-shop'), second.name);
});
