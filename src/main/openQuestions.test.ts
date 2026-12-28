import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { askedOf, type DecisionAnswer } from '../shared/decisions';
import { TopicTracker, type ReplayStep } from '../shared/topics';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { DecisionDesk, type DeskHost } from './decisionDesk';
import { DecisionQueue, DecisionStore } from './decisions';
import { setLang } from './i18n';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { answersBlock, frameSteps, replayInput, topicBlock, topicOfText } from './topics';

// A question to the user stays until they answer it or the master withdraws it: the topic tool, the topics and the
// queue of cards together, as sessions.ts wires them.

setLang('fr');

type Call = { id: string; title?: string; awaiting_user?: boolean | null; question?: string };

function hub(path: string | null = null, saved?: { state: unknown; steps: ReplayStep[] }) {
  const tracker = new TopicTracker(() => {});
  const steps: ReplayStep[] = [...(saved?.steps ?? [])];
  if (saved) {
    tracker.restore(saved.state && JSON.parse(JSON.stringify(saved.state)), 'conv');
    tracker.replay(steps);
  }
  const store = new DecisionStore(path);
  const queue = new DecisionQueue(store);
  let n = steps.length;
  const input = (step: Extract<ReplayStep, { kind: 'input' }>) => {
    steps.push(step);
    tracker.shown(step.id, step.input, false);
  };
  /** The user writes, in a topic or in "All". */
  const user = (text: string, topic?: string) => {
    const at = topic ? tracker.get(topic) : undefined;
    input({ kind: 'input', id: `u${++n}`, input: replayInput('user', '', at ? `${text}\n${topicBlock(at, 'user')}` : text) });
  };
  const files: string[] = [];
  const report = (worker: string) => input({ kind: 'input', id: `p${++n}`, input: replayInput('peer', worker, 'Rapport') });
  const host: DeskHost = {
    masterDown: () => '',
    tellMaster: (text, topics, only, file) => {
      if (file) files.push(file.text);
      if (only) user(text, topics[0]);
      else input({ kind: 'input', id: `u${++n}`, input: replayInput('user', '', topics.length > 0 ? `${text}\n${answersBlock(topics.flatMap((id) => tracker.get(id) ?? []))}` : text) });
      tracker.answer(topics);
    },
    worker: () => null,
    answerPermission: () => false,
    topics: () => tracker.list(),
    topicOf: () => '',
    currentTopic: () => '',
    withdrawn: (topic) => tracker.withdraw(topic),
    repoOf: () => '',
    note: () => {},
    asked: () => {},
    speedrun: () => true,
    remember: () => {},
    git: async () => '',
  };
  const desk = new DecisionDesk(queue, host);
  /** The master's reply: its topic calls, then the end of its turn and what the hub does at every change. */
  const reply = (...calls: Call[]) => {
    for (const step of frameSteps(calls.map((c, i) => ({ type: 'tool_use', id: `t${n}-${i}`, name: 'mcp__hub__topic', input: c })), [])) {
      steps.push(step);
      if (step.kind === 'topic') tracker.declare(step.call);
    }
    tracker.end();
    desk.syncTopics();
  };
  const open = () => desk.list().map((c) => [c.id, c.title]);
  const answer = (id: number, given: DecisionAnswer) => desk.submit([{ id, asked: askedOf(queue.get(id)!), answer: given }]);
  /** Several answers sent at once, as the speedrun's table does. */
  const send = (ids: number[], given: (id: number) => DecisionAnswer) => desk.submit(ids.map((id) => ({ id, asked: askedOf(queue.get(id)!), answer: given(id) })));
  return { tracker, desk, queue, store, steps, files, user, report, reply, open, answer, send };
}

const QUESTION = 'Je lance la sauvegarde ?';
/** A hub whose card #1 asks QUESTION on the topic "disque". */
function asked(path: string | null = null) {
  const h = hub(path);
  h.user('Regarde le disque');
  h.reply({ id: 'disque', title: 'Disque', awaiting_user: true, question: QUESTION });
  assert.deepEqual(h.open(), [[1, QUESTION]]);
  return h;
}
const card = (more: Record<string, unknown> = {}) => ({ kind: 'validation', title: 'Fusionner la branche ?', recommended: 1, reason: 'Tout est vérifié.', ...more });

test('the topic named again without awaiting_user leaves its question and its card as they are', () => {
  const h = asked();
  for (const awaiting_user of [undefined, null]) {
    h.report('hub-disque');
    h.reply({ id: 'disque', awaiting_user });
    assert.deepEqual(h.open(), [[1, QUESTION]]);
    assert.deepEqual([h.tracker.get('disque')?.awaiting, h.tracker.get('disque')?.question], [true, QUESTION]);
  }
  // Nor does a message of the user in "All" that the reply files there: only the master can tell it was the answer.
  h.user('Et la température ?');
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), [[1, QUESTION]]);
});

