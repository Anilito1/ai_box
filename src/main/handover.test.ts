import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { ChatItem, TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { checkoutsOf, namedPaths } from './handoverGit';
import type { McpHub } from './mcpHub';
import { codexAdapter } from './providers/codex/adapter';
import { claudeAdapter } from './providers/claude/adapter';
import type { LaunchSpec, ProviderAdapter } from './providers/types';
import { SessionManager } from './sessions';
import { taggedSender, userTextItem } from './transcript';

// A worker put on another provider (22/12: two Codex workers moved to Anthropic at the 5 h limit) cannot take its
// conversation along: the hub's summary goes with the message that moved it, whatever happens to the app meanwhile.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

const MISSION = 'Write the copy window, worktree <DIR>. Rules: pause, resume, cancel.';
const FOLLOW_UP = 'Keep the KDE interface V3 first, then V2.';
const MOVE = 'The Codex limit is reached: go on right away on Opus.';

/** A program that takes the hub's prompts and answers nothing: what it was given is read in its input. Unless `alive`, it ends at once. */
function silence(adapter: ProviderAdapter, launches: { harness: string; spec: LaunchSpec }[], alive: boolean) {
  const never = () => new Promise<never>(() => undefined);
  const was = { start: adapter.start, hasConversation: adapter.hasConversation, history: adapter.history, defaultMode: adapter.defaultMode };
  Object.assign(adapter, {
    hasConversation: async () => true, // Whatever the id: only the hub knows the conversation is another program's.
    history: async () => [],
    defaultMode: async () => 'default',
    start: (spec: LaunchSpec) => {
      launches.push({ harness: adapter.harness, spec });
      return { ready: never, close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never, ...(alive ? { events: { [Symbol.asyncIterator]: () => ({ next: never }) } } : {}) };
    },
  });
  return () => Object.assign(adapter, was);
}

function repo(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  git('init', '-b', 'hub/copy');
  writeFileSync(join(path, 'main.c'), 'int main;');
  git('add', '.');
  git('commit', '-m', 'First clean state');
  writeFileSync(join(path, 'pause.c'), 'int pause;');
  return path;
}

async function hub(alive = false) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-handover-'));
  const desk = join(dir, 'desk'); // No repository, like the Desktop these workers were opened in.
  mkdirSync(desk);
  const tree = repo(dir, 'copy-worktree');
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [desk];
  cfg.accounts = [{ id: 'a-openai01', name: 'ChatGPT', kind: 'codex' } as Internal];
  const options = {
    cfg, dataDir: dir, executable: () => '/bin/true', codexExecutable: () => '/bin/true', geminiExecutable: () => '',
    mcpHub: { register: () => ({ url: '', token: '', dispose: () => undefined }) } as unknown as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  };
  const launches: { harness: string; spec: LaunchSpec }[] = [];
  const restore = [silence(codexAdapter, launches, alive), silence(claudeAdapter, launches, alive)];
  const open = () => {
    const m = new SessionManager(options);
    const inner: Internal = m;
    inner.hubTools = () => [];
    return { m, inner };
  };
  const first = open();
  await first.inner.createRole({ name: 'codex1', description: 'linux', folders: [desk] }, new AbortController().signal);
  const id = (cfg.team.find((r) => r.name === 'codex1') as TeamRole).id;
  const at = async (inner: Internal, n: number) => {
    for (let i = 0; i < 400 && launches.length < n; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(launches.length, n);
    return inner.sessions.get(id);
  };
  const prompts = (s: Internal) => s.deliveries.filter((e: Internal) => e.state === 'queued').map((e: Internal) => String(e.value.content));
  /** Its conversation on Codex: a mission, an instruction, commands in a worktree of its own, a last message. */
  const onCodex = async () => {
    first.inner.setAccount(id, 'a-openai01', false);
    await first.inner.messageWorker({ name: 'hub-codex1', message: MISSION.replace('<DIR>', tree) });
    const s = await at(first.inner, 1);
    first.inner.pushUser(s, { text: `[Message from the master]\n${FOLLOW_UP}`, images: [], from: 'Claude' });
    for (const e of s.deliveries) e.state = 'accepted';
    first.inner.onEvent(s, s.query, { type: 'conversation', id: 'thread-1', mode: 'default', model: 'gpt-6' });
    first.inner.upsert(s, { kind: 'tool', id: 't1', name: 'shell', summary: `cd ${tree} && make`, detail: '', diff: false, result: '', isError: false });
    first.inner.upsert(s, { kind: 'assistant', id: 'a1', text: 'The window opens; pause is not wired yet.', live: false });
    Object.assign(s, { status: 'idle', busySince: null, owesReport: false, turnOver: true });
    return s;
  };
  return { ...first, open, id, tree, launches, at, prompts, onCodex, done: (...all: SessionManager[]) => { for (const m of [first.m, ...all]) m.killAll(); for (const r of restore) r(); rmSync(dir, { recursive: true, force: true }); } };
}

function assertSummary(text: string, tree: string) {
  assert.match(text, /^<hub-handoff>/);
  assert.ok(text.includes(MISSION.replace('<DIR>', tree)), 'the mission');
  assert.ok(text.includes(FOLLOW_UP), 'the instructions received since');
  assert.match(text, /## Your last message\nThe window opens; pause is not wired yet\./);
  assert.match(text, /copy-worktree\n## hub\/copy\n\?\? pause\.c\n[0-9a-f]+ First clean state/);
}

test('message_worker with another provider: the message that moves the worker carries what it was doing', async () => {
  const h = await hub();
  try {
    await h.onCodex();
    const told = await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE, account: 'default' });
    const s = await h.at(h.inner, 2);
    assert.equal(h.launches[1].harness, 'claude');
    assert.equal(h.launches[1].spec.conversation.resume, false);
    const [prompt, ...others] = h.prompts(s);
    assert.equal(others.length, 0);
    assertSummary(prompt, h.tree);
    assert.ok(prompt.endsWith(MOVE));
    assert.equal(taggedSender(prompt)?.text, MOVE, 'read again from the transcript, it shows as the master wrote it');
    assert.equal(prompt.split(MOVE).length, 2, 'the message still queued is not quoted in the summary');
    assert.match(told, /cannot read its conversation[\s\S]*No need to send the mission again/);
    assert.ok([...s.items.values()].some((i: ChatItem) => i.kind === 'notice' && /cannot read the previous conversation/.test(i.text)));
  } finally {
    h.done();
  }
});

test('moved while it sleeps, the app restarted twice, then moved back: nothing it was asked is forgotten', async () => {
  const h = await hub();
  const all: SessionManager[] = [];
  try {
    await h.onCodex();
    h.m.stop(h.id);
    h.inner.setAccount(h.id, 'default', false);
    h.m.killAll();

    const second = h.open();
    all.push(second.m);
    second.m.resume(h.id); // No message waits: the summary goes with the next one.
    let s = await h.at(second.inner, 2);
    assert.deepEqual(h.prompts(s), []);
    second.m.killAll();

    const third = h.open();
    all.push(third.m);
    await third.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    s = await h.at(third.inner, 3);
    const [prompt] = h.prompts(s);
    assert.ok(prompt.includes(MISSION.replace('<DIR>', h.tree)) && prompt.includes(FOLLOW_UP));
    assert.ok(prompt.endsWith(MOVE));

    for (const e of s.deliveries) e.state = 'accepted';
    third.inner.onEvent(s, s.query, { type: 'conversation', id: 'claude-1', mode: 'default', model: 'claude-opus' });
    Object.assign(s, { status: 'idle', busySince: null, owesReport: false, turnOver: true });
    await third.inner.messageWorker({ name: 'hub-codex1', message: 'Codex is open again: back there.', account: 'a-openai01' });
    s = await h.at(third.inner, 4);
    assert.equal(h.launches[3].harness, 'codex');
    const [back] = h.prompts(s);
    for (const asked of [MISSION.replace('<DIR>', h.tree), FOLLOW_UP, MOVE]) assert.ok(back.includes(asked), asked);
  } finally {
    h.done(...all);
  }
});

test('a move between two accounts of the same program keeps the conversation, with no summary', async () => {
  const h = await hub();
  try {
    h.inner.opts.cfg.accounts.push({ id: 'a-openai02', name: 'ChatGPT 2', kind: 'codex' });
    await h.onCodex();
    const told = await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE, account: 'a-openai02' });
    const s = await h.at(h.inner, 2);
    assert.deepEqual(h.launches[1].spec.conversation, { id: 'thread-1', resume: true });
    assert.doesNotMatch(h.prompts(s)[0], /hub-handoff/);
    assert.match(told, /Its conversation goes on/);
  } finally {
    h.done();
  }
});

