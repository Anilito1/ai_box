import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import { addInfo, INFO_LIMITS, infoBlock, lostInfo, lostNotices, savedInfo, withoutInfo, type KeptInfo } from './keptInfo';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// message_worker's `info`: what a worker may ignore is kept by the hub and never opens, cuts or weighs on a turn. A
// `message` always goes at once, with the notes kept until then.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

const hubs: SessionManager[] = [];

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'hub-info-'));
  t.after(() => {
    for (const m of hubs.splice(0)) m.killAll();
    return dropFolder(dir);
  });
  return dir;
}

/** A hub on its folder, without a program: `sent` holds what the workers are given to read. */
function hub(dir: string, team: TeamRole[] = []): { m: SessionManager; inner: Internal; sent: { to: string; text: string; cut?: boolean }[] } {
  const cfg = loadConfig(dir, 'en');
  cfg.team = team;
  const m = new SessionManager({
    cfg,
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined, mission: () => undefined } as unknown as CostLog,
    capabilities: async () => '',
  });
  hubs.push(m);
  const inner = m as Internal;
  const sent: { to: string; text: string; cut?: boolean }[] = [];
  inner.launch = async () => undefined;
  inner.deliver = (s: Internal, p: { text: string; cut?: boolean }) => void sent.push({ to: s.name, text: p.text, ...(p.cut ? { cut: true } : {}) });
  return { m, inner, sent };
}

const query = { close: () => undefined, interrupt: async () => undefined, setModel: async () => undefined, setEffort: async () => undefined, context: () => new Promise<never>(() => undefined) };
const atWork = () => ({ status: 'busy', turnOver: false, query, inbox: new Inbox(), owesReport: true });
const atRest = () => ({ status: 'idle', turnOver: true, query, inbox: new Inbox(), owesReport: false });

function worker(inner: Internal, dir: string, name: string, more: object = {}): Internal {
  return Object.assign(inner.create(`id-${name}`, 'worker', name, 'Fix the login', dir, 'opus', 'high'), { started: true, sessionId: `conv-${name}`, ...more });
}
const master = (inner: Internal, dir: string): Internal => Object.assign(inner.create('master', 'master', 'hub-master', '', dir, 'opus', null), { started: true, sessionId: 'conv-master' });
const shown = (s: Internal): string[] => [...s.items.values()].filter((i) => i.kind === 'peer' && i.info).map((i) => `${i.info}: ${i.text}`);
const post = (dir: string): TeamRole => ({ id: 'post-dev', name: 'dev', description: 'code', folders: [dir], enabled: true, worktree: false }) as unknown as TeamRole;
/** What a session reads of a hub tool it calls; `id`: the call, as Claude Code gives it. */
const answerOf = async (inner: Internal, s: Internal, tool: string, args: object = {}, id?: string): Promise<string> =>
  (await inner.hubTools(s).find((x: Internal) => x.name === tool).handler(args, id ? { _meta: { 'claudecode/toolUseId': id } } : {})).content.map((c: Internal) => c.text ?? '').join('');
/** The frames that say a call of list_workers: the worker's own, or one of its subagents'. */
const ownCall = (id: string) => ({ type: 'assistant', id: `msg-${id}`, error: null, blocks: [{ type: 'tool_use', id, name: 'mcp__hub__list_workers', input: {} }] });
const subagentCall = (id: string) => ({ type: 'agentSteps', parent: 'toolu_task', blocks: [{ type: 'tool_use', id, name: 'mcp__hub__list_workers', input: {} }] });

for (const [state, more] of [
  ['at work', atWork],
  ['at rest', atRest],
  ['closed', () => ({ status: 'exited' })],
] as const) {
  test(`info alone, worker ${state}: kept, nothing is delivered and no turn is opened`, async (t) => {
    const dir = folder(t);
    const { inner, sent } = hub(dir);
    const s = worker(inner, dir, 'hub-login', more());
    const before = [s.status, s.owesReport, s.orders.length, !!s.inbox];
    const answer: string = await inner.messageWorker({ name: 'login', info: 'hub-api started on the forms' });
    assert.deepEqual(sent, []);
    assert.deepEqual([s.status, s.owesReport, s.orders.length, !!s.inbox], before);
    assert.deepEqual(s.keptInfo.map((n: KeptInfo) => n.text), ['hub-api started on the forms']);
    assert.deepEqual(shown(s), ['kept: hub-api started on the forms']);
    assert.match(answer, /^info kept, not delivered: hub-login is not disturbed\. It goes with your next message to it, or when it calls list_workers itself\. 1 note kept for it\./);
    assert.match(answer, /Dropped, and you are told, if it is closed/);
  });
}

