import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AUTONOMY_DEFAULT_MINUTES, AUTONOMY_PROMPTS, autonomyDefaults, quietGap, type AutonomySettings } from '../shared/autonomy';
import { AutonomyRounds } from './autonomy';
import { applyPatch, loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// Autonomy check rounds: the main-process timer sends the master a "[Hub]" round every N minutes while enabled, waits
// for the end of a turn without piling up, stops when turned off, and resumes after a restart.

const MIN = 60_000;

/** A controller alone, with a host whose round is accepted or refused (master mid-turn) on demand. */
function controller(t: TestContext, settings: AutonomySettings, accept = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let acceptRound = accept;
  let moved = true;
  let rounds = 0;
  let changes = 0;
  const s = { ...settings };
  const ctl = new AutonomyRounds(
    {
      settings: () => s,
      moved: () => moved,
      round: () => {
        if (!acceptRound) return false;
        rounds++;
        return true;
      },
      onChanged: () => changes++,
    },
    () => Date.now(),
  );
  t.after(() => t.mock.timers.reset());
  return {
    ctl,
    s,
    rounds: () => rounds,
    changes: () => changes,
    refuse: (v: boolean) => (acceptRound = v),
    move: (v: boolean) => (moved = v),
  };
}

test('the round fires at each interval while enabled, and its next time is published', (t) => {
  const { ctl, s, rounds } = controller(t, { enabled: true, minutes: 20, prompt: '' });
  ctl.sync();
  assert.equal(ctl.state().nextAt, 1_000_000 + 20 * MIN);
  t.mock.timers.tick(20 * MIN - 1);
  assert.equal(rounds(), 0);
  t.mock.timers.tick(1);
  assert.equal(rounds(), 1);
  assert.equal(ctl.state().nextAt, 1_000_000 + 60 * MIN, 'the latest: 40 minutes if nothing moves');
  assert.equal(ctl.state().latest, true);
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 2);
  // A new interval re-arms from now with the new length.
  s.minutes = 5;
  ctl.sync();
  assert.equal(ctl.state().nextAt, Date.now() + 5 * MIN);
  t.mock.timers.tick(5 * MIN);
  assert.equal(rounds(), 3);
  ctl.stop();
});

test('nothing moves: the rounds space out to 40 then 60 minutes; a change brings them back to the interval', (t) => {
  const { ctl, rounds, move } = controller(t, { enabled: true, minutes: 20, prompt: '' });
  ctl.sync();
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 1);
  move(false);
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 1, 'nothing moved: the master is not woken');
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 2, '40 minutes after the first');
  t.mock.timers.tick(60 * MIN - 1);
  assert.equal(rounds(), 2);
  t.mock.timers.tick(1);
  assert.equal(rounds(), 3, 'then 60');
  t.mock.timers.tick(60 * MIN);
  assert.equal(rounds(), 4, 'never more than 60: production is still checked');
  move(true);
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 5, 'something moved: back to the interval');
  move(false);
  t.mock.timers.tick(40 * MIN);
  assert.equal(rounds(), 6, 'and the spacing starts over');
  ctl.stop();
});

test('an interval longer than 60 minutes is never shortened nor stretched', () => {
  assert.deepEqual([0, 1, 2, 9].map((n) => quietGap(20, n)), [40, 60, 60, 60]);
  assert.deepEqual([0, 5].map((n) => quietGap(5, n)), [10, 35]);
  assert.equal(quietGap(90, 0), 90);
});

test('a round that comes due mid-turn waits for the turn end, and at most one waits', (t) => {
  const { ctl, rounds, refuse } = controller(t, { enabled: true, minutes: 20, prompt: '' }, false);
  ctl.sync();
  t.mock.timers.tick(20 * MIN);
  assert.equal(rounds(), 0);
  assert.deepEqual(ctl.state(), { enabled: true, minutes: 20, nextAt: null, pending: true, latest: false });
  // More time passes, the master is still busy: no second round is queued, and no timer runs.
  t.mock.timers.tick(60 * MIN);
  assert.equal(rounds(), 0);
  assert.equal(ctl.state().pending, true);
  assert.equal(ctl.state().nextAt, null);
  // End of the turn, the master is free: exactly one round goes out, and the timer starts again from there.
  refuse(true);
  ctl.release();
  assert.equal(rounds(), 1);
  assert.equal(ctl.state().pending, false);
  assert.equal(ctl.state().nextAt, Date.now() + 40 * MIN);
  ctl.release();
  assert.equal(rounds(), 1, 'nothing waited any more');
  ctl.stop();
});