test('its Codex account signed out then in again, under another id: the conversation is still Codex’s, and goes on', async () => {
  const h = await hub();
  try {
    await h.onCodex();
    h.m.stop(h.id);
    h.inner.opts.cfg.accounts = [{ id: 'a-openai02', name: 'ChatGPT', kind: 'codex' }];
    await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE, account: 'a-openai02' });
    await h.at(h.inner, 2);
    assert.deepEqual(h.launches[1].spec.conversation, { id: 'thread-1', resume: true });
  } finally {
    h.done();
  }
});

test('its Codex account removed: Claude takes over with the summary, which names the account it was on', async () => {
  const h = await hub();
  try {
    await h.onCodex();
    h.m.stop(h.id);
    h.inner.opts.cfg.accounts = [];
    h.inner.setAccount(h.id, 'default', false);
    await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    const [prompt] = h.prompts(await h.at(h.inner, 2));
    assert.equal(h.launches[1].harness, 'claude');
    assertSummary(prompt, h.tree);
    assert.match(prompt, /after “ChatGPT”/);
  } finally {
    h.done();
  }
});

test('a slash command first after the move stays a command: the summary goes with the message after it', async () => {
  const h = await hub();
  try {
    await h.onCodex();
    h.m.stop(h.id);
    h.inner.setAccount(h.id, 'default', false);
    h.m.send(h.id, '/review');
    const s = await h.at(h.inner, 2);
    assert.deepEqual(h.prompts(s), ['/review']);
    await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    const [command, prompt] = h.prompts(s);
    assert.equal(command, '/review');
    assertSummary(prompt, h.tree);
  } finally {
    h.done();
  }
});