test('a message goes at once as it is; info with it comes after, set apart', async (t) => {
  const dir = folder(t);
  const { inner, sent } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  const plain: string = await inner.messageWorker({ name: 'hub-login', message: 'For information: use the new date filter' });
  assert.doesNotMatch(plain, /info|note/);
  const alone = sent[0].text;
  assert.match(alone, /\nFor information: use the new date filter$/, 'never sorted by its words');
  const both: string = await inner.messageWorker({ name: 'hub-login', message: 'Use the new date filter', info: 'hub-api merges first' });
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /\nUse the new date filter\n\n---\n\[For your information: [^\]]+\]\n- [^\n]* · hub-api merges first$/);
  assert.match(both, /info handed over with it/);
  assert.deepEqual(s.keptInfo, []);
  assert.deepEqual(shown(s), [], 'read in the message itself');
});

test('notes pile up in order, dated, and go with the next message, once', async (t) => {
  const dir = folder(t);
  const { inner, sent } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  await inner.messageWorker({ name: 'hub-login', info: 'first' });
  const second: string = await inner.messageWorker({ name: 'hub-login', info: 'second' });
  assert.match(second, /2 notes kept for it/);
  const answer: string = await inner.messageWorker({ name: 'hub-login', message: 'Go on', info: 'third' });
  assert.match(sent[0].text, /\nGo on\n\n---\n\[[^\]]+\]\n- \S[^\n]* · first\n- \S[^\n]* · second\n- \S[^\n]* · third$/);
  assert.match(answer, /2 notes kept until now handed over with it/);
  assert.deepEqual(shown(s), ['given: first', 'given: second']);
  await inner.messageWorker({ name: 'hub-login', message: 'And then' });
  assert.match(sent[1].text, /\nAnd then$/);
});

test('list_workers hands them over too; the end of a mission does not', async (t) => {
  const dir = folder(t);
  const { inner, sent } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  await inner.messageWorker({ name: 'hub-login', info: 'hub-api merges first' });
  Object.assign(s, { status: 'idle', turnOver: true, owesReport: false });
  assert.deepEqual([sent, s.keptInfo.length], [[], 1], 'its turn is over: still kept');
  Object.assign(s, atWork());
  inner.onEvent(s, s.query, ownCall('toolu_1'));
  assert.match(await answerOf(inner, s, 'list_workers', {}, 'toolu_1'), /\n- [^\n]* \(hub-master\) · hub-api merges first$/);
  assert.doesNotMatch(await answerOf(inner, s, 'list_workers', {}, 'toolu_1'), /hub-api merges first/);
  assert.deepEqual(shown(s), ['given: hub-api merges first']);
});

test('the notes are bounded in count and in size: the oldest go, and the answer says so', async (t) => {
  const note = (text: string): KeptInfo => ({ id: text.slice(0, 9), at: 1, from: 'hub-master', text });
  let notes: KeptInfo[] = [];
  for (let i = 0; i < INFO_LIMITS.notes + 2; i++) notes = addInfo(notes, note(`n${i}`)).kept;
  assert.deepEqual([notes.length, notes[0].text], [INFO_LIMITS.notes, 'n2']);
  let big: KeptInfo[] = [];
  for (let i = 0; i < 6; i++) big = addInfo(big, note(`${i}${'x'.repeat(INFO_LIMITS.chars - 1)}`)).kept;
  assert.deepEqual([big.length, big[0].text[0]], [INFO_LIMITS.total / INFO_LIMITS.chars, '2']);

  const dir = folder(t);
  const { inner } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  let answer = '';
  for (let i = 0; i <= INFO_LIMITS.notes; i++) answer = await inner.messageWorker({ name: 'hub-login', info: `state ${i}` });
  assert.equal(s.keptInfo.length, INFO_LIMITS.notes);
  assert.match(answer, /1 note for hub-login, never delivered, is dropped: .*« state 0 »/);
  assert.equal(shown(s)[0], 'dropped: state 0');
  await assert.rejects(inner.messageWorker({ name: 'hub-login', info: 'x'.repeat(INFO_LIMITS.chars + 1) }), /too long to be kept/);
});

