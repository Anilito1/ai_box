import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// What a stop cut short, told in the conversation with a button that takes it up.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const tick = () => new Promise((r) => setImmediate(r));

function hub(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'notice-acts-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const hubs: Internal[] = [];
  t.after(() => {
    for (const m of hubs) m.killAll();
    return dropFolder(dir);
  });
  const open = (): Internal => {
    const m: Internal = new SessionManager({ cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, mission: () => undefined } as unknown as CostLog, capabilities: async () => '' });
    m.launch = async (s: Internal, _resume: boolean, first?: Internal) => {
      run(m, s);
      if (first) m.pushUser(s, first);
    };
    hubs.push(m);
    return m;
  };
  const add = (m: Internal, id: string, role = 'worker') => m.create(id, role, `hub-${id}`, 'MISSION', work, '', null);
  return { open, add };
}

/** A program that takes its messages and says nothing of them; what it took is in `got`. */
const got = new WeakMap<object, string[]>();
function run(m: Internal, s: Internal): void {
  const q = { close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never };
  Object.assign(s, { started: true, status: 'idle', query: q, inbox: m.deliveryInbox(s), launchedAt: Date.now() });
  const box: string[] = [];
  got.set(s, box);
  void (async () => { for await (const v of s.inbox) box.push(m.inputText(v)); })();
}
const offers = (s: Internal, action: string): Internal[] => [...s.items.values()].filter((i: Internal) => i.kind === 'notice' && i.action === action);

test('messages of the user the stop left unconfirmed are quoted, and go again only on a click', async (t) => {
  const { open, add } = hub(t);
  const a = open();
  const s = add(a, 'master', 'master');
  run(a, s);
  a.send('master', 'FIRST question');
  a.send('master', '', [{ mediaType: 'image/png', data: 'AAAA' }]);
  await tick();
  a.killAll();
  const b = open();
  const back = b.sessions.get('master');
  const [notice] = offers(back, 'resend');
  assert.match(notice.text, /These messages may not have been received before the stop: “FIRST question” “picture”/);
  b.startMaster();
  await tick();
  assert.deepEqual(got.get(back), [], 'nothing goes by itself');
  b.act('master', notice.id);
  await tick();
  assert.match(got.get(back)!.join('|'), /^FIRST question/);
  assert.equal(got.get(back)!.length, 2);
  assert.equal(back.deliveries.filter((e: Internal) => Array.isArray(e.value.content) && e.value.content.some((x: Internal) => x.type === 'image')).length, 1, 'with its picture');
  assert.equal(offers(back, 'resend').length, 0);
  b.act('master', notice.id);
  await tick();
  assert.equal(got.get(back)!.length, 2, 'once');
});

test('a report the master\'s program had not confirmed comes back by itself, told as maybe read; an old one does not', async (t) => {
  const { open, add } = hub(t);
  const a = open();
  const s = add(a, 'master', 'master');
  const w = add(a, 'w1');
  run(a, s);
  a.messageMaster(w, 'REPORT_1');
  await tick();
  a.killAll();
  const b = open();
  const back = b.sessions.get('master');
  assert.equal(offers(back, 'resend').length, 0, 'nothing for the user to do');
  b.startMaster();
  await tick();
  const reports = got.get(back)!.filter((x) => x.includes('REPORT_1'));
  assert.equal(reports.length, 1);
  assert.match(reports[0], /You may have read it already[\s\S]*REPORT_1/);
  b.killAll();
  const c = open();
  const later = c.sessions.get('master');
  for (const e of later.deliveries) e.updatedAt -= 5 * 3_600_000;
  c.startMaster();
  await tick();
  assert.ok(got.get(later)!.every((x) => !x.includes('REPORT_1')));
});

