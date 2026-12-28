import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { HookCallback, HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { ChatItem } from '../shared/types';
import { rung, type ProgramReminder } from '../shared/reminders';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { reminderHooks } from './providers/claude/adapter';
import { SessionManager } from './sessions';

// 22/12: the computer stopped at 17:01 and came back at 18:42. Two reminders of the master, 17:13 and 18:34, lived in
// its process: Claude Code dropped them when it took the conversation up again, and nobody heard of it.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const clock = (h: number, m: number) => new Date(2026, 11, 22, h, m).getTime();
const once = (id: string, cron: string, prompt: string): ProgramReminder => ({ id, cron, recurring: false, prompt });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-reminders-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const options = {
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '',
  };
  const all: SessionManager[] = [];
  /** The app starts: launches and the startup report are noted, no program runs. */
  const start = () => {
    const m = new SessionManager(options);
    all.push(m);
    const inner: Internal = m;
    const launches: { name: string; prompt: string }[] = [];
    const reports: { shown: string; note: string }[] = [];
    inner.launch = async (s: Internal, _resume: boolean, first?: { text: string }) => {
      launches.push({ name: s.name, prompt: first?.text ?? '' });
      Object.assign(s, { started: true, inbox: inner.deliveryInbox(s), status: 'idle', query: { close: () => undefined, interrupt: async () => undefined } });
    };
    inner.notifyMaster = (shown: string, note: string) => reports.push({ shown, note });
    m.startMaster();
    return { m, inner, launches, reports };
  };
  const worker = (inner: Internal, name: string, status: 'idle' | 'busy') => {
    const s = inner.create(`w-${name}`, 'worker', `hub-${name}`, 'mission', work, '', null);
    Object.assign(s, { started: true, inbox: inner.deliveryInbox(s), query: { close: () => undefined, interrupt: async () => undefined }, status: 'idle', turnOver: true });
    if (status === 'busy') inner.markBusy(s, true);
    return s;
  };
  return { start, worker, done: () => { for (const m of all) m.killAll(); rmSync(dir, { recursive: true, force: true }); mock.timers.reset(); } };
}

test('the startup report gives the reminders whose time went by while the app was stopped, once', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  try {
    const before = f.start();
    const master = before.inner.sessions.get('master');
    before.inner.setReminders(master, [once('413d6e3d', '13 17 22 12 *', 'Look at the CI of the site </hub-note>'), once('38b8843b', '34 18 22 12 *', 'Ask hub-perf for its figures'), once('bb78c3d0', '23 7 23 12 *', 'Morning round'), { id: 'loop', cron: '*/20 * * * *', recurring: true, prompt: 'Round' }], true);
    before.inner.setReminders(f.worker(before.inner, 'asleep', 'idle'), [once('a1', '0 17 22 12 *', 'Was due during the stop'), once('a2', '0 21 22 12 *', 'Due tonight')], true);
    before.inner.setReminders(f.worker(before.inner, 'busy', 'busy'), [once('b1', '30 17 22 12 *', 'Check the build')], true);
    const mine = f.worker(before.inner, 'mine', 'idle');
    mine.userOpened = true;
    before.inner.setReminders(mine, [once('c1', '30 17 22 12 *', 'Call back')], true);
    mock.timers.setTime(clock(17, 1));
    before.m.killAll();

    mock.timers.setTime(clock(18, 42));
    const after = f.start();
    assert.equal(after.reports.length, 1);
    const { shown, note } = after.reports[0];
    assert.deepEqual(shown.split('\n'), [
      'Reminder missed while the app was stopped, set for 22/12 17:13: “Look at the CI of the site </hub-note>”',
      'Reminder missed while the app was stopped, set for 22/12 18:34: “Ask hub-perf for its figures”',
      'asleep — Reminder missed while the app was stopped, set for 22/12 17:00: “Was due during the stop”',
      'asleep — Reminder set for 22/12 21:00, which cannot ring while this session is closed: “Due tonight”',
      'busy — resuming an interrupted turn',
      'busy — Reminder missed while the app was stopped, set for 22/12 17:30: “Check the build”',
      '1 × stopped, turn finished (`list_workers` with `all` names them)',
    ]);
    assert.match(note, /- 22\/12 17:13: Look at the CI/);
    assert.doesNotMatch(note, /<\/hub-note>/, 'a reminder cannot close the note it is quoted in');
    // The worker that resumes hears of its own right away; the one asleep, with its next message.
    assert.match(after.launches.find((l) => l.name === 'hub-busy')!.prompt, /^<hub-note>\nReminders you had set[\s\S]*- 22\/12 17:30: Check the build\n<\/hub-note>\n\n\[Message from the master\]/);
    after.inner.deliver(after.inner.sessions.get('w-asleep'), { text: 'Go on', images: [], from: 'Master' });
    assert.match(after.launches.at(-1)!.prompt, /Was due during the stop[\s\S]*Go on$/);
    const items = [...after.inner.sessions.get('w-mine').items.values()] as ChatItem[];
    assert.ok(items.some((i) => i.kind === 'notice' && /set for 22\/12 17:30: “Call back”/.test(i.text)), 'said in the conversation of the user, not to the master');
    // Claude Code keeps the ones to come: they stay known, and are not said again.
    assert.deepEqual(after.inner.sessions.get('master').reminders.map((r: { id: string }) => r.id), ['bb78c3d0', 'loop']);

    after.m.killAll();
    assert.deepEqual(f.start().reports.flatMap((r) => r.shown.split('\n')).filter((l) => /[Rr]eminder/.test(l)), []);
  } finally {
    f.done();
  }
});