test('without a message nor info it is refused; options without a message are said not applied', async (t) => {
  const dir = folder(t);
  const { inner } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  await assert.rejects(inner.messageWorker({ name: 'hub-login', message: ' ', info: ' ' }));
  const answer: string = await inner.messageWorker({ name: 'hub-login', info: 'FYI', interrupt: true, model: 'sonnet' });
  assert.match(answer, /were not applied/);
  assert.deepEqual([s.status, s.fixedModel], ['busy', 'opus']);
});

test('kept notes survive a restart of the hub, in the conversation too', async (t) => {
  const dir = folder(t);
  const first = hub(dir);
  worker(first.inner, dir, 'hub-login', { status: 'exited' });
  await first.inner.messageWorker({ name: 'hub-login', info: 'hub-api merges first' });
  first.m.killAll();
  const { inner, sent } = hub(dir);
  const s = inner.sessions.get('id-hub-login');
  assert.deepEqual(s.keptInfo.map((n: KeptInfo) => n.text), ['hub-api merges first']);
  assert.deepEqual(inner.unreadItems(s).map((i: Internal) => [i.kind, i.info, i.text]), [['peer', 'kept', 'hub-api merges first']]);
  await inner.messageWorker({ name: 'hub-login', message: 'Go on' });
  assert.match(sent[0].text, /hub-api merges first$/);
});

test('a damaged saved note goes alone', () => {
  const ok: KeptInfo = { id: 'info-1', at: 5, from: 'hub-master', text: 'kept' };
  assert.deepEqual(savedInfo([null, 'x', { ...ok, at: 'noon' }, { ...ok, text: 3 }, ok]), [ok]);
  assert.deepEqual(savedInfo(undefined), []);
});

test('a one-off closed on a decision drops its notes and its master is told; asleep for lack of work, it keeps them', async (t) => {
  const dir = folder(t);
  const { m, inner, sent } = hub(dir);
  const boss = master(inner, dir);
  const s = worker(inner, dir, 'hub-login', atRest());
  await inner.messageWorker({ name: 'hub-login', info: 'hub-api merges first' });
  m.stop(s.id, true);
  assert.equal(s.keptInfo.length, 1, 'its conversation goes on with the next message');
  assert.equal(boss.backNote, '');
  Object.assign(s, atRest());
  m.stop(s.id);
  assert.deepEqual([s.keptInfo, shown(s), sent], [[], ['dropped: hub-api merges first'], []]);
  assert.match(boss.backNote, /<hub-note>\n1 note for hub-login, never delivered, is dropped: .*« hub-api merges first »\n<\/hub-note>/);
});

test('removed from the list, or its worktree gone: its notes go and the master is told', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  const boss = master(inner, dir);
  const s = worker(inner, dir, 'hub-login', { status: 'exited' });
  await inner.messageWorker({ name: 'hub-login', info: 'note A' });
  m.remove([s.id]);
  assert.match(boss.backNote, /« note A »/);
  const gone = worker(inner, dir, 'hub-api', { status: 'exited', tree: { state: 'removed', kept: [], branch: 'api' } });
  await assert.rejects(inner.messageWorker({ name: 'hub-api', info: 'note B' }), 'no message reaches it any more');
  assert.deepEqual(gone.keptInfo, []);
});

