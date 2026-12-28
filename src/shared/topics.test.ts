import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTopicId, parseTopicCall, TopicTracker, type ReplayStep, type TopicCall } from './topics';

/** A tracker on a fake clock, with the topic of each item as the hub would set it. */
function setup() {
  const filed = new Map<string, string>();
  let clock = 1000;
  const tracker = new TopicTracker(
    (ids, topic) => ids.forEach((id) => filed.set(id, topic)),
    () => ++clock,
  );
  /** The item's own topic, as the hub sets it (a call answers one topic, or several with the item's own first). */
  const file = (id: string, topic: string | string[] | null) => {
    const own = Array.isArray(topic) ? topic[0] : topic;
    if (own) filed.set(id, own);
  };
  return { tracker, filed, file };
}

const call = (id: string, more: Partial<TopicCall> = {}): TopicCall => ({ id, title: '', awaiting: false, question: '', workers: [], ...more });

test('parseTopicCall keeps a clean id, one line of title and question, and worker session names', () => {
  const parsed = parseTopicCall({
    id: '  Paiements Niveau A ',
    title: 'Paiements\u202e · niveau\nA\u0007',
    awaiting_user: true,
    question: 'Go pour la migration ?',
    workers: ['db-audit', 'hub-brain', 'HUB-Brain', '', 42],
  });
  assert.deepEqual(parsed, {
    id: 'paiements-niveau-a',
    title: 'Paiements · niveau A',
    awaiting: true,
    question: 'Go pour la migration ?',
    workers: ['hub-db-audit', 'hub-brain'],
  });
  assert.equal(parseTopicCall({ id: '!!!' }), null);
  assert.equal(parseTopicCall(null), null);
  assert.equal(parseTopicCall({ id: 'x', title: 'y'.repeat(200) })?.title.length, 60);
  // A question only counts while the master waits.
  assert.equal(parseTopicCall({ id: 'x', question: 'ignored' })?.question, '');
  // Saying nothing of a wait is not saying that there is none.
  assert.equal(parseTopicCall({ id: 'x', awaiting_user: false })?.awaiting, false);
  for (const awaiting_user of [undefined, null, 'true']) assert.ok(!('awaiting' in (parseTopicCall({ id: 'x', awaiting_user }) ?? {})));
});

test('isTopicId accepts slugs and worker topics only', () => {
  assert.ok(isTopicId('paiements-niveau-a'));
  assert.ok(isTopicId('worker:hub-brain'));
  assert.ok(!isTopicId('worker:brain'));
  assert.ok(!isTopicId('a"><img'));
  assert.ok(!isTopicId(''));
  assert.ok(!isTopicId(3));
});

test('a reply that names its topic files the message before it, the reply and the workers it writes to', () => {
  const { tracker, filed, file } = setup();
  file('u1', tracker.shown('u1', { user: true }, true));
  tracker.taken();
  file('t1', tracker.reply('t1'));
  tracker.declare(call('colis', { title: 'Colis découverte · power dialer' }));
  tracker.wrote('hub-brain');
  file('a1', tracker.reply('a1'));
  tracker.end();
  assert.deepEqual(Object.fromEntries(filed), { u1: 'colis', t1: 'colis', a1: 'colis' });
  assert.equal(tracker.linkOf('hub-brain'), 'colis');
  assert.deepEqual(tracker.get('colis')?.workers, ['hub-brain']);
  // Its report then goes to that topic at once.
  assert.equal(tracker.shown('p1', { worker: 'hub-brain' }, true), 'colis');
});

test('the badge stays until the user answers on that topic', () => {
  const { tracker } = setup();
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('pay', { title: 'Paiements · niveau A', awaiting: true, question: 'Go ?' }));
  tracker.end();
  assert.equal(tracker.get('pay')?.awaiting, true);
  assert.equal(tracker.get('pay')?.question, 'Go ?');
  // A worker's message on it does not clear it.
  tracker.declare(call('other', { title: 'Other' }));
  tracker.end();
  tracker.shown('p1', { worker: 'hub-x', topic: 'pay' }, false);
  tracker.end();
  assert.equal(tracker.get('pay')?.awaiting, true);
  // Nor does a message of the user there, which may be about something else: the reply to it says so.
  assert.equal(tracker.shown('u2', { user: true, topic: 'pay' }, false), 'pay');
  assert.equal(tracker.get('pay')?.awaiting, true);
  tracker.declare({ id: 'pay', title: '', question: '', workers: [] });
  assert.equal(tracker.get('pay')?.awaiting, true);
  tracker.declare(call('pay', { awaiting: false }));
  assert.equal(tracker.get('pay')?.awaiting, false);
  assert.equal(tracker.get('pay')?.question, '');
});