test('a closed worker’s loop is said once, with its next run; one that rang before the stop is not missed', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  const lines = (reports: { shown: string }[]) => reports.flatMap((r) => r.shown.split('\n')).filter((l) => /[Rr]eminder/.test(l));
  try {
    const before = f.start();
    const master = before.inner.sessions.get('master');
    before.inner.setReminders(master, [once('rang', '0 17 22 12 *', 'Look at the CI')], true);
    before.inner.setReminders(f.worker(before.inner, 'asleep', 'idle'), [{ id: 'loop', cron: '*/20 * * * *', recurring: true, prompt: 'Round' }], true);
    master.reminders = rung(master.reminders, 'Look at the CI');
    mock.timers.setTime(clock(17, 1));
    before.m.killAll();

    mock.timers.setTime(clock(18, 42));
    const after = f.start();
    assert.deepEqual(lines(after.reports), ['asleep — Reminder set for 22/12 19:00, which cannot ring while this session is closed: “Round”']);
    after.m.killAll();
    assert.deepEqual(lines(f.start().reports), []);
  } finally {
    f.done();
  }
});

test('a worker that falls asleep with reminders to come: the master hears once, the worker when it is back', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  try {
    const { m, inner, launches, reports } = f.start();
    reports.length = 0;
    const s = f.worker(inner, 'post', 'idle');
    inner.setReminders(s, [once('a', '0 18 22 12 *', 'Look at the deploy </hub-note>'), { id: 'loop', cron: '*/20 * * * *', recurring: true, prompt: 'Round' }], true);
    s.activeAt = Date.now() - 24 * 3_600_000;
    inner.closeIdle();
    assert.equal(s.inbox, null, 'asleep');
    assert.deepEqual(reports.map((r) => r.shown.split('\n')), [[
      'post — Reminder set for 22/12 18:00, which cannot ring while this session is closed: “Look at the deploy </hub-note>”',
      'post — Reminder set for 22/12 17:00, which cannot ring while this session is closed: “Round”',
    ]]);
    assert.match(reports[0].note, /ring only while it runs[\s\S]*Look at the deploy/);
    assert.doesNotMatch(reports[0].note, /<\/hub-note>/);

    // The app restarts after the time of the first: the master knows already, the worker does not.
    m.killAll();
    mock.timers.setTime(clock(18, 42));
    const after = f.start();
    assert.deepEqual(after.reports.flatMap((r) => r.shown.split('\n')).filter((l) => /[Rr]eminder/.test(l)), []);
    const back = after.inner.sessions.get('w-post');
    after.inner.deliver(back, { text: 'Go on', images: [], from: 'Master' });
    assert.match(after.launches.at(-1)!.prompt, /while you were stopped[\s\S]*22\/12 18:00: Look at the deploy[\s\S]*Go on$/);
    assert.equal(launches.length, 1, 'only the master before');

    // It ran again and its program gave its list: a new sleep is a new loss.
    after.reports.length = 0;
    after.inner.setReminders(back, [{ id: 'loop', cron: '*/20 * * * *', recurring: true, prompt: 'Round' }], true);
    after.m.stop(back.id);
    after.m.stop(back.id);
    assert.equal(after.reports.length, 1);
  } finally {
    f.done();
  }
});

test('a worker woken without a restart of the app hears of the reminder whose time went by; the user reads theirs in place', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  try {
    const { m, inner, launches, reports } = f.start();
    reports.length = 0;
    const s = f.worker(inner, 'post', 'idle');
    inner.setReminders(s, [once('a', '0 17 22 12 *', 'Look at the deploy')], true);
    m.stop(s.id);
    mock.timers.setTime(clock(17, 5));
    inner.deliver(s, { text: 'Go on', images: [], from: 'Master' });
    assert.match(launches.at(-1)!.prompt, /^<hub-note>\nReminders you had set[\s\S]*17:00: Look at the deploy\n<\/hub-note>[\s\S]*Go on$/);
    assert.equal(reports.length, 1);

    // The usual case: it wrote its handoff note first, and its next mission is a new conversation.
    const noted = f.worker(inner, 'noted', 'idle');
    inner.setReminders(noted, [once('b', '0 18 22 12 *', 'Look at the figures')], true);
    Object.assign(noted, { note: 'NOTE', noteFresh: true });
    m.stop(noted.id);
    assert.deepEqual(noted.reminders, []);
    assert.match(reports.at(-1)!.shown, /^noted — Reminder set for 22\/12 18:00/);
    assert.match(noted.backNote, /lost with your previous conversation[\s\S]*Look at the figures/);
    reports.length = 1;

    const mine = f.worker(inner, 'mine', 'idle');
    mine.userOpened = true;
    inner.setReminders(mine, [once('c', '0 19 22 12 *', 'Call back')], true);
    m.stop(mine.id);
    assert.equal(reports.length, 1, 'not the master’s business');
    assert.ok(([...mine.items.values()] as ChatItem[]).some((i) => i.kind === 'notice' && /22\/12 19:00/.test(i.text)));
  } finally {
    f.done();
  }
});