test('a permanent worker: the notes of its last mission go when a new one starts, those left while it slept go with it', async (t) => {
  const dir = folder(t);
  const { m, inner, sent } = hub(dir, [post(dir)]);
  inner.syncTeam();
  const s = inner.sessions.get('post-dev');
  Object.assign(s, { started: true, sessionId: 'conv-dev', ...atWork() });
  const during: string = await inner.messageWorker({ name: s.name, info: 'about the old mission' });
  assert.match(during, /if it starts a new mission or a new conversation first/);
  Object.assign(s, { owesReport: false });
  m.stop(s.id);
  assert.equal(s.keptInfo.length, 1, 'asleep, not over');
  const asleep: string = await inner.messageWorker({ name: s.name, info: 'left while it slept' });
  assert.match(asleep, /if it starts a new conversation first/);
  assert.doesNotMatch(asleep, /new mission/);
  const answer: string = await inner.messageWorker({ name: s.name, message: 'Build the export' });
  assert.match(sent[0].text, /\nBuild the export\n\n---\n[^\n]+\n- [^\n]* · left while it slept$/);
  assert.match(answer, /1 note kept until now handed over with it/);
  assert.match(answer, /1 note for hub-dev, never delivered, is dropped: .*« about the old mission »/);
  assert.deepEqual(shown(s), ['dropped: about the old mission', 'given: left while it slept']);
});

test('a new conversation drops the notes of the one before, and the master is told', async (t) => {
  const dir = folder(t);
  const { inner } = hub(dir, [post(dir)]);
  const boss = master(inner, dir);
  inner.syncTeam();
  const s = inner.sessions.get('post-dev');
  Object.assign(s, { started: true, sessionId: 'conv-dev', noteFresh: true });
  await inner.messageWorker({ name: s.name, info: 'note A' });
  inner.freshStart(s);
  assert.deepEqual(s.keptInfo, []);
  assert.match(boss.backNote, /« note A »/);
});

test("a lead's note: its member is not disturbed, and the lead is the one told when it is dropped", async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  const boss = master(inner, dir);
  const lead = worker(inner, dir, 'hub-lead', atRest());
  const s = worker(inner, dir, 'hub-login', atRest());
  inner.memberNamed = () => s;
  await inner.messageWorker({ name: 'hub-login', info: 'from the lead' }, lead);
  assert.equal([...s.items.values()].find((i) => i.kind === 'peer').from, 'hub-lead');
  m.stop(s.id);
  assert.match(lead.backNote, /« from the lead »/);
  assert.equal(boss.backNote, '');
});

/** A permanent worker, its lead and the master. */
function trio(dir: string): { m: SessionManager; inner: Internal; sent: { text: string }[]; boss: Internal; lead: Internal; s: Internal } {
  const { m, inner, sent } = hub(dir, [post(dir)]);
  const boss = master(inner, dir);
  const lead = worker(inner, dir, 'hub-lead', atRest());
  inner.syncTeam();
  const s = Object.assign(inner.sessions.get('post-dev'), { started: true, sessionId: 'conv-dev', ...atWork() });
  inner.memberNamed = () => s;
  return { m, inner, sent, boss, lead, s };
}

test("a new mission of the master drops a lead's note: the lead is told, the master reads only of its own", async (t) => {
  const { inner, boss, lead, s } = trio(folder(t));
  await inner.messageWorker({ name: s.name, info: 'from the lead' }, lead);
  await inner.messageWorker({ name: s.name, info: 'from the master' });
  Object.assign(s, { ...atRest() });
  const answer: string = await inner.messageWorker({ name: s.name, message: 'Build the export' });
  assert.match(answer, /1 note for hub-dev, never delivered, is dropped: .*« from the master »/);
  assert.doesNotMatch(answer, /from the lead/);
  assert.match(lead.backNote, /1 note for hub-dev, never delivered, is dropped: .*« from the lead »/);
  assert.doesNotMatch(lead.backNote, /from the master/);
  assert.equal(boss.backNote, '', 'said in the answer');
});

test("a lead's note that pushes out one of the master: the master is told, not the lead", async (t) => {
  const { inner, boss, lead, s } = trio(folder(t));
  for (let i = 0; i < INFO_LIMITS.notes; i++) await inner.messageWorker({ name: s.name, info: `state ${i}` });
  const answer: string = await inner.messageWorker({ name: s.name, info: 'from the lead' }, lead);
  assert.doesNotMatch(answer, /dropped:/);
  assert.match(boss.backNote, /« state 0 »/);
  assert.equal(lead.backNote, '');
});