test('the end of a turn says whether it answered the user, and on which topic', () => {
  const { tracker } = setup();
  tracker.shown('u1', { user: true }, true, 'Bonjour');
  tracker.declare(call('pay', { title: 'Pay', workers: ['hub-pay'] }));
  // The user's message still waits for the next turn.
  assert.deepEqual(tracker.end(), { user: false, topic: 'pay' });
  tracker.taken('Bonjour');
  tracker.declare(call('pay'));
  assert.deepEqual(tracker.end(), { user: true, topic: 'pay' });
  // A report, a round: nobody waits for that reply.
  tracker.shown('p1', { worker: 'hub-pay' }, false);
  assert.deepEqual(tracker.end(), { user: false, topic: 'pay' });
  tracker.shown('u2', { user: true }, false);
  assert.deepEqual(tracker.end(), { user: true, topic: null });
});

test('what a call leaves waiting is the same before it is filed and after', () => {
  const { tracker } = setup();
  const both = (c: TopicCall) => {
    const before = tracker.waits(c);
    tracker.declare(c);
    assert.deepEqual(tracker.waits(c), before);
    return before;
  };
  const silent = { id: 'pay', title: '', question: '', workers: [] };
  assert.deepEqual(both(call('pay', { title: 'Pay', awaiting: true, question: 'Go ?' })), { awaiting: true, question: 'Go ?', replaced: '' });
  tracker.end();
  assert.deepEqual(both(silent), { awaiting: true, question: 'Go ?', replaced: '' });
  assert.deepEqual(both(call('pay')), { awaiting: true, question: 'Go ?', replaced: '' });
  assert.deepEqual(both(call('pay', { awaiting: true })), { awaiting: true, question: 'Go ?', replaced: '' });
  assert.deepEqual(both(call('pay', { awaiting: true, question: 'Tonight ?' })), { awaiting: true, question: 'Tonight ?', replaced: 'Go ?' });
  tracker.end();
  // The user writes in "All", and the reply says that it was the answer.
  tracker.shown('u1', { user: true }, false);
  assert.deepEqual(both(silent), { awaiting: true, question: 'Tonight ?', replaced: '' });
  assert.deepEqual(both(call('pay')), { awaiting: false, question: '', replaced: '' });
});

test('a command and the answers to cards leave the badge of the topic they are filed under', () => {
  const { tracker } = setup();
  tracker.declare(call('pay', { title: 'Pay', awaiting: true, question: 'Go ?' }));
  tracker.end();
  assert.equal(tracker.shown('u1', { user: true, aside: true, topic: 'pay' }, false), 'pay');
  assert.equal(tracker.get('pay')?.awaiting, true);
  tracker.shown('u2', { user: true, aside: true, topic: 'pay', answers: ['pay'] }, false);
  assert.equal(tracker.get('pay')?.awaiting, false);
});

test('answers sent together clear the badge of each topic they answer, and of no other', () => {
  const { tracker } = setup();
  tracker.shown('u1', { user: true }, false);
  for (const id of ['pay', 'nfc', 'docs']) tracker.declare(call(id, { title: id, awaiting: true, question: 'Go ?' }));
  tracker.end();
  tracker.shown('u2', { user: true, answers: ['pay', 'nfc', 'gone'] }, false);
  assert.deepEqual(['pay', 'nfc', 'docs'].map((id) => tracker.get(id)?.awaiting), [false, false, true]);
  assert.equal(tracker.get('gone'), undefined);
});

test('an answer written in "All" clears the badge of the topic the reply files it under', () => {
  const { tracker, filed } = setup();
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('pay', { title: 'Pay', awaiting: true }));
  tracker.end();
  tracker.shown('u2', { user: true }, false);
  tracker.declare(call('pay'));
  tracker.end();
  assert.equal(filed.get('u2'), 'pay');
  assert.equal(tracker.get('pay')?.awaiting, false);
  // The title is kept when the call leaves it out.
  assert.equal(tracker.get('pay')?.title, 'Pay');
});