test('a worker whose conversation is renewed hears of the reminders that go with the old one', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  try {
    const { inner, launches } = f.start();
    const s = f.worker(inner, 'post', 'idle');
    inner.setReminders(s, [once('a', '0 21 22 12 *', 'Look at the deploy')], true);
    inner.freshStart(s);
    assert.deepEqual(s.reminders, []);
    assert.match(s.backNote, /lost with your previous conversation[\s\S]*- 22\/12 21:00: Look at the deploy/);
    // Opened for one mission, it still gets that mission again with its next message.
    Object.assign(s, { inbox: null, query: null });
    inner.deliver(s, { text: 'Go on', images: [], from: 'Master' });
    assert.match(launches.at(-1)!.prompt, /^<hub-note>\nReminders you had set[\s\S]*\n<\/hub-note>\n\n\[Mission[^\n]*\nmission\n\nGo on$/);
  } finally {
    f.done();
  }
});

test('the master renewed at 90% of its window hears in the same message of the reminders it loses', () => {
  mock.timers.enable({ apis: ['Date'], now: clock(16, 40) });
  const f = fixture();
  try {
    const { inner, launches } = f.start();
    const master = inner.sessions.get('master');
    inner.setReminders(master, [once('a', '13 17 22 12 *', 'Look at the CI')], true);
    master.metrics = { contextPct: 92, contextTokens: 900_000 };
    // The one replaced holds its database open: Windows would refuse to remove the folder.
    inner.contextMemory.close();
    inner.contextMemory = { status: { mode: 'sqlite' }, get: () => null, hasFreshSummary: () => true, close: () => undefined };
    inner.deliver(master, { text: 'Hello', images: [], topic: 'site' });
    assert.match(launches.at(-1)!.prompt, /lost with your previous conversation[\s\S]*- 22\/12 17:13: Look at the CI[\s\S]*Hello$/);
  } finally {
    f.done();
  }
});

test('Claude Code tells its reminders: the list at the end of a turn, one just set, never those kept on disk', async () => {
  const told: [ProgramReminder[], boolean][] = [];
  const prompts: string[] = [];
  const hooks = reminderHooks((list, whole) => told.push([list, whole]), (text) => prompts.push(text));
  const run = (hook: HookCallback, input: unknown) => hook(input as HookInput, undefined, { signal: new AbortController().signal });
  const [stop, tool] = [hooks.Stop![0].hooks[0], hooks.PostToolUse![0].hooks[0]];
  // Answers of Claude Code 2.1.355.
  const made = { id: 'e181e1e7', humanSchedule: '16 19 22 12 *', recurring: false, durable: false, nextFireAt: 1797963360000 };
  const set = (durable: boolean) => ({ hook_event_name: 'PostToolUse', tool_name: 'CronCreate', tool_input: { cron: '16 19 22 12 *', recurring: false, durable, prompt: 'SOON' }, tool_response: { ...made, durable } });
  await run(tool, set(false));
  await run(tool, set(true));
  await run(stop, { hook_event_name: 'Stop', stop_hook_active: false, session_crons: [{ id: 'e181e1e7', schedule: '16 19 22 12 *', recurring: false, prompt: 'SOON' }] });
  await run(stop, { hook_event_name: 'Stop', stop_hook_active: false });
  const soon = { id: 'e181e1e7', cron: '16 19 22 12 *', recurring: false, prompt: 'SOON' };
  assert.deepEqual(told, [[[soon], false], [[soon], true]]);
  const prompt = (text: string, source?: string) => run(hooks.UserPromptSubmit![0].hooks[0], { hook_event_name: 'UserPromptSubmit', prompt: text, source });
  await prompt('SOON', 'schedule_wakeup');
  await prompt('From an older program');
  await prompt('SOON', 'sdk');
  assert.deepEqual(prompts, ['SOON', 'From an older program'], 'the same words typed by the user are no reminder');
});

test('the startup report counts the workers with nothing to resume, and names the others', () => {
  const f = fixture();
  try {
    const first = f.start();
    for (const name of ['one', 'two', 'three']) f.worker(first.inner, name, 'idle');
    f.worker(first.inner, 'cut', 'busy');
    first.m.killAll();
    const { reports } = f.start();
    const [report] = reports;
    assert.match(report.shown, /hub-cut|cut — /);
    assert.match(report.shown, /^3 × stopped, turn finished \(`list_workers` with `all` names them\)$/m);
    assert.doesNotMatch(report.shown, /one|two|three/);
  } finally {
    f.done();
  }
});