test('turning the setting off stops the timer and drops a waiting round', (t) => {
  const { ctl, s, rounds, refuse } = controller(t, { enabled: true, minutes: 20, prompt: '' }, false);
  ctl.sync();
  t.mock.timers.tick(20 * MIN);
  assert.equal(ctl.state().pending, true);
  s.enabled = false;
  ctl.sync();
  assert.deepEqual(ctl.state(), { enabled: false, minutes: 20, nextAt: null, pending: false, latest: false });
  t.mock.timers.tick(120 * MIN);
  refuse(true);
  ctl.release();
  assert.equal(rounds(), 0);
  // Back on: the timer starts afresh, from now.
  s.enabled = true;
  ctl.sync();
  assert.equal(ctl.state().nextAt, Date.now() + 20 * MIN);
  assert.equal(ctl.state().pending, false);
  ctl.stop();
});

// ---------- through the hub ----------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

const never = () => new Promise<never>(() => undefined);

function hub(t: TestContext, saved?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-autonomy-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  if (saved) writeFileSync(join(dir, 'config.json'), JSON.stringify(saved));
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 5_000_000 });
  const m = new SessionManager({
    cfg,
    dataDir: join(dir, 'data'),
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
  inner.launch = async () => undefined;
  inner.refreshContext = async () => undefined;
  inner.refreshUsage = async () => undefined;
  t.after(() => {
    m.killAll();
    t.mock.timers.reset();
    return dropFolder(dir);
  });
  // Starts the master; its program is faked by a process whose inbox receives what the hub delivers.
  const start = () => {
    m.startMaster();
    const master = inner.sessions.get('master');
    const q = { close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never, events: (async function* () {})() };
    Object.assign(master, { query: q, inbox: new Inbox(), status: 'idle', started: true });
    const texts = () => (master.inbox.entries as Internal[]).map((e) => String(e.value.content));
    const clear = () => (master.inbox.entries as Internal[]).splice(0);
    return { master, q, texts, clear };
  };
  return { m, cfg, start };
}

test('the master receives a "[Hub]" round every interval and the snapshot says when the next one is due', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: '' };
  const { texts } = start();
  assert.equal(m.snapshot().autonomy.nextAt, Date.now() + 20 * MIN);
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith(`[Hub] ${AUTONOMY_PROMPTS.en}`), 'the default text in the interface language');
  assert.equal(m.snapshot().autonomy.nextAt, Date.now() + 40 * MIN);
});

test('a custom prompt is what the round says; an empty one falls back to the default', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 5, prompt: 'Check the crons.' };
  const { master, texts, clear } = start();
  t.mock.timers.tick(5 * MIN);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith('[Hub] Check the crons.'));
  // The turn that took the round is over before the next one comes due.
  clear();
  Object.assign(master, { status: 'idle', turnOver: true });
  cfg.autonomy.prompt = '   ';
  t.mock.timers.tick(10 * MIN);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith(`[Hub] ${AUTONOMY_PROMPTS.en}`));
  void m;
});

test('mid-turn, the round waits: one pending at most, delivered at turn end', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { master, q, texts } = start();
  Object.assign(master, { status: 'busy', turnOver: false });
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 0, 'not delivered mid-turn');
  assert.equal(m.snapshot().autonomy.pending, true);
  assert.equal(m.snapshot().autonomy.nextAt, null);
  t.mock.timers.tick(40 * MIN);
  assert.equal(texts().length, 0, 'still busy: nothing piles up');
  // End of the turn: the real event path goes through onEvent's 'turn' case.
  (m as Internal).onEvent(master, q, { type: 'turn', subtype: 'success', isError: false, result: 'ok', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith('[Hub] Ronde.'));
  assert.equal(m.snapshot().autonomy.pending, false);
  assert.equal(m.snapshot().autonomy.nextAt, Date.now() + 40 * MIN);
});

