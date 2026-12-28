import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { optionsOf, type DecisionAnswer, type DecisionDraft } from '../shared/decisions';
import { DecisionQueue, DecisionStore } from './decisions';
import { TopicMemory } from './topicMemory';

const fixture = async (fn: (path: string) => void | Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'decisions-'));
  try {
    await fn(join(dir, 'context-memory.sqlite'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const draft = (over: Partial<DecisionDraft> = {}): DecisionDraft => ({
  kind: 'question',
  source: 'master',
  ref: '',
  title: 'Garder le nom actuel ?',
  context: ['Deux noms proposés.'],
  detail: '',
  options: optionsOf([], 'Oui', 'Non'),
  recommended: 'yes',
  reason: 'Il est déjà connu.',
  links: [],
  items: [],
  final: false,
  topic: '',
  topicTitle: '',
  repo: '',
  worker: '',
  ...over,
});

const choose = (option: string): DecisionAnswer => ({ kind: 'choose', option });
const answer = (queue: DecisionQueue, id: number, given: DecisionAnswer) => queue.decide([{ card: queue.get(id)!, answer: given }], () => {});

test('cards survive a restart, beside the topic memory and without touching its version', () =>
  fixture(async (path) => {
    const memory = new TopicMemory(path);
    let store = new DecisionStore(path);
    assert.ok(store.persistent);
    let queue = new DecisionQueue(store);
    const first = queue.add(draft()).card;
    const second = queue.add(draft({ title: 'Publier la version ?', kind: 'validation' })).card;
    assert.deepEqual([first.id, second.id], [1, 2]);
    answer(queue, first.id, choose('yes'));
    store.close();

    store = new DecisionStore(path);
    queue = new DecisionQueue(store);
    assert.deepEqual(queue.list().map((c) => [c.id, c.status]), [[2, 'open']]);
    assert.deepEqual(queue.closed(), [{ id: 1, status: 'decided', note: '', choice: 'yes', reply: '' }]);
    assert.equal(queue.get(1)?.choice, 'yes');
    assert.equal(queue.add(draft({ title: 'Une troisième question ?' })).card.id, 3);
    store.close();

    const db = new (createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(path);
    assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 2);
    db.close();
    assert.equal(memory.status.mode, 'sqlite');
    memory.close();
    const again = new TopicMemory(path);
    assert.equal(again.status.mode, 'sqlite');
    again.close();
  }));

test('a permission keeps its detail in memory only, and a row cut short is no card', () =>
  fixture(async (path) => {
    let store = new DecisionStore(path);
    const queue = new DecisionQueue(store);
    const asked = queue.add(draft({ source: 'permission', ref: 'req-1', kind: 'permission', detail: 'rm -rf build && echo synthetic' })).card;
    assert.equal(store.get(asked.id)?.detail, 'rm -rf build && echo synthetic');
    store.close();
    const db = new (createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(path);
    assert.equal(JSON.parse(String(db.prepare('SELECT body FROM decisions WHERE id=?').get(asked.id)?.body)).detail, '');
    db.prepare("INSERT INTO decisions(kind, source, status, dedupe, body, created_at) VALUES('question', 'master', 'open', 'cut', '{}', 1)").run();
    db.close();
    store = new DecisionStore(path);
    assert.deepEqual(store.all().map((c) => c.id), [asked.id]);
    store.close();
  }));

test('a file from a newer schema is left alone and the queue lives in memory', () =>
  fixture((path) => {
    const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new sqlite.DatabaseSync(path);
    db.exec('PRAGMA user_version=3');
    db.close();
    const store = new DecisionStore(path);
    assert.ok(!store.persistent);
    const queue = new DecisionQueue(store);
    assert.equal(queue.add(draft()).card.id, 1);
    assert.equal(queue.add(draft({ title: 'Une autre question ?' })).card.id, 2);
    const check = new sqlite.DatabaseSync(path);
    assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='decisions'").get()?.n, 0);
    check.close();
  }));

test('without SQLite the queue still works for the run', () => {
  const store = new DecisionStore('unused', Date.now(), () => {
    throw new Error('no sqlite');
  });
  assert.ok(!store.persistent);
  assert.equal(new DecisionQueue(store).add(draft()).card.status, 'open');
});

test('the same decision is filed once while it is open, and again once it is closed', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const first = queue.add(draft());
  const again = queue.add(draft({ title: 'garder le nom ACTUEL' }));
  assert.ok(!first.duplicate && again.duplicate);
  assert.equal(again.card.id, first.card.id);
  answer(queue, first.card.id, choose('no'));
  assert.ok(!queue.add(draft()).duplicate);
});

test('the risk is scored when the card is filed', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const card = queue.add(draft({ kind: 'validation', title: 'Push --force sur main ?' })).card;
  assert.equal(card.risk, 'high');
  assert.deepEqual(card.riskWhy, ['force', 'main']);
  assert.ok(!('final' in card));
});

test('the answers leave together, then every card is settled', () => {
  let changes = 0;
  const queue = new DecisionQueue(new DecisionStore(null), () => void changes++, () => 1000);
  const a = queue.add(draft()).card;
  const b = queue.add(draft({ title: 'Publier la version ?' })).card;
  changes = 0;
  let sent = 0;
  queue.decide([{ card: a, answer: { kind: 'reply', text: '  Plutôt le second.  ' } }, { card: b, answer: { kind: 'choose', option: 'yes', reply: ' ce soir ' } }], () => {
    sent++;
    assert.deepEqual([a, b].map((c) => queue.get(c.id)?.status), ['open', 'open']);
  });
  assert.deepEqual([sent, changes], [1, 1]);
  const shown = (id: number) => [queue.get(id)?.status, queue.get(id)?.choice, queue.get(id)?.reply, queue.get(id)?.decidedAt];
  assert.deepEqual(shown(a.id), ['decided', '', 'Plutôt le second.', 1000]);
  assert.deepEqual(shown(b.id), ['decided', 'yes', 'ce soir', 1000]);
});

test('answers that could not leave change no card', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const cards = [queue.add(draft()).card, queue.add(draft({ title: 'Publier la version ?' })).card];
  assert.throws(() => queue.decide(cards.map((card) => ({ card, answer: choose('yes') })), () => { throw new Error('master down'); }), /master down/);
  assert.deepEqual(queue.list().map((c) => c.status), ['open', 'open']);
});

test('a card an older version had put off waits again', () =>
  fixture((path) => {
    let store = new DecisionStore(path);
    const asked = new DecisionQueue(store).add(draft()).card;
    store.close();
    const db = new (createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(path);
    db.prepare("UPDATE decisions SET status='deferred' WHERE id=?").run(asked.id);
    db.close();
    store = new DecisionStore(path);
    const queue = new DecisionQueue(store);
    assert.deepEqual(queue.list().map((c) => [c.id, c.status]), [[asked.id, 'open']]);
    assert.ok(queue.add(draft()).duplicate);
    answer(queue, asked.id, choose('no'));
    store.close();
    store = new DecisionStore(path);
    assert.deepEqual(store.all().map((c) => c.status), ['decided']);
    store.close();
  }));

test('a card whose source went away expires, one its source answered is settled', () => {
  const queue = new DecisionQueue(new DecisionStore(null), () => {}, () => 5);
  const perm = queue.add(draft({ source: 'permission', kind: 'permission', ref: 'perm-1', options: [...optionsOf([], 'Autoriser', 'Refuser'), { id: 'always', label: 'Toujours' }] })).card;
  const topic = queue.add(draft({ source: 'topic', ref: 't1' })).card;
  queue.settle((c) => c.ref === 'perm-1', 'always');
  assert.deepEqual([queue.get(perm.id)?.status, queue.get(perm.id)?.choice], ['decided', 'always']);
  assert.equal(queue.expire((c) => c.source === 'topic', 'answered elsewhere'), 1);
  assert.deepEqual([queue.get(topic.id)?.status, queue.get(topic.id)?.note, queue.get(topic.id)?.decidedAt], ['expired', 'answered elsewhere', 5]);
  assert.equal(queue.expire(() => true), 0);
  assert.equal(queue.active().length, 0);
});

test('the window gets the cards that wait, without their detail, and what closed lately', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  for (let i = 0; i < 510; i++) queue.add(draft({ title: `Question numéro ${i} ?`, detail: 'long' }));
  queue.decide(queue.active().slice(0, 505).map((card) => ({ card, answer: choose('yes') })), () => {});
  const list = queue.list();
  assert.deepEqual(list.map((c) => c.id), [506, 507, 508, 509, 510]);
  assert.ok(!('detail' in list[0]) && !('dedupe' in list[0]));
  assert.equal(queue.active('master').length, 5);
  assert.equal(queue.closed().length, 500);
});

test('decisions are read again after a restart, the latest first: what was chosen, what was written, what was withdrawn', () =>
  fixture((path) => {
    let now = 1000;
    const store = new DecisionStore(path, 0);
    const queue = new DecisionQueue(store, () => {}, () => now++);
    const [name, free, gone, ask] = [draft(), draft({ title: 'Quel ton ?', topic: 'site', topicTitle: 'Site' }), draft({ title: 'On publie ?' }), draft({ title: 'rm -r ?', source: 'permission' })].map((d) => queue.add(d).card);
    queue.decide([{ card: name, answer: choose('yes') }], () => {});
    queue.decide([{ card: free, answer: { kind: 'reply', text: 'Plus simple.' } }], () => {});
    queue.expire((c) => c.id === gone.id, 'Réglé autrement.');
    queue.decide([{ card: ask, answer: choose('yes') }], () => {});
    queue.add(draft({ title: 'Encore ouverte ?' }));
    store.close();
    const again = new DecisionStore(path, 0);
    const past = new DecisionQueue(again).past();
    again.close();
    assert.deepEqual(past.map((d) => [d.title, d.decided, d.answer, d.reply, d.note]), [
      ['On publie ?', false, '', '', 'Réglé autrement.'],
      ['Quel ton ?', true, '', 'Plus simple.', ''],
      ['Garder le nom actuel ?', true, 'Oui', '', ''],
    ]);
    assert.equal(past[1].topicTitle, 'Site');
  }));

test('a hundred cards, answered in two times, are all found as they were after a restart', () =>
  fixture((path) => {
    let store = new DecisionStore(path);
    let queue = new DecisionQueue(store);
    for (let i = 1; i <= 100; i++) queue.add(draft({ title: `Question numéro ${i} ?` }));
    const reply = (id: number): DecisionAnswer => ({ kind: 'reply', text: `${'mot '.repeat(1000)}${id}` });
    const send = (ids: number[]) => queue.decide(ids.map((id) => ({ card: queue.get(id)!, answer: reply(id) })), () => {});
    const ids = Array.from({ length: 100 }, (_, i) => i + 1);
    send(ids.slice(0, 60));
    queue.expire((c) => c.id === 61, 'Retirée.');
    store.close();
    store = new DecisionStore(path);
    queue = new DecisionQueue(store);
    assert.deepEqual(queue.list().map((c) => c.id), ids.slice(61));
    assert.equal(queue.closed().length, 61);
    send(ids.slice(61));
    store.close();
    store = new DecisionStore(path);
    queue = new DecisionQueue(store);
    assert.deepEqual(queue.list(), []);
    for (const id of ids) assert.equal(store.get(id)?.reply, id === 61 ? '' : `${'mot '.repeat(1000)}${id}`);
    // The window gets enough of each to recognise its own words, not all of them.
    assert.ok(queue.closed().every((c) => c.reply.length < 220));
    store.close();
  }));

test('the window is given the very same lists until a card changes', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const { card } = queue.add(draft());
  const [open, closed] = [queue.list(), queue.closed()];
  assert.ok(queue.add(draft()).duplicate);
  assert.equal(queue.expire(() => false), 0);
  assert.ok(queue.list() === open && queue.closed() === closed);
  answer(queue, card.id, choose('yes'));
  assert.deepEqual([queue.list().length, queue.closed().length], [0, 1]);
});
