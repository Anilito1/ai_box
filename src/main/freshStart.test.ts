import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Metrics, TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';

// A permanent worker that worked writes its handoff note when it falls asleep; its next mission starts a fresh
// conversation with that note. Woken after its prompt cache expired, it starts afresh with a note the hub writes.

interface Fake {
  sessionId: string;
  started: boolean;
  status: string;
  background: string[];
  owesReport: boolean;
  activeAt: number;
  metrics: Metrics | null;
  note: string;
  noteFresh: boolean;
  handoff: boolean;
  query: unknown;
  inbox: Inbox<{ content: unknown }> | null;
}
interface Inner {
  sessions: Map<string, Fake>;
  createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  setContext(s: Fake, tokens: number, size: number): void;
  sleep(s: Fake): boolean;
  askHandoff(s: Fake): boolean;
  onEvent(s: Fake, q: unknown, ev: unknown): void;
  closeIfDone(s: Fake, q: unknown): void;
  deliver(s: Fake, prompt: { text: string; images: never[]; from: string }): void;
  messageWorker(args: { name: string; message: string }): Promise<string>;
}

const HOUR = 3_600_000;
const pending = () => new Promise<never>(() => undefined);

async function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-fresh-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const m = new SessionManager({
    cfg,
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: {} as CostLog,
    capabilities: async () => '',
  });
  const inner = m as unknown as Inner;
  await inner.createRole({ name: 'securite', description: 'security', folders: [work] }, new AbortController().signal);
  const role = cfg.team.find((r) => r.name === 'securite') as TeamRole;
  const s = inner.sessions.get(role.id) as Fake;
  // A conversation running without a program: what is delivered lands in its inbox.
  const run = (conversation: string, first: number, now: number) => {
    const q = { close: () => undefined, interrupt: async () => undefined, context: pending, totals: pending, rateLimits: pending };
    Object.assign(s, { sessionId: conversation, started: true, status: 'idle', owesReport: false, query: q, inbox: new Inbox() });
    inner.setContext(s, first, 1_000_000);
    inner.setContext(s, now, 1_000_000);
    return q;
  };
  const sent = () => (s.inbox?.entries ?? []).filter(entry => entry.state === 'queued').map(entry => String(entry.value.content));
  return { inner, s, run, sent, done: () => (m.killAll(), rmSync(dir, { recursive: true, force: true })) };
}