test('a reply that names no topic goes to the one worker it is about', () => {
  const { tracker, filed, file } = setup();
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('pay', { title: 'Pay' }));
  tracker.wrote('hub-db-audit');
  tracker.end();
  // The worker reports; the master answers without naming a topic.
  file('p1', tracker.shown('p1', { worker: 'hub-db-audit' }, true));
  tracker.taken();
  file('a1', tracker.reply('a1'));
  tracker.end();
  assert.equal(filed.get('p1'), 'pay');
  assert.equal(filed.get('a1'), 'pay');
});

test('a worker no topic was named for gets its own, made from its name', () => {
  const { tracker, filed, file } = setup();
  file('u1', tracker.shown('u1', { user: true }, false));
  tracker.reply('a1');
  tracker.wrote('hub-brain');
  tracker.end();
  assert.equal(filed.get('u1'), 'worker:hub-brain');
  assert.equal(filed.get('a1'), 'worker:hub-brain');
  assert.equal(tracker.get('worker:hub-brain')?.title, 'brain');
});

test('a topic keeps every worker named for it, past forty', () => {
  const names = Array.from({ length: 45 }, (_, i) => `job-${i + 1}`);
  const { tracker } = setup();
  tracker.declare(parseTopicCall({ id: 'big', title: 'Big', workers: names }) as TopicCall);
  assert.equal(tracker.list()[0].workers.length, 45);
  const again = setup().tracker;
  again.restore(tracker.state('conv'), 'conv');
  assert.equal(again.list()[0].workers.length, 45);
});

test('a general reply, or one about several workers, stays in All', () => {
  const { tracker, filed } = setup();
  tracker.shown('u1', { user: true }, false);
  tracker.reply('a1');
  tracker.end();
  tracker.shown('u2', { user: true }, false);
  tracker.reply('a2');
  tracker.wrote('hub-a');
  tracker.wrote('hub-b');
  tracker.end();
  assert.equal(filed.size, 0);
  assert.equal(tracker.list().length, 0);
});

test('a message sent while the master replies belongs to the next turn', () => {
  const { tracker, filed, file } = setup();
  tracker.shown('u1', { user: true }, true);
  tracker.taken();
  tracker.declare(call('a', { title: 'A' }));
  tracker.reply('a1');
  // Typed during the reply: shown at once, taken by the model after it.
  file('u2', tracker.shown('u2', { user: true }, true));
  tracker.reply('a2');
  tracker.end();
  tracker.taken();
  tracker.declare(call('b', { title: 'B' }));
  file('b1', tracker.reply('b1'));
  tracker.end();
  assert.equal(filed.get('u1'), 'a');
  assert.equal(filed.get('u2'), 'b');
  assert.equal(filed.get('b1'), 'b');
});

test('messages taken without a replay join the turn that ends', () => {
  const { tracker, filed } = setup();
  tracker.shown('u1', { user: true }, true);
  tracker.declare(call('a', { title: 'A' }));
  tracker.end(true);
  assert.equal(filed.get('u1'), 'a');
});

test("a worker's own topic gives way to the topic the master names for it", () => {
  const { tracker, filed, file } = setup();
  tracker.shown('u0', { user: true }, false);
  tracker.wrote('hub-brain');
  tracker.end();
  assert.equal(tracker.linkOf('hub-brain'), 'worker:hub-brain');
  file('p1', tracker.shown('p1', { worker: 'hub-brain' }, false));
  assert.equal(filed.get('p1'), 'worker:hub-brain');
  tracker.declare(call('colis', { title: 'Colis' }));
  tracker.end();
  assert.equal(filed.get('p1'), 'colis');
  assert.equal(tracker.linkOf('hub-brain'), 'colis');
  assert.deepEqual(tracker.get('worker:hub-brain')?.workers, []);
});

test('notices follow the topic of the reply in progress', () => {
  const { tracker } = setup();
  assert.equal(tracker.note(), null);
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('a', { title: 'A' }));
  assert.equal(tracker.note(), 'a');
  tracker.end();
  assert.equal(tracker.note(), null);
});

test('most recent activity comes first', () => {
  const { tracker } = setup();
  tracker.declare(call('a', { title: 'A' }));
  tracker.end();
  tracker.declare(call('b', { title: 'B' }));
  tracker.end();
  tracker.shown('p1', { topic: 'a' }, false);
  tracker.end();
  assert.deepEqual(
    tracker.list().map((t) => t.id),
    ['a', 'b'],
  );
});