test('awaiting_user: false closes nothing the user said nothing about', () => {
  const h = asked();
  h.report('hub-disque');
  h.reply({ id: 'disque', awaiting_user: false });
  assert.deepEqual(h.open(), [[1, QUESTION]], 'a report opened the turn');
  h.reply({ id: 'site', title: 'Site', awaiting_user: true, question: 'Je publie le site ?' });
  h.user('Change la couleur', 'site');
  h.reply({ id: 'site', awaiting_user: false }, { id: 'disque', awaiting_user: false });
  assert.deepEqual(h.open(), [[1, QUESTION]], 'the user wrote in another topic');
});

test('answering a card closes no other question, whatever the master says of their topics then', () => {
  const h = asked();
  h.reply({ id: 'site', title: 'Site', awaiting_user: true, question: 'Je publie le site ?' });
  h.desk.ask(card({ topic: 'disque' }));
  // The site's own question, then a card of the disk's topic whose own question is passed over.
  h.answer(2, { kind: 'choose', option: 'yes' });
  h.reply({ id: 'site', awaiting_user: false }, { id: 'disque', awaiting_user: false });
  assert.deepEqual(h.open(), [[1, QUESTION], [3, 'Fusionner la branche ?']]);
  h.answer(3, { kind: 'choose', option: 'yes' });
  h.reply({ id: 'disque', awaiting_user: false });
  assert.deepEqual(h.open(), [[1, QUESTION]]);
  h.answer(1, { kind: 'choose', option: 'yes' });
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), []);
  assert.equal(h.queue.get(1)?.status, 'decided');
});

test('answers sent together, however many and however long, close the questions they answer and no other', () => {
  const h = hub();
  const jobs = Array.from({ length: 100 }, (_, i) => `job-${i + 1}`);
  h.reply(...jobs.map((id) => ({ id, title: id, awaiting_user: true, question: `Je lance ${id} ?` })));
  assert.equal(h.open().length, 100);
  const quiet = () => h.reply(...jobs.map((id) => ({ id, awaiting_user: false })));
  const left = () => h.open().map(([id]) => id as number);
  const from = (first: number) => Array.from({ length: 101 - first }, (_, i) => first + i);
  // One message, then one whose long replies go in an attached file.
  assert.deepEqual(h.send(from(1).slice(0, 40), () => ({ kind: 'choose', option: 'yes' })), { ok: true });
  quiet();
  assert.deepEqual([left(), h.files.length], [from(41), 0]);
  h.send(from(41).slice(0, 10), () => ({ kind: 'reply', text: 'mot '.repeat(4000) }));
  quiet();
  assert.deepEqual([left(), h.files.length], [from(51), 1]);
  // Card 101 is on a topic whose own question is passed over: the topic goes on waiting.
  h.desk.ask(card({ topic: 'job-51' }));
  assert.deepEqual(h.send([52, 101], () => ({ kind: 'reply', text: 'Plus tard.' })), { ok: true });
  quiet();
  assert.deepEqual(left(), from(51).filter((id) => id !== 52));
  assert.ok(from(1).slice(0, 50).every((id) => h.queue.get(id)?.status === 'decided'));
});

test('a question of a topic filed as a card too, in the same words, is answered once', () => {
  const h = asked();
  assert.match(h.desk.ask(card({ topic: 'disque', title: QUESTION })), /^Carte #2 créée/);
  // The same words again give the card already open, from either tool.
  assert.match(h.desk.ask(card({ topic: 'disque', title: QUESTION })), /^Déjà dans la file : carte #2/);
  h.reply({ id: 'disque', awaiting_user: true, question: QUESTION });
  assert.deepEqual(h.open(), [[1, QUESTION], [2, QUESTION]]);
  h.answer(2, { kind: 'choose', option: 'yes' });
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), []);
});

test('the user answers in the conversation: in the topic or in "All", the question closes when the master says so', () => {
  for (const at of ['disque', undefined]) {
    const h = asked();
    h.user('Au fait, quelle heure est-il ?', at);
    h.desk.syncTopics();
    h.reply({ id: 'disque' });
    assert.deepEqual(h.open(), [[1, QUESTION]], 'any message is no answer');
    h.user('Oui, vas-y', at);
    h.reply({ id: 'disque', awaiting_user: false });
    assert.deepEqual(h.open(), []);
    assert.deepEqual(h.desk.closed().map((c) => c.status), ['expired']);
  }
});