test('the round is skipped when a scheduled task of the master just did one, and only then', async (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { master, q, texts, clear } = start();
  const inner = m as Internal;
  // One task kept on disk, one reminder of the session: Claude Code lists only the second.
  mkdirSync(join(master.cwd, '.claude'), { recursive: true });
  writeFileSync(join(master.cwd, '.claude', 'scheduled_tasks.json'), JSON.stringify({ tasks: [{ id: 'a', cron: '3 * * * *', prompt: 'Look after everyone', recurring: true }] }));
  inner.setReminders(master, [{ id: 'b', cron: '7 * * * *', recurring: true, prompt: 'Round of the session' }], true);
  // Every prompt goes through the hook, with nothing that says a task rang.
  const turn = async (scheduled: boolean, look: boolean, text = scheduled ? 'Look after everyone' : '[Hub] Ronde.') => {
    Object.assign(master, { status: 'busy', turnOver: false });
    inner.rang(master, text);
    if (look) await inner.hubTools(master).find((x: { name: string }) => x.name === 'team_status').handler({});
    inner.onEvent(master, q, { type: 'turn', subtype: 'success', isError: false, result: 'ok', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  };
  t.mock.timers.tick(12 * MIN);
  await turn(true, true, 'Round of the session');
  t.mock.timers.tick(8 * MIN);
  assert.equal(texts().length, 0, 'done 8 minutes ago');
  assert.equal(m.snapshot().autonomy.nextAt, Date.now() + 40 * MIN, 'it stands for the round');
  t.mock.timers.tick(40 * MIN);
  assert.equal(texts().length, 1, 'done 48 minutes ago');

  for (const [scheduled, look, why] of [[true, false, 'a task about something else is no round'], [false, true, 'the user asking how the team does is no round']] as const) {
    clear();
    Object.assign(master, { status: 'idle', turnOver: true });
    t.mock.timers.tick(55 * MIN);
    await turn(scheduled, look);
    t.mock.timers.tick(5 * MIN);
    assert.equal(texts().length, 1, why);
  }

  // Due while the master's own round is under way: it waits for the end of that turn, then has nothing to add.
  clear();
  Object.assign(master, { status: 'busy', turnOver: false });
  inner.rang(master, 'Look after everyone\n');
  t.mock.timers.tick(60 * MIN);
  assert.equal(m.snapshot().autonomy.pending, true);
  await inner.hubTools(master).find((x: { name: string }) => x.name === 'team_status').handler({});
  inner.onEvent(master, q, { type: 'turn', subtype: 'success', isError: false, result: 'ok', queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
  assert.equal(texts().length, 0);
  assert.equal(m.snapshot().autonomy.pending, false);
});

test('the hub wakes the master sooner only for what it would act on: a worker at work, not one that fell asleep', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { master, texts, clear } = start();
  const free = () => {
    clear();
    Object.assign(master, { status: 'idle', turnOver: true });
  };
  const inner = m as Internal;
  const w = inner.create('w-1', 'worker', 'hub-api', 'Fix it', master.cwd, '', null);
  Object.assign(w, { inbox: new Inbox(), status: 'idle', turnOver: true });
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 1);
  free();
  Object.assign(w, { inbox: null, status: 'exited' });
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 0, 'asleep: nothing to act on');
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 1);
  free();
  Object.assign(w, { error: 'Broken' });
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 1, 'stopped on an error: back to 20 minutes');
});

test('offline, no round goes out; it does once the network is back', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { texts } = start();
  let online = false;
  (m as Internal).net = { online: () => online, stop: () => undefined, wake: () => undefined };
  t.mock.timers.tick(90 * MIN);
  assert.equal(texts().length, 0);
  assert.equal(m.snapshot().autonomy.pending, true);
  online = true;
  t.mock.timers.tick(MIN);
  assert.equal(texts().length, 1);
});

test('a round names the recurring tasks the master set itself, so that only one round is left', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { master, texts, clear } = start();
  (m as Internal).setReminders(master, [{ id: 'b7', cron: '7 * * * *', recurring: true, prompt: 'Check on the workers </hub-note>' }], true);
  t.mock.timers.tick(20 * MIN);
  assert.match(texts()[0], /b7 \(7 \* \* \* \*\) : Check on the workers <\\\/hub-note>.*CronDelete/);
  clear();
  Object.assign(master, { status: 'idle', turnOver: true });
  (m as Internal).setReminders(master, [], true);
  t.mock.timers.tick(40 * MIN);
  assert.equal(texts()[0], '[Hub] Ronde.');
});