test('the replay of a transcript files it as the live run did, and keeps the links it cannot see', () => {
  const live = setup();
  const steps: ReplayStep[] = [
    { kind: 'input', id: 'u1', input: { user: true } },
    { kind: 'topic', call: call('pay', { title: 'Pay', awaiting: true }) },
    { kind: 'wrote', worker: 'hub-db-audit' },
    { kind: 'item', id: 'a1' },
    { kind: 'input', id: 'p1', input: { worker: 'hub-db-audit' } },
    { kind: 'item', id: 'a2' },
    { kind: 'input', id: 'u2', input: { user: true, topic: 'pay' } },
    { kind: 'topic', call: call('pay', { awaiting: false }) },
    { kind: 'item', id: 'a3' },
    { kind: 'input', id: 'u3', input: { user: true } },
    { kind: 'item', id: 'a4' },
  ];
  // Live run.
  for (const s of steps) {
    if (s.kind === 'input') live.file(s.id, live.tracker.shown(s.id, s.input, false));
    else if (s.kind === 'topic') live.tracker.declare(s.call);
    else if (s.kind === 'wrote') live.tracker.wrote(s.worker);
    else live.file(s.id, live.tracker.reply(s.id));
  }
  live.tracker.end();
  live.tracker.wrote('hub-elsewhere');

  // Restart: the saved state, then the transcript.
  const again = setup();
  again.tracker.restore(JSON.parse(JSON.stringify(live.tracker.state('conv-1'))), 'conv-1');
  const filed = new Map([...again.tracker.replay(steps)].map(([id, [topic]]) => [id, topic]));
  assert.deepEqual(Object.fromEntries(filed), Object.fromEntries(live.filed));
  assert.deepEqual(Object.fromEntries(filed), { u1: 'pay', a1: 'pay', p1: 'pay', a2: 'pay', u2: 'pay', a3: 'pay' });
  assert.equal(again.tracker.get('pay')?.awaiting, false);
  assert.equal(again.tracker.get('pay')?.title, 'Pay');
  // The saved time is kept: the replay's order never makes a topic newer than it was.
  assert.equal(again.tracker.get('pay')?.at, live.tracker.get('pay')?.at);
});

test('restore drops another conversation and anything malformed', () => {
  const { tracker } = setup();
  tracker.restore({ conversation: 'old', topics: [{ id: 'a', title: 'A', awaiting: true, question: '', workers: [], at: 1 }], links: [] }, 'new');
  assert.equal(tracker.list().length, 0);
  tracker.restore(
    {
      conversation: 'c',
      topics: [
        { id: 'ok', title: 'Fine\u202e', awaiting: true, question: 'Q', workers: ['hub-a', '<b>', 3], at: 5 },
        { id: '<img>', title: 'x', at: 1 },
        { id: 'no-time', title: 'x' },
        null,
      ],
      links: [['hub-a', 'ok'], ['hub-b', 'missing'], 'junk'],
    },
    'c',
  );
  assert.deepEqual(tracker.list(), [{ id: 'ok', title: 'Fine', awaiting: true, question: 'Q', workers: ['hub-a'], at: 5 }]);
  assert.equal(tracker.linkOf('hub-a'), 'ok');
  assert.equal(tracker.linkOf('hub-b'), undefined);
  tracker.restore('garbage', 'c');
  assert.equal(tracker.list().length, 0);
});

test('reset forgets everything, the queue included', () => {
  const { tracker, filed } = setup();
  tracker.shown('u1', { user: true }, true);
  tracker.declare(call('a', { title: 'A' }));
  tracker.reset();
  tracker.taken();
  tracker.end();
  assert.equal(tracker.list().length, 0);
  assert.equal(filed.size, 0);
});