test('a message written in a topic tells the master the questions open there, its cards and the topic\'s own', () => {
  const h = asked();
  h.desk.ask(card({ topic: 'disque' }));
  h.desk.ask(card({ title: 'Autre chantier ?' }));
  assert.deepEqual(h.desk.openOn('disque'), [{ id: 1, title: QUESTION }, { id: 2, title: 'Fusionner la branche ?' }]);
  assert.deepEqual(h.desk.openOn('disque', true).map((o) => o.id), [2]);
  const block = topicBlock(h.tracker.get('disque')!, 'user', 'fr', h.desk.openOn('disque'));
  assert.match(block, /#1 « Je lance la sauvegarde \? », #2 « Fusionner la branche \? »\. .*`withdraw_decision`/);
  assert.equal(topicOfText(block), 'disque');
  // Closed as the block says, whichever tool asked it.
  h.user('Oui aux deux', 'disque');
  for (const id of [1, 2]) h.desk.withdraw(id, 'répondu dans la conversation');
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), [[3, 'Autre chantier ?']]);
});

test('a reply that names no topic closes no question', () => {
  const h = asked();
  h.tracker.wrote('hub-disque');
  h.reply({ id: 'disque' });
  h.user('Dis-lui aussi de vérifier la température');
  h.tracker.wrote('hub-disque');
  h.reply();
  assert.deepEqual(h.open(), [[1, QUESTION]]);
});

test('withdraw_decision takes back the question of a topic, and it does not come back', () => {
  const h = asked();
  assert.equal(h.desk.withdraw(1, 'déjà sauvegardé'), 'Carte #1 retirée.');
  h.desk.syncTopics();
  h.report('hub-disque');
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), []);
  assert.equal(h.tracker.get('disque')?.awaiting, false);
  assert.match(h.queue.get(1)?.note ?? '', /déjà sauvegardé/);
  // Asked again later, it is a new card.
  h.reply({ id: 'disque', awaiting_user: true, question: QUESTION });
  assert.deepEqual(h.open(), [[2, QUESTION]]);
});

test('the same question asked again keeps its card, a new one takes its place', () => {
  const h = asked();
  h.report('hub-disque');
  h.reply({ id: 'disque', awaiting_user: true, question: QUESTION });
  h.reply({ id: 'disque', awaiting_user: true });
  assert.deepEqual(h.open(), [[1, QUESTION]], 'left out, the question is the one already asked');
  h.reply({ id: 'disque', awaiting_user: true, question: 'Je change le disque ?' });
  assert.deepEqual(h.open(), [[2, 'Je change le disque ?']]);
  assert.equal(h.queue.get(1)?.note, 'La question a changé.');
});

test('a card of ask_decision stays through anything but its answer or its withdrawal', () => {
  const h = hub();
  h.user('Regarde le disque');
  h.reply({ id: 'disque', title: 'Disque' });
  h.desk.ask(card({ topic: 'disque' }));
  const still = (why: string) => {
    h.desk.syncTopics();
    assert.deepEqual(h.open(), [[1, 'Fusionner la branche ?']], why);
  };
  h.report('hub-disque');
  h.reply({ id: 'disque', awaiting_user: false });
  still('the topic named again');
  h.user('Autre chose', 'disque');
  h.reply({ id: 'disque', awaiting_user: false });
  still('a message in its topic');
  h.tracker.remove('disque', []);
  still('its topic deleted');
  h.tracker.reset();
  still('a new conversation');
  h.desk.withdraw(1, '');
  assert.deepEqual(h.open(), []);
});

test('a new conversation of the master keeps the questions that wait, and nothing else', () => {
  const h = asked();
  h.reply({ id: 'site', title: 'Site' });
  h.tracker.reset();
  h.desk.syncTopics();
  assert.deepEqual(h.tracker.list().map((o) => o.id), ['disque']);
  assert.deepEqual(h.open(), [[1, QUESTION]]);
  h.reply({ id: 'disque' });
  assert.deepEqual(h.open(), [[1, QUESTION]]);
  h.answer(1, { kind: 'choose', option: 'yes' });
  h.tracker.reset();
  assert.deepEqual(h.tracker.list(), []);
});