test('the new program never started and the app restarted: the summary waits for the next message, the dropped one does not come back', async () => {
  const h = await hub();
  const all: SessionManager[] = [];
  try {
    await h.onCodex();
    await h.inner.messageWorker({ name: 'hub-codex1', message: 'Delete the old branch.', account: 'default' });
    await h.at(h.inner, 2);
    h.m.killAll();

    const next = h.open();
    all.push(next.m);
    next.inner.launch = async () => undefined;
    next.inner.notifyMaster = () => undefined;
    next.inner.resumeOnStart.set(h.id, 'failed');
    next.m.startMaster();
    delete next.inner.launch;
    const s = next.inner.sessions.get(h.id);
    assert.equal(s.queued, 0);
    await next.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    await h.at(next.inner, 3);
    const [prompt, ...others] = h.prompts(s);
    assert.equal(others.length, 0);
    assertSummary(prompt, h.tree);
    assert.ok(prompt.endsWith(MOVE));
    assert.ok(!prompt.includes('Delete the old branch'));
  } finally {
    h.done(...all);
  }
});

test('what it had yet to be told is not lost with a move: it comes after the new summary', async () => {
  const h = await hub();
  try {
    const s = await h.onCodex();
    h.m.stop(h.id);
    s.backNote = '<hub-handoff>\nan older summary\n</hub-handoff>\n\n<hub-note>\nReminder missed: 17:13\n</hub-note>';
    h.inner.setAccount(h.id, 'default', false);
    h.m.resume(h.id);
    await h.at(h.inner, 2);
    await h.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    const [prompt] = h.prompts(s);
    assertSummary(prompt, h.tree);
    assert.match(prompt, /You carry on with your work[\s\S]*an older summary[\s\S]*Reminder missed: 17:13/);
  } finally {
    h.done();
  }
});

test('a fallback on a limit gives what it had yet to be told after its own summary, not with a later message', async () => {
  const h = await hub();
  try {
    const s = await h.onCodex();
    s.backNote = '<hub-handoff>\nan older summary\n</hub-handoff>\n\n<hub-note>\nReminder missed: 17:13\n</hub-note>';
    s.fallbackPending = { step: { account: 'default', model: '' }, signal: { kind: 'quota', resetsAt: null } };
    await h.inner.runFallback(s, s.query);
    const [prompt] = h.prompts(await h.at(h.inner, 2));
    assert.match(prompt, /^<hub-handoff>\nYou are taking over[\s\S]*an older summary[\s\S]*Reminder missed: 17:13/);
    assert.equal(s.backNote, '');
  } finally {
    h.done();
  }
});

test('its mission sent a second time and dropped at a restart: the first one is still what it was asked', async () => {
  const h = await hub();
  try {
    const s = await h.onCodex();
    h.inner.pushUser(s, { text: `[Message from the master]\n${FOLLOW_UP}`, images: [], from: 'Claude' });
    h.inner.pushUser(s, { text: '[Message from the master]\nOnly this once', images: [], from: 'Claude' });
    h.inner.dropWaiting(s);
    assert.deepEqual(s.orders.map((o: { text: string }) => o.text), [MISSION.replace('<DIR>', h.tree), FOLLOW_UP]);
  } finally {
    h.done();
  }
});