test('several topic calls in one reply file each worker under the topic that named it', () => {
  const { tracker } = setup();
  const filed = tracker.replay([
    { kind: 'input', id: 'u1', input: { user: true } },
    { kind: 'item', id: 'think' },
    { kind: 'topic', call: call('alpha', { title: 'Alpha', workers: ['hub-alpha'] }) },
    { kind: 'topic', call: call('gamma', { title: 'Gamma', awaiting: true, question: 'Blue or green?' }) },
    { kind: 'topic', call: call('beta', { title: 'Beta', workers: ['hub-beta'] }) },
    { kind: 'wrote', worker: 'hub-alpha' },
    { kind: 'item', id: 'spawn-a', tool: true, worker: 'hub-alpha' },
    { kind: 'wrote', worker: 'hub-beta' },
    { kind: 'item', id: 'spawn-b', tool: true, worker: 'hub-beta' },
    { kind: 'item', id: 'list', tool: true },
    { kind: 'input', id: 'pa', input: { worker: 'hub-alpha' } },
    { kind: 'input', id: 'pb', input: { worker: 'hub-beta' } },
  ]);
  // The request belongs to each job its reply named; everything else to one topic.
  assert.deepEqual(Object.fromEntries(filed), {
    u1: ['alpha', 'gamma', 'beta'],
    think: ['alpha'],
    'spawn-a': ['alpha'],
    'spawn-b': ['beta'],
    list: ['beta'],
    pa: ['alpha'],
    pb: ['beta'],
  });
  assert.equal(tracker.get('gamma')?.awaiting, true);
  assert.equal(tracker.linkOf('hub-alpha'), 'alpha');
});

test('a new topic needs a title; a known one keeps its own', () => {
  const { tracker } = setup();
  assert.equal(tracker.declare(call('nameless')), null);
  assert.equal(tracker.has('nameless'), false);
  assert.ok(tracker.declare(call('named', { title: 'Named' })));
  assert.ok(tracker.createdNow('named'));
  assert.equal(tracker.declare(call('named'))?.title, 'Named');
  tracker.end();
  assert.equal(tracker.createdNow('named'), false);
});

test('a worker started under a name already taken follows its reply, the other one keeps its topic', () => {
  const { tracker } = setup();
  tracker.declare(call('x', { title: 'X' }));
  tracker.wrote('hub-alpha');
  tracker.end();
  tracker.declare(call('a', { title: 'A' }));
  tracker.expect('hub-alpha');
  tracker.alias('hub-alpha', 'hub-alpha-2');
  tracker.end();
  assert.equal(tracker.linkOf('hub-alpha'), 'x');
  assert.equal(tracker.linkOf('hub-alpha-2'), 'a');
  assert.equal(tracker.shown('p', { worker: 'hub-alpha-2' }, false), 'a');
  // Started before its reply named a topic: it follows the one named next.
  tracker.expect('hub-beta');
  tracker.alias('hub-beta', 'hub-beta-2');
  tracker.declare(call('b', { title: 'B' }));
  assert.equal(tracker.linkOf('hub-beta-2'), 'b');
});

test('the replay of a queued prompt says which one the model took; commands taken without one go with it', () => {
  const { tracker, filed, file } = setup();
  file('c1', tracker.shown('c1', { user: true }, true, '/context'));
  file('u1', tracker.shown('u1', { user: true }, true, 'go alpha'));
  file('u2', tracker.shown('u2', { user: true }, true, 'go beta'));
  tracker.taken('go alpha');
  tracker.declare(call('alpha', { title: 'Alpha' }));
  tracker.reply('a1');
  tracker.end();
  tracker.taken('go beta');
  tracker.declare(call('beta', { title: 'Beta' }));
  tracker.end();
  assert.deepEqual(Object.fromEntries(filed), { c1: 'alpha', u1: 'alpha', u2: 'beta' });
});

test("a reply about several jobs: its words go to each topic it names, a tool to its own, an approval to its call's", () => {
  const calls: [string[], string, boolean][] = [];
  const tracker = new TopicTracker((ids, topic, also) => calls.push([ids, topic, !!also]));
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('gamma', { title: 'Gamma', awaiting: true }));
  tracker.declare(call('alpha', { title: 'Alpha', workers: ['hub-alpha'] }));
  assert.deepEqual(tracker.tool('t1', 'hub-alpha'), ['alpha']);
  assert.equal(tracker.note(), 'alpha');
  tracker.declare(call('beta', { title: 'Beta' }));
  assert.deepEqual(tracker.reply('text', true), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(tracker.reply('thinking'), ['beta']);
  tracker.declare(call('delta', { title: 'Delta' }));
  assert.deepEqual(calls.at(-1), [['u1', 'text'], 'delta', true]);
});

