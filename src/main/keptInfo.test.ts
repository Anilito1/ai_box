import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import { addInfo, INFO_LIMITS, infoBlock, savedInfo, withoutInfo, type KeptInfo } from './keptInfo';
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
function hub(dir: string, team: TeamRole[] = []): { m: SessionManager; inner: Internal; sent: { to: string; text: string }[] } {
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
  const sent: { to: string; text: string }[] = [];
  inner.launch = async () => undefined;
  inner.deliver = (s: Internal, p: { text: string }) => void sent.push({ to: s.name, text: p.text });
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
/** What a worker reads when it calls the hub's list_workers. */
const listed = (inner: Internal, s: Internal) => inner.takeInfo(s).text as string;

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
    assert.match(answer, /^info kept, not delivered: hub-login is not disturbed\. It goes with your next message to it, or when it calls list_workers\. 1 note kept for it\./);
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
  assert.match(listed(inner, s), /hub-api merges first$/);
  assert.equal(listed(inner, s), '');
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

test('the tools take info beside message, and list_workers ends with what was kept for the one who calls', async (t) => {
  const dir = folder(t);
  const { inner } = hub(dir);
  const boss = master(inner, dir);
  const s = worker(inner, dir, 'hub-login', atWork());
  const tools = (of: Internal): Internal[] => inner.hubTools(of);
  const named = (of: Internal, name: string) => tools(of).find((x) => x.name === name);
  const message = named(boss, 'message_worker');
  assert.equal(message.shape.info.safeParse(undefined).success, true);
  assert.equal(message.shape.message.safeParse(undefined).success, true);
  const text = async (r: Promise<Internal>) => (await r).content.map((c: Internal) => c.text ?? '').join('');
  assert.match(await text(message.handler({ name: 'hub-login', info: 'hub-api merges first' }, {})), /^info kept/);
  const list = named(s, 'list_workers');
  assert.match(await text(list.handler({}, {})), /---\n\[For your information: [^\n]+\n- [^\n]* · hub-api merges first$/);
  assert.doesNotMatch(await text(list.handler({}, {})), /For your information/);
  await text(message.handler({ name: 'hub-login', info: 'too late' }, {}));
  Object.assign(s, { status: 'idle', turnOver: true, owesReport: false });
  const closed = await text(named(boss, 'close_worker').handler({ name: 'hub-login' }, {}));
  assert.match(closed, /1 note for hub-login, never delivered, is dropped: .*« too late »/);
  assert.equal(boss.backNote, '', 'said in the answer, not twice');
});

test('the block is found again in a message, in both languages, and never anything else', () => {
  const notes = [{ at: Date.now(), text: 'one\ntwo' }, { at: Date.now(), text: 'three' }];
  for (const lang of ['en', 'fr'] as const) {
    setLang(lang);
    const block = infoBlock(notes);
    assert.match(block, /· one\n {2}two\n- /);
    assert.equal(withoutInfo(`Do it${block}`), 'Do it');
  }
  setLang('en');
  const own = 'Do it\n\n---\n- a list of the master';
  assert.equal(withoutInfo(own), own);
  assert.equal(infoBlock([]), '');
});