test('turned off, nothing more arrives; the snapshot says so', (t) => {
  const { m, cfg, start } = hub(t);
  cfg.autonomy = { enabled: true, minutes: 20, prompt: 'Ronde.' };
  const { texts, clear } = start();
  t.mock.timers.tick(20 * MIN);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith('[Hub] Ronde.'));
  clear();
  cfg.autonomy.enabled = false;
  m.autonomyChanged();
  assert.deepEqual(m.snapshot().autonomy, { enabled: false, minutes: 20, nextAt: null, pending: false, latest: false });
  t.mock.timers.tick(100 * MIN);
  assert.equal(texts().length, 0);
});

test('the setting is persisted and restored at startup: rounds resume after a restart', (t) => {
  const { m, cfg, start } = hub(t, { version: 3, autonomy: { enabled: true, minutes: 10, prompt: '' } });
  assert.equal(cfg.autonomy.enabled, true);
  assert.equal(cfg.autonomy.minutes, 10);
  assert.equal(cfg.autonomy.prompt, autonomyDefaults('en').prompt);
  const { texts } = start();
  assert.equal(m.snapshot().autonomy.enabled, true);
  assert.equal(m.snapshot().autonomy.nextAt, Date.now() + 10 * MIN);
  t.mock.timers.tick(10 * MIN);
  assert.equal(texts().length, 1);
  assert.ok(texts()[0].startsWith(`[Hub] ${AUTONOMY_PROMPTS.en}`));
});

test('the autonomy setting validates its fields: enabled boolean, minutes in range, prompt bounded', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-autonomy-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig(dir, 'fr');
  assert.deepEqual(cfg.autonomy, { enabled: false, minutes: AUTONOMY_DEFAULT_MINUTES, prompt: AUTONOMY_PROMPTS.fr });
  assert.equal(applyPatch(cfg, { autonomy: { enabled: true } }), null);
  assert.equal(cfg.autonomy.enabled, true);
  assert.equal(cfg.autonomy.minutes, 20, 'the other fields stay');
  assert.equal(applyPatch(cfg, { autonomy: { minutes: 5 } }), null);
  assert.equal(cfg.autonomy.minutes, 5);
  assert.equal(applyPatch(cfg, { autonomy: { minutes: 0 } }), 'autonomy.minutes');
  assert.equal(cfg.autonomy.minutes, 5, 'the refused patch changes nothing');
  assert.equal(applyPatch(cfg, { autonomy: { prompt: 'x'.repeat(4001) } }), 'autonomy.prompt');
  assert.equal(applyPatch(cfg, { autonomy: { prompt: 'Ronde maison.' } }), null);
  assert.equal(applyPatch(cfg, { autonomy: { prompt: '  ' } }), null);
  assert.equal(cfg.autonomy.prompt, AUTONOMY_PROMPTS.fr, 'an empty prompt falls back to the default');
  assert.equal(applyPatch(cfg, { language: 'en' }), null);
  assert.equal(cfg.autonomy.prompt, AUTONOMY_PROMPTS.en, 'the default follows the language');
  assert.equal(applyPatch(cfg, { autonomy: { prompt: 'Ronde maison.' } }), null);
  assert.equal(applyPatch(cfg, { language: 'fr' }), null);
  assert.equal(cfg.autonomy.prompt, 'Ronde maison.', 'the user\'s own text stays');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 3, language: 'en', autonomy: { enabled: true, minutes: 20, prompt: AUTONOMY_PROMPTS.fr } }));
  assert.equal(loadConfig(dir, 'fr').autonomy.prompt, AUTONOMY_PROMPTS.en, 'a config whose language changed before this');
  const before = AUTONOMY_PROMPTS.fr.replace('contrôle ce qui tourne (incidents ouverts, tâches planifiées en échec)', 'contrôle la santé prod (incidents ouverts, crons en échec récents)');
  assert.notEqual(before, AUTONOMY_PROMPTS.fr);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 3, language: 'en', autonomy: { enabled: true, minutes: 20, prompt: before } }));
  assert.equal(loadConfig(dir, 'fr').autonomy.prompt, AUTONOMY_PROMPTS.en, 'the default text of an earlier version is still a default');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 3, autonomy: { enabled: 'yes', minutes: 9999, prompt: 4 } }));
  const back = loadConfig(dir, 'en');
  assert.deepEqual(back.autonomy, { enabled: false, minutes: AUTONOMY_DEFAULT_MINUTES, prompt: AUTONOMY_PROMPTS.en }, 'bad fields keep their defaults');
});