test('over the limit after a replay, the oldest topics go, and nothing stays filed under one that went', () => {
  const { tracker } = setup();
  const topics = Array.from({ length: 80 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, awaiting: false, question: '', workers: [], at: 1_000_000 + i }));
  tracker.restore({ conversation: 'c', topics, links: [] }, 'c');
  const filed = tracker.replay([
    { kind: 'input', id: 'u1', input: { user: true } },
    { kind: 'topic', call: call('new-one', { title: 'New' }) },
    { kind: 'item', id: 'a1', text: true },
  ]);
  assert.equal(tracker.list().length, 80);
  // Pruned after the replay, the oldest first: the window's own topic (no real time) goes, and nothing is filed under it.
  assert.equal(tracker.has('new-one'), false);
  assert.equal(filed.size, 0);
});

test('live, a request about several jobs is added to each topic its reply names, its own topic kept', () => {
  const calls: [string[], string, boolean][] = [];
  const tracker = new TopicTracker((ids, topic, also) => calls.push([ids, topic, !!also]));
  tracker.shown('u1', { user: true }, true);
  tracker.taken();
  tracker.declare(call('a', { title: 'A' }));
  tracker.declare(call('b', { title: 'B' }));
  tracker.declare(call('b'));
  tracker.end();
  assert.deepEqual(calls, [
    [['u1'], 'a', false],
    [['u1'], 'b', true],
  ]);
  // Answers to a whole table of questions are about every topic of it.
  calls.length = 0;
  tracker.shown('u3', { user: true }, true);
  tracker.taken();
  for (let i = 0; i < 40; i++) tracker.declare(call(`job-${i}`, { title: `Job ${i}` }));
  tracker.end();
  assert.equal(calls.filter(([ids]) => ids.includes('u3')).length, 40);
  // A message the user filed themselves stays where they put it.
  calls.length = 0;
  tracker.shown('u2', { user: true, topic: 'a' }, false);
  tracker.declare(call('a'));
  tracker.declare(call('b'));
  tracker.end();
  assert.deepEqual(calls, []);
});

test('deleting a topic takes its history and its workers away, keeps the other topics, and a reuse starts empty', () => {
  const { tracker } = setup();
  tracker.shown('u1', { user: true }, false);
  tracker.declare(call('pay', { title: 'Pay', awaiting: true, workers: ['hub-pay'] }));
  tracker.declare(call('docs', { title: 'Docs' }));
  tracker.end();
  // u1 asked about both jobs: it stays, under the other one; a1 was only Pay's.
  assert.ok(tracker.remove('pay', ['u1', 'a1']));
  assert.equal(tracker.remove('pay', []), false);
  assert.deepEqual(tracker.list().map((x) => x.id), ['docs']);
  assert.equal(tracker.linkOf('hub-pay'), undefined);
  assert.deepEqual(tracker.without('u1', ['pay', 'docs']), ['docs']);
  assert.deepEqual(tracker.without('a1', ['pay']), []);
  assert.ok(tracker.wasRemoved('a1'));
  assert.ok(!tracker.wasRemoved('a2'));
  // Its worker's next message is filed afresh, not under the deleted topic.
  assert.equal(tracker.shown('p1', { worker: 'hub-pay' }, false), null);
  tracker.end();
  // Named again: a new topic (it needs a title), empty, without the badge it had.
  tracker.shown('u2', { user: true }, false);
  assert.equal(tracker.declare(call('pay')), null);
  const again = tracker.declare(call('pay', { title: 'Pay again' }));
  assert.deepEqual(again && { title: again.title, awaiting: again.awaiting, workers: again.workers }, { title: 'Pay again', awaiting: false, workers: [] });
  assert.deepEqual(tracker.reply('a2'), ['pay']);
});