test('a mission past 20k tokens of work: note at sleep, the next mission in a fresh conversation with it', async () => {
  const { inner, s, run, sent, done } = await hub();
  try {
    const q = run('conv-1', 52_000, 90_000);
    assert.equal(inner.sleep(s), false, 'it writes its note before falling asleep');
    assert.match(sent().at(-1) ?? '', /Mission over: it writes its handoff note[\s\S]*Recent missions[\s\S]*Pending[\s\S]*40 lines at most/);
    const note = '## Recent missions\n- Fixed the CORS allowlist (commit abc123)';
    inner.onEvent(s, q, { type: 'turn', subtype: 'success', isError: false, result: note, queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
    assert.equal(s.note, note);
    s.activeAt = Date.now() - 10_000;
    inner.closeIfDone(s, q);
    assert.equal(s.query, null, 'asleep');
    assert.notEqual(s.sessionId, 'conv-1');
    assert.equal(s.started, false, 'its next launch is a new conversation');

    // The next mission: the hub launches it, here into an inbox, with the note.
    Object.assign(s, { inbox: new Inbox(), status: 'idle' });
    await inner.messageWorker({ name: 'hub-securite', message: 'Audit the webhooks' });
    const first = sent().at(-1) ?? '';
    assert.match(first, /Audit the webhooks/);
    assert.match(first, /<handoff-note>\n## Recent missions\n- Fixed the CORS allowlist/);
  } finally {
    done();
  }
});

test('a short mission (20k tokens of work or less) keeps its conversation', async () => {
  const { inner, s, run, done } = await hub();
  try {
    run('conv-1', 52_000, 72_000);
    assert.equal(inner.sleep(s), true);
    assert.equal(s.sessionId, 'conv-1');
    assert.equal(s.started, true);
  } finally {
    done();
  }
});

test('a worker at work or with background tasks is never asked for its note', async () => {
  const { inner, s, run, done } = await hub();
  try {
    run('conv-1', 52_000, 600_000);
    s.status = 'busy';
    assert.equal(inner.askHandoff(s), false);
    Object.assign(s, { status: 'idle', background: ['npm test'] });
    assert.equal(inner.askHandoff(s), false);
    assert.equal(s.handoff, false);
  } finally {
    done();
  }
});

test('woken after more than an hour, a worker that was not renewed resumes its whole conversation', async () => {
  const { inner, s, run, done } = await hub();
  try {
    run('conv-1', 52_000, 400_000);
    Object.assign(s, { query: null, inbox: null, status: 'exited', note: 'Earlier: the CORS allowlist', activeAt: Date.now() - 2 * HOUR });
    inner.deliver(s, { text: 'Next mission', images: [], from: 'master' });
    assert.equal(s.sessionId, 'conv-1');
    assert.equal(s.started, true);
    assert.equal(s.note, 'Earlier: the CORS allowlist');
  } finally {
    done();
  }
});

test('a one-off worker after real work writes its note too: the next mission starts afresh, not at 90% of the window', async () => {
  const { inner, s, run, sent, done } = await hub();
  try {
    // An ad-hoc worker: no post, no user conversation. 150k of work — far below 90% of 1M, well past 20k.
    Object.assign(s, { roleId: null, userOpened: false });
    const q = run('conv-1', 52_000, 202_000);
    assert.equal(inner.askHandoff(s), true, 'a one-off is asked for its note like a permanent one');
    assert.match(sent().at(-1) ?? '', /handoff note/);
    const note = '## Recent missions\n- One-off work done';
    inner.onEvent(s, q, { type: 'turn', subtype: 'success', isError: false, result: note, queued: 0, contextWindows: {}, usage: { cost: 0, models: {} } });
    assert.equal(s.note, note);
    assert.equal(s.noteFresh, true);
  } finally {
    done();
  }
});

test('a one-off worker that barely worked keeps its conversation', async () => {
  const { inner, s, run, done } = await hub();
  try {
    Object.assign(s, { roleId: null, userOpened: false });
    run('conv-1', 52_000, 60_000);
    assert.equal(inner.askHandoff(s), false);
  } finally {
    done();
  }
});

test('a forgotten background task keeps a worker awake only up to 4 h without a message; a turn under way is never cut', async () => {
  const { inner, s, run, done } = await hub();
  try {
    const q = run('conv-1', 52_000, 90_000);
    // A dev server left running: settled() is false, the usual idle sleep never fires.
    Object.assign(s, { background: ['npm run dev'], activeAt: Date.now() - 3 * 3_600_000 });
    let stopped = false;
    const realStop = (inner as unknown as { stop(id: string): void }).stop;
    (inner as unknown as { stop(id: string): void }).stop = () => void (stopped = true);
    (inner as unknown as { closeIdle(): void }).closeIdle();
    assert.equal(stopped, false, '3 h: still under the guard');
    Object.assign(s, { activeAt: Date.now() - 5 * 3_600_000 });
    (inner as unknown as { closeIdle(): void }).closeIdle();
    assert.equal(stopped, true, '5 h without a message: sleeps anyway');
    // A turn under way is never cut, however old the last message.
    stopped = false;
    Object.assign(s, { query: q, inbox: new Inbox(), status: 'busy', turnOver: false, background: [], activeAt: Date.now() - 10 * 3_600_000 });
    (inner as unknown as { closeIdle(): void }).closeIdle();
    assert.equal(stopped, false);
    (inner as unknown as { stop(id: string): void }).stop = realStop;
  } finally {
    done();
  }
});

test('a permanent worker whose conversation is gone goes on in a new one: its note joins the waiting message, said once', async () => {
  const { inner, s, done } = await hub();
  try {
    const told: string[] = [];
    (inner as unknown as { notifyMaster(shown: string): void }).notifyMaster = (shown) => void told.push(shown);
    const deliveries = (s as unknown as { deliveries: [] }).deliveries;
    const inbox = new Inbox<{ content: unknown }>(deliveries);
    inbox.pause(); // As at a launch: nothing goes before ready().
    inbox.push({ content: 'Check the totals' });
    Object.assign(s, { note: '## Recent missions\n- Fixed the totals', sessionId: 'thread-gone', started: true, status: 'starting', inbox });
    // Codex could not resume it ("no rollout found") and started a new thread: ready() says so.
    const unknown = async () => { throw new Error('unknown'); };
    const q = { ready: async () => ({ models: [], commands: [], conversationLost: true }), close: () => undefined, context: unknown, totals: unknown, rateLimits: unknown };
    s.query = q;
    await (inner as unknown as { onReady(s: Fake, q: unknown): Promise<void> }).onReady(s, q);
    const first = String(inbox.entries[0].value.content);
    assert.match(first, /<handoff-note>\n## Recent missions\n- Fixed the totals[\s\S]*Check the totals$/);
    assert.equal(told.length, 1);
    assert.match(told[0], /lost its previous conversation/);
  } finally {
    done();
  }
});