test('a restart keeps the cards that wait, and never opens again what was answered or withdrawn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'open-questions-'));
  const path = join(dir, 'memory.sqlite');
  let h = asked(path);
  try {
    h.reply({ id: 'site', title: 'Site', awaiting_user: true, question: 'Je publie le site ?' });
    h.reply({ id: 'menu', title: 'Menu', awaiting_user: true, question: 'Je refais le menu ?' });
    h.desk.ask(card({ topic: 'disque' }));
    h.report('hub-disque');
    h.reply({ id: 'disque', awaiting_user: false });
    h.desk.withdraw(2, '');
    h.user('Oui', 'menu');
    h.reply({ id: 'menu', awaiting_user: false });
    const waiting = [[1, QUESTION], [4, 'Fusionner la branche ?']];
    assert.deepEqual(h.open(), waiting);
    for (let start = 0; start < 2; start++) {
      const saved = { state: h.tracker.state('conv'), steps: h.steps };
      h.store.close();
      h = hub(path, saved);
      h.desk.syncTopics();
      assert.deepEqual(h.open(), waiting);
    }
    // Without a saved state the transcript alone says what waits.
    const blank = hub(null, { state: undefined, steps: h.steps });
    assert.equal(blank.tracker.get('disque')?.awaiting, true);
    assert.equal(blank.tracker.get('menu')?.awaiting, false);
  } finally {
    h.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hundred topics may wait: a new conversation then a restart lose none, nor does a new topic have to go', () => {
  const h = hub();
  const jobs = Array.from({ length: 100 }, (_, i) => `job-${i + 1}`);
  h.reply(...jobs.map((id) => ({ id, title: id, awaiting_user: true, question: `Je lance ${id} ?` })));
  h.reply({ id: 'site', title: 'Site' });
  assert.ok(h.tracker.get('site'), 'a topic that asks nothing has its own place');
  h.tracker.reset();
  // The transcript of the new conversation holds none of them.
  const again = hub(null, { state: h.tracker.state('conv'), steps: [] });
  again.desk.syncTopics();
  assert.equal(again.open().length, 100);
  assert.deepEqual(again.tracker.list().map((o) => o.id).sort(), [...jobs].sort());
});

test('the hub itself: the topic tool gives the number of the card that waits, withdraw_decision takes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'open-questions-hub-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'fr');
  cfg.workspaces = [work];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m: any = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
  });
  try {
    const master = m.sessions.get('master') ?? m.create('master', 'master', 'hub-maitre', '', work, '', null);
    const use = async (name: string, args: unknown) => (await m.hubTools(master).find((x: { name: string }) => x.name === name).handler(args, {})).content[0].text as string;
    /** The master calls the topic tool: its answer, whether the hub files the call before it or after. */
    const topic = async (input: Call, filedFirst: boolean) => {
      const file = () => m.fileFrame([{ type: 'tool_use', id: 't', name: 'mcp__hub__topic', input }], []);
      if (filedFirst) file();
      const text = await use('topic', input);
      if (!filedFirst) file();
      m.topics.end();
      m.decisions.syncTopics();
      return text;
    };
    const cards = () => m.decisions.list().map((c: { id: number; title: string }) => [c.id, c.title]);
    // Said once each, when it comes: never again while it waits.
    const said: string[] = [];
    m.on('question', (title: string, about: string | null) => said.push(`${title} ${about}`));
    await topic({ id: 'disque', title: 'Disque', awaiting_user: true, question: QUESTION }, false);
    for (const filedFirst of [true, false]) {
      for (const input of [{ id: 'disque' }, { id: 'disque', awaiting_user: false }]) {
        assert.match(await topic(input, filedFirst), /« Je lance la sauvegarde \? » attend toujours .*carte #1\./);
      }
    }
    // A command typed in the topic is no answer.
    m.pushUser(master, { text: '/context', images: [], command: true, topic: 'disque' });
    m.decisions.syncTopics();
    assert.deepEqual(cards(), [[1, QUESTION]]);
    assert.equal(await use('withdraw_decision', { id: 1, reason: 'fait' }), 'Carte #1 retirée.');
    assert.equal(await topic({ id: 'disque' }, true), 'Sujet « Disque » (disque).');
    assert.deepEqual(cards(), []);
    // Words written in the topic may be one: the reply says so, and hears of the cards that wait there.
    await topic({ id: 'disque', awaiting_user: true, question: QUESTION }, true);
    assert.deepEqual(cards(), [[2, QUESTION]]);
    await use('ask_decision', { kind: 'question', title: 'Je purge ?', recommended: 1, reason: 'Le disque est plein.', topic: 'disque' });
    m.pushUser(master, { text: 'Oui', images: [], topic: 'disque' });
    m.topics.taken(); // The command before it.
    m.topics.taken();
    m.decisions.syncTopics();
    assert.deepEqual(cards(), [[2, QUESTION], [3, 'Je purge ?']]);
    assert.match(await topic({ id: 'disque', awaiting_user: false }, false), /^Sujet « Disque » \(disque\)\. Questions ouvertes dans ce sujet : #3 « Je purge \? »\./);
    assert.deepEqual(cards(), [[3, 'Je purge ?']]);
    assert.deepEqual(said, [`${QUESTION} disque`, `${QUESTION} disque`, 'Je purge ? disque']);
    // The line of a card filed out of speedrun mode leads to it.
    assert.deepEqual([...master.items.values()].flatMap((i: { card?: number }) => i.card ?? []), [3]);
  } finally {
    m.killAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