test('a deleted topic stays deleted at the next start; named again since, it comes back with its new messages only', () => {
  const steps: ReplayStep[] = [
    { kind: 'input', id: 'u1', input: { user: true } },
    { kind: 'topic', call: call('pay', { title: 'Pay', awaiting: true }) },
    { kind: 'wrote', worker: 'hub-pay' },
    { kind: 'item', id: 'a1' },
    { kind: 'topic', call: call('docs', { title: 'Docs' }) },
    { kind: 'item', id: 'a2', text: true },
    { kind: 'input', id: 'u2', input: { user: true } },
    { kind: 'item', id: 'a3', text: true },
  ];
  const live = setup();
  live.tracker.restore(undefined, 'c');
  const before = live.tracker.replay(steps);
  // u1 (the request) and a2 (words about both jobs) are under Pay and Docs, a1 (its thinking) under Pay only.
  const ids = [...before].filter(([, topics]) => topics.includes('pay')).map(([id]) => id);
  assert.deepEqual(ids, ['u1', 'a1', 'a2']);
  live.tracker.remove('pay', ids);

  const restart = () => {
    const again = setup();
    again.tracker.restore(JSON.parse(JSON.stringify(live.tracker.state('c'))), 'c');
    return again.tracker;
  };
  let tracker = restart();
  let filed = tracker.replay(steps);
  assert.deepEqual(tracker.list().map((x) => x.id), ['docs']);
  assert.equal(tracker.linkOf('hub-pay'), undefined);
  // Only Pay's: gone ([]); also in Docs: kept there.
  assert.deepEqual(Object.fromEntries(filed), { u1: ['docs'], a1: [], a2: ['docs'] });

  // The master names Pay again afterwards: it is back with what came after, the old messages stay out.
  const later: ReplayStep[] = [...steps, { kind: 'input', id: 'u3', input: { user: true } }, { kind: 'topic', call: call('pay', { title: 'Pay 2' }) }, { kind: 'item', id: 'a4', text: true }];
  tracker = restart();
  filed = tracker.replay(later);
  assert.equal(tracker.get('pay')?.title, 'Pay 2');
  assert.equal(tracker.get('pay')?.awaiting, false);
  assert.deepEqual(filed.get('a1'), []);
  assert.deepEqual(filed.get('a4'), ['pay']);
  assert.deepEqual(filed.get('u3'), ['pay']);

  // Another conversation: nothing of it applies.
  const other = setup();
  other.tracker.restore(JSON.parse(JSON.stringify(live.tracker.state('c'))), 'other');
  assert.equal(other.tracker.wasRemoved('a1'), false);
});

test('only an explicit worker list can move a mission, including writes before the next topic call', () => {
  const { tracker } = setup();
  tracker.declare(call('alpha', { title: 'Alpha' }));
  tracker.wrote('hub-job');
  tracker.end();
  tracker.wrote('hub-job');
  tracker.declare(call('beta', { title: 'Beta' }));
  tracker.end();
  assert.equal(tracker.linkOf('hub-job'), 'alpha');
  tracker.declare(call('beta'));
  tracker.wrote('hub-job');
  tracker.end();
  assert.deepEqual(tracker.get('alpha')?.workers, ['hub-job']);
  assert.deepEqual(tracker.get('beta')?.workers, []);
  tracker.declare(call('beta', { workers: ['hub-job'] }));
  tracker.end();
  assert.equal(tracker.linkOf('hub-job'), 'beta');
  assert.deepEqual(tracker.get('alpha')?.workers, []);
  assert.deepEqual(tracker.get('beta')?.workers, ['hub-job']);
});

test('restore recovers the mission from the worker list and a partial replay cannot move it', () => {
  const { tracker } = setup();
  tracker.declare(call('alpha', { title: 'Alpha', workers: ['hub-job'] }));
  tracker.declare(call('beta', { title: 'Beta' }));
  tracker.end();
  const state = tracker.state('conv');
  for (const links of [state.links, [], [['hub-job', 'beta']]]) {
    const again = setup().tracker;
    again.restore({ ...state, links }, 'conv');
    assert.equal(again.linkOf('hub-job'), 'alpha');
    again.replay([
      { kind: 'topic', call: call('beta') },
      { kind: 'wrote', worker: 'hub-job' },
      { kind: 'item', id: 'tool', tool: true, worker: 'hub-job' },
    ]);
    assert.equal(again.linkOf('hub-job'), 'alpha');
    assert.deepEqual(again.get('beta')?.workers, []);
    assert.equal(again.shown('reply', { worker: 'hub-job' }, false), 'alpha');
  }
});

test('older transcript declarations cannot undo the latest assignment restored from disk', () => {
  const { tracker } = setup();
  tracker.declare(call('first', { title: 'First', workers: ['hub-job'] }));
  tracker.declare(call('second', { title: 'Second', workers: ['hub-job'] }));
  tracker.end();
  const state = tracker.state('conv');
  const again = setup().tracker;
  again.restore(state, 'conv');
  assert.equal(again.linkOf('hub-job'), 'second');
  again.replay([{ kind: 'topic', call: call('first', { workers: ['hub-job'] }) }]);
  assert.equal(again.linkOf('hub-job'), 'second');
  assert.deepEqual(again.get('first')?.workers, []);
  assert.deepEqual(again.get('second')?.workers, ['hub-job']);
});