test("close_worker drops a lead's note: the lead is told, the master's answer names only its own", async (t) => {
  const dir = folder(t);
  for (const state of [atRest(), { status: 'exited' }]) {
    const { inner } = hub(dir);
    const boss = master(inner, dir);
    const lead = worker(inner, dir, 'hub-lead', atRest());
    const s = worker(inner, dir, 'hub-login', state);
    inner.memberNamed = () => s;
    await inner.messageWorker({ name: 'hub-login', info: 'from the lead' }, lead);
    assert.doesNotMatch(await answerOf(inner, boss, 'close_worker', { name: 'hub-login' }), /from the lead/);
    assert.match(lead.backNote, /« from the lead »/);
    assert.equal(boss.backNote, '');
  }
});

test('a subagent that calls list_workers does not take the notes: they wait for the worker itself', async (t) => {
  const dir = folder(t);
  const { inner, sent } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  await inner.messageWorker({ name: 'hub-login', info: 'hub-api merges first' });
  inner.onEvent(s, s.query, subagentCall('toolu_sub'));
  assert.doesNotMatch(await answerOf(inner, s, 'list_workers', {}, 'toolu_sub'), /hub-api merges first/);
  assert.doesNotMatch(await answerOf(inner, s, 'list_workers'), /hub-api merges first/, 'a program that gives no id');
  assert.deepEqual(shown(s), ['kept: hub-api merges first']);
  // The call may be heard a little before the frame that says whose it is.
  setTimeout(() => inner.onEvent(s, s.query, ownCall('toolu_own')), 60);
  assert.match(await answerOf(inner, s, 'list_workers', {}, 'toolu_own'), /hub-api merges first$/);
  await inner.messageWorker({ name: 'hub-login', message: 'Go on' });
  assert.match(sent[0].text, /\nGo on$/, 'given once');
});