test('/clear while messages wait: they stay part of what the session was asked, the rest is forgotten', async () => {
  const h = await hub();
  try {
    const s = await h.onCodex();
    h.inner.pushUser(s, { text: 'Port the settings page', images: [] });
    h.m.clear(h.id, true);
    assert.deepEqual(s.orders.map((o: { text: string }) => o.text), ['Port the settings page']);
  } finally {
    h.done();
  }
});

test('/clear while the session is away on another account: back home, it does not find the emptied conversation again', async () => {
  const h = await hub(true);
  try {
    const s = await h.onCodex();
    const before = s.sessionId;
    s.fallbackPending = { step: { account: 'default', model: '' }, signal: { kind: 'quota', resetsAt: null } };
    await h.inner.runFallback(s, s.query);
    await h.at(h.inner, 2);
    h.m.clear(h.id, true);
    await h.at(h.inner, 3);
    await h.inner.goHome(s);
    await h.at(h.inner, 4);
    assert.equal(h.launches[3].harness, 'codex');
    assert.notEqual(s.sessionId, before);
    assert.equal(h.launches[3].spec.conversation.resume, false);
    assert.doesNotMatch(s.backNote, /with your earlier conversation/);
  } finally {
    h.done();
  }
});

test('the files a summary quotes are not those of the message it goes with', () => {
  const file = '[Attached file: /home/me/quote.pdf]';
  const text = (prompt: string) => userTextItem([{ type: 'text', text: prompt }], 'u1');
  assert.deepEqual(text(`Read it\n${file}`)?.kind === 'user' && (text(`Read it\n${file}`) as Internal).files?.length, 1);
  assert.equal((text(`<hub-handoff>\n1. Message (user):\nRead it\n${file}\n</hub-handoff>\n\nGo on`) as Internal).files, undefined);
});

test('a path on a drive that no longer answers ends the search instead of holding the session', async () => {
  const asked: string[] = [];
  const [app, nas] = [resolve('/srv/app'), resolve('/mnt/nas')];
  const there = (path: string) => {
    asked.push(path);
    return path.startsWith(nas) ? new Promise<boolean>(() => undefined) : Promise.resolve(path === join(app, '.git'));
  };
  assert.deepEqual(await checkoutsOf(['/srv/app/src', '/mnt/nas/a', '/mnt/nas/b', '/srv/app'], there, 20), [app]);
  assert.equal(asked.filter((p) => p.startsWith(nas)).length, 1);
});

test('the paths its commands name: absolute or from home, most named first, not the relative ones nor the URLs', () => {
  const tool = (summary: string): ChatItem => ({ kind: 'tool', id: summary, name: 'Bash', summary, detail: '', diff: false, result: '', isError: false });
  const paths = namedPaths([tool('cd /srv/app && cat src/main.ts https://example.com/a/b'), tool('git -C /srv/app status'), tool('ls ~/dotfiles')]);
  assert.equal(paths[0], '/srv/app');
  assert.equal(paths.length, 2);
  assert.equal(paths[1], `${homedir()}/dotfiles`);
  // The short name Windows gives a long folder name.
  assert.deepEqual(namedPaths([tool('cd C:\\Users\\RUNNER~1\\copy && make')]), ['C:\\Users\\RUNNER~1\\copy']);
});

test('moved again before it read the first summary: the reminders lost then, and its own note, still reach it', async () => {
  const h = await hub();
  const all: SessionManager[] = [];
  try {
    const s = await h.onCodex();
    h.m.stop(h.id);
    s.note = 'Never touch the KDE theme.';
    s.reminders = [{ id: 'r', cron: '0 21 22 12 *', recurring: false, prompt: 'Look at the deploy', at: new Date(2026, 11, 22, 21).getTime() }];
    h.inner.setAccount(h.id, 'default', false);
    h.m.send(h.id, '/review');
    await h.at(h.inner, 2);
    for (const e of s.deliveries) e.state = 'accepted';
    h.inner.onEvent(s, s.query, { type: 'conversation', id: s.sessionId, mode: 'default', model: 'opus' });
    h.m.stop(h.id);
    h.m.killAll();

    const next = h.open();
    all.push(next.m);
    next.inner.setAccount(h.id, 'a-openai01', false);
    await next.inner.messageWorker({ name: 'hub-codex1', message: MOVE });
    const [prompt] = h.prompts(await h.at(next.inner, 3));
    assert.equal(h.launches[2].harness, 'codex');
    assert.match(prompt, /on “ChatGPT”, after “Anthropic \(Claude\)”[\s\S]*## Your last message\nThe window opens; pause is not wired yet\./);
    assert.match(prompt, /- 22\/12 21:00: Look at the deploy/);
    assert.match(prompt, /Never touch the KDE theme/);
  } finally {
    h.done(...all);
  }
});