test('an answer of the master cut by the stop: a button takes it up, and goes as soon as the user writes', async (t) => {
  const { open, add } = hub(t);
  const cut = async (from: 'user' | 'worker') => {
    const m = open();
    const s = m.sessions.get('master') ?? add(m, 'master', 'master');
    run(m, s);
    if (from === 'user') m.send('master', 'A long question');
    else m.messageMaster(m.sessions.get('w1') ?? add(m, 'w1'), 'REPORT');
    await tick();
    m.onEvent(s, s.query, { type: 'promptTaken', text: got.get(s)![0] });
    m.killAll();
    const next = open();
    next.startMaster();
    await tick();
    return { m: next, s: next.sessions.get('master') };
  };
  const a = await cut('user');
  assert.equal(offers(a.s, 'goOn')[0].text, 'Your last request was cut by the stop of the app.');
  a.m.act('master', offers(a.s, 'goOn')[0].id);
  await tick();
  assert.match(got.get(a.s)!.join('\n'), /take up what the stop of the app cut/);
  assert.match(got.get(a.s)!.join('\n'), /your reply was cut before its end/);
  assert.equal(offers(a.s, 'goOn').length, 0);
  a.m.killAll();
  const b = await cut('worker');
  assert.equal(offers(b.s, 'goOn')[0].text, 'The work in progress was cut by the stop of the app.');
  b.m.send('master', 'Something else');
  assert.equal(offers(b.s, 'goOn').length, 0);
  b.m.killAll();
  const c = open();
  c.startMaster();
  assert.equal(offers(c.sessions.get('master'), 'goOn').length, 0, 'nothing was cut');
});

test('a turn without a sign for ten minutes is told, never one with a tool at work; its button starts the program again', async (t) => {
  const { open, add } = hub(t);
  const m = open();
  const [mute, tool, asked] = ['w1', 'w2', 'w3'].map((id) => add(m, id));
  const ago = Date.now() - 11 * 60_000;
  for (const s of [mute, tool, asked]) {
    run(m, s);
    m.deliver(s, { text: 'Go', images: [], from: 'hub-master' });
  }
  await tick();
  for (const s of [mute, tool, asked]) m.onEvent(s, s.query, { type: 'promptTaken', text: 'Go' });
  tool.tools.set('t1', { name: 'Bash' });
  asked.status = 'attention';
  m.tellSilentTurns();
  assert.equal(offers(mute, 'restart').length, 0, 'not yet');
  for (const s of [mute, tool, asked]) s.activeAt = ago;
  m.slept = [{ at: Date.now(), ms: 5 * 60_000 }];
  m.tellSilentTurns();
  assert.equal(offers(mute, 'restart').length, 0, 'the computer slept: that is no silence');
  m.slept = [];
  m.tellSilentTurns();
  m.tellSilentTurns();
  assert.deepEqual([mute, tool, asked].map((s) => offers(s, 'restart').length), [1, 0, 0]);
  const before = mute.query;
  const [{ id }] = offers(mute, 'restart');
  m.act('w1', id);
  await tick();
  assert.notEqual(mute.query, before);
  assert.match(got.get(mute)!.join('\n'), /started again; your turn stopped before its end/);
  assert.equal(offers(mute, 'restart').length, 0);
  // It answers by itself: the line says so, and offers nothing any more.
  mute.activeAt = ago;
  mute.status = 'busy';
  m.tellSilentTurns();
  const line = mute.silent.line;
  m.onEvent(mute, mute.query, { type: 'activity' });
  assert.match(mute.items.get(line).text, /then went on/);
  assert.equal(mute.items.get(line).action, undefined);
});

test('a program started again under a message it had not confirmed: the button sends that one, not older ones', async (t) => {
  const { open, add } = hub(t);
  const m = open();
  const s = add(m, 'w1');
  run(m, s);
  const lose = async (text: string, again: () => void) => {
    m.send('w1', text);
    await tick();
    again();
    await tick();
    return offers(s, 'resend').at(-1);
  };
  const first = await lose('OLD question', () => m.relaunch(s));
  assert.match(first.text, /“OLD question”/);
  const second = await lose('NEW question', () => m.restartOnConversation(s, s.query, { text: 'go on', images: [], from: 'hub' }));
  assert.match(second.text, /“NEW question”/);
  const third = await lose('LAST question', () => m.switchProcess(s, '', s.sessionId));
  assert.match(third.text, /“LAST question”/);
  m.act('w1', second.id);
  await tick();
  assert.deepEqual(got.get(s)!.filter((x) => /question/.test(x)), ['NEW question']);
  assert.equal(offers(s, 'resend').length, 2, 'the others keep their button');
});