test('the master is not told of list_workers for a worker whose program does not say whose call it is', async (t) => {
  const dir = folder(t);
  const { inner } = hub(dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  inner.kindOf = () => 'codex';
  const answer: string = await inner.messageWorker({ name: s.name, info: 'hub-api merges first' });
  assert.match(answer, /It goes with your next message to it\. 1 note kept/);
});

test('an author that starts a new conversation is still told of its dropped notes, and of nothing older', async (t) => {
  const dir = folder(t);
  const { m, inner } = hub(dir);
  const boss = master(inner, dir);
  const lead = worker(inner, dir, 'hub-lead', { ...atRest() });
  const s = worker(inner, dir, 'hub-login', atRest());
  inner.memberNamed = () => s;
  const old = '<hub-note>\nAbout the old conversation\n</hub-note>';
  await inner.messageWorker({ name: 'hub-login', info: 'note of the lead' }, lead);
  await inner.messageWorker({ name: 'hub-login', info: 'note of the master' });
  Object.assign(lead, { backNote: old });
  m.stop(s.id);
  lead.noteFresh = true;
  m.stop(lead.id, true);
  assert.notEqual(lead.sessionId, 'conv-hub-lead', 'asleep with its handoff note: a new conversation');
  assert.match(lead.backNote, /^<hub-note>\n1 note for hub-login, [^\n]*« note of the lead »\n<\/hub-note>$/);
  boss.backNote = `${old}\n\n${boss.backNote}`;
  m.clear('master');
  assert.notEqual(boss.sessionId, 'conv-master');
  assert.match(boss.backNote, /^<hub-note>\n1 note for hub-login, [^\n]*« note of the master »\n<\/hub-note>$/);
});

test('a note of someone else than the one who writes the message says whose it is', async (t) => {
  const { inner, sent, lead, s } = trio(folder(t));
  await inner.messageWorker({ name: s.name, info: 'from the lead' }, lead);
  await inner.messageWorker({ name: s.name, info: 'from the master' });
  await inner.messageWorker({ name: s.name, message: 'Go on' });
  assert.match(sent[0].text, /\n- [^(\n]* \(hub-lead\) · from the lead\n- [^(\n]* · from the master$/);
  await inner.messageWorker({ name: s.name, info: 'from the master again' });
  await inner.messageWorker({ name: s.name, message: 'Go on', info: 'with it' }, lead);
  assert.match(sent[1].text, /\n- [^(\n]* \(hub-master\) · from the master again\n- [^(\n]* · with it$/);
});

test('a note of a lead that is gone still says whose it is in a message of the master', async (t) => {
  const { inner, sent, lead, s } = trio(folder(t));
  await inner.messageWorker({ name: s.name, info: 'from the lead' }, lead);
  inner.sessions.delete(lead.id);
  await inner.messageWorker({ name: s.name, message: 'Go on' });
  assert.match(sent[0].text, /\n- [^(\n]* \(hub-lead\) · from the lead$/);
});

test('a note dropped while the hub comes back is told to its lead, even one restored after the worker', async (t) => {
  const dir = folder(t);
  const first = hub(dir);
  master(first.inner, dir);
  // Saved in this order: the worker comes back, and starts afresh, before its lead does.
  const s = worker(first.inner, dir, 'hub-login', { status: 'exited', noteFresh: true });
  const lead = worker(first.inner, dir, 'hub-lead', { status: 'exited' });
  first.inner.memberNamed = () => s;
  await first.inner.messageWorker({ name: 'hub-login', info: 'from the lead' }, lead);
  await first.inner.messageWorker({ name: 'hub-login', info: 'from the master' });
  first.m.killAll();
  const { inner } = hub(dir);
  assert.deepEqual([...inner.sessions.keys()], ['master', s.id, lead.id]);
  assert.deepEqual(inner.sessions.get(s.id).keptInfo, []);
  const { backNote } = inner.sessions.get('master');
  assert.match(backNote, /« from the master »/);
  assert.doesNotMatch(backNote, /from the lead/);
  inner.startMaster();
  assert.match(inner.sessions.get(lead.id).backNote, /^<hub-note>\n1 note for hub-login, [^\n]*« from the lead »\n<\/hub-note>$/);
});

test('such a line is saved with its lead: a hub that quits before its master starts does not lose it', async (t) => {
  const dir = folder(t);
  const first = hub(dir);
  const s = worker(first.inner, dir, 'hub-login', { status: 'exited', noteFresh: true });
  const lead = worker(first.inner, dir, 'hub-lead', { status: 'exited' });
  first.inner.memberNamed = () => s;
  await first.inner.messageWorker({ name: 'hub-login', info: 'from the lead' }, lead);
  first.m.killAll();
  hub(dir).m.killAll();
  const { inner } = hub(dir);
  assert.deepEqual(inner.sessions.get(s.id).keptInfo, []);
  assert.match(inner.sessions.get(lead.id).backNote, /^<hub-note>\n1 note for hub-login, [^\n]*« from the lead »\n<\/hub-note>$/);
});

test('with neither the lead nor a master back, the line waits for the master to start', async (t) => {
  const dir = folder(t);
  const first = hub(dir);
  const s = worker(first.inner, dir, 'hub-login', { status: 'exited', noteFresh: true });
  const lead = worker(first.inner, dir, 'hub-lead', { status: 'exited' });
  first.inner.memberNamed = () => s;
  await first.inner.messageWorker({ name: 'hub-login', info: 'from the lead' }, lead);
  first.inner.sessions.delete(lead.id);
  first.m.killAll();
  const { inner } = hub(dir);
  assert.equal(inner.sessions.has('master'), false);
  inner.startMaster();
  assert.match(inner.sessions.get('master').backNote, /« from the lead »/);
});

test('the agent that sorts ephemeral files: its notes go with it, done or stopped, and their author is told', async (t) => {
  const dir = folder(t);
  for (const end of ['done', 'stopped'] as const) {
    const { m, inner } = hub(dir);
    const boss = master(inner, dir);
    const s = worker(inner, dir, 'hub-tri-demo', { ...atWork(), owesReport: false, closeWhenDone: true, triageOf: { run: 'r1', target: dir, dirs: [] } });
    await inner.messageWorker({ name: 'hub-tri-demo', info: 'hub-api merges first' });
    assert.equal(s.keptInfo.length, 1);
    if (end === 'stopped') m.stop(s.id);
    else {
      Object.assign(s, { ...atRest(), activeAt: 0 });
      inner.closeWhenClean = (_: Internal, close: () => void) => close();
      inner.closeIfDone(s, s.query);
    }
    assert.equal(s.inbox, null, end);
    assert.deepEqual(shown(s), ['dropped: hub-api merges first']);
    assert.match(boss.backNote, /1 note for hub-tri-demo, never delivered, is dropped: .*« hub-api merges first »/);
  }
});

test('a message that cuts the turn says so to what the hub adds to it; no other does', async (t) => {
  const dir = folder(t);
  const { inner, sent } = hub(dir);
  worker(inner, dir, 'hub-login', atWork());
  await inner.messageWorker({ name: 'hub-login', message: 'Wrong way: use the other table', interrupt: true });
  await inner.messageWorker({ name: 'hub-login', message: 'Go on' });
  assert.deepEqual(sent.map((p) => !!p.cut), [true, false]);
});

test('the tools take info beside message, and list_workers ends with what was kept for the one who calls', async (t) => {
  const dir = folder(t);
  const { inner } = hub(dir);
  const boss = master(inner, dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  const message = inner.hubTools(boss).find((x: Internal) => x.name === 'message_worker');
  assert.equal(message.shape.info.safeParse(undefined).success, true);
  assert.equal(message.shape.message.safeParse(undefined).success, true);
  assert.match(await answerOf(inner, boss, 'message_worker', { name: 'hub-login', info: 'hub-api merges first' }), /^info kept/);
  inner.onEvent(s, s.query, ownCall('toolu_1'));
  assert.match(await answerOf(inner, s, 'list_workers', {}, 'toolu_1'), /---\n\[For your information: [^\n]+\n- [^\n]* · hub-api merges first$/);
  assert.doesNotMatch(await answerOf(inner, s, 'list_workers', {}, 'toolu_1'), /For your information/);
  await answerOf(inner, boss, 'message_worker', { name: 'hub-login', info: 'too late' });
  Object.assign(s, { status: 'idle', turnOver: true, owesReport: false });
  const closed = await answerOf(inner, boss, 'close_worker', { name: 'hub-login' });
  assert.match(closed, /1 note for hub-login, never delivered, is dropped: .*« too late »/);
  assert.equal(boss.backNote, '', 'said in the answer, not twice');
});

test('the line about dropped notes is found again in what waits for a session, in both languages', () => {
  const note = (text: string): KeptInfo => ({ id: text, at: Date.now(), from: 'hub-lead', text }) as KeptInfo;
  const other = '<hub-note>\nAbout the old conversation\n</hub-note>';
  try {
    for (const lang of ['en', 'fr'] as const) {
      setLang(lang);
      for (const notes of [[note('one')], [note('one'), note('two')]]) {
        const notice = `<hub-note>\n${lostInfo('hub-login', notes)}\n</hub-note>`;
        assert.equal(lostNotices(`${other}\n\n${notice}\n\n${other}\n\n${notice}`), `${notice}\n\n${notice}`, `${lang}, ${notes.length}`);
      }
    }
  } finally {
    setLang('en');
  }
  assert.equal(lostNotices(other), '');
});

test('the block is found again in a message, in both languages, and never anything else', () => {
  const notes = [{ at: Date.now(), from: '', text: 'one\ntwo' }, { at: Date.now(), from: 'hub-lead', text: 'three' }];
  for (const lang of ['en', 'fr'] as const) {
    setLang(lang);
    const block = infoBlock(notes);
    assert.match(block, /\n- [^(\n]* · one\n {2}two\n- [^(\n]* \(hub-lead\) · three$/);
    assert.equal(withoutInfo(`Do it${block}`), 'Do it');
  }
  setLang('en');
  const own = 'Do it\n\n---\n- a list of the master';
  assert.equal(withoutInfo(own), own);
  assert.equal(infoBlock([]), '');
});
