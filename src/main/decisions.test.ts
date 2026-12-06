import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { optionsOf, type DecisionAction, type DecisionDraft } from '../shared/decisions';
import { DecisionQueue, DecisionStore, plainResult, type DecisionHandler, type StoredCard } from './decisions';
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
  declaredRisk: 'low',
  topic: '',
  topicTitle: '',
  repo: '',
  worker: '',
  answerTo: 'master',
  ...over,
});

/** A source that records what it is asked and answers plainly. */
const recorder = () => {
  const seen: [number, DecisionAction][] = [];
  let flushed = 0;
  const handler: DecisionHandler = {
    apply: (card: StoredCard, action: DecisionAction) => {
      seen.push([card.id, action]);
      return plainResult(action);
    },
    flush: () => void flushed++,
  };
  return { handler, seen, flushes: () => flushed };
};

test('cards survive a restart, beside the topic memory and without touching its version', () =>
  fixture(async (path) => {
    const memory = new TopicMemory(path);
    let store = new DecisionStore(path);
    assert.ok(store.persistent);
    let queue = new DecisionQueue(store);
    const { handler } = recorder();
    queue.register('master', handler);
    const first = queue.add(draft()).card;
    const second = queue.add(draft({ title: 'Publier la version ?', kind: 'validation' })).card;
    assert.deepEqual([first.id, second.id], [1, 2]);
    await queue.act([{ id: first.id, action: { kind: 'choose', option: 'yes' } }]);
    store.close();

    store = new DecisionStore(path);
    queue = new DecisionQueue(store);
    assert.deepEqual(queue.list().map((c) => [c.id, c.status, c.choice]), [[2, 'open', ''], [1, 'decided', 'yes']]);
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

test('the same decision is filed once while it is open, and again once it is closed', async () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  queue.register('master', recorder().handler);
  const first = queue.add(draft());
  const again = queue.add(draft({ title: 'garder le nom ACTUEL' }));
  assert.ok(!first.duplicate && again.duplicate);
  assert.equal(again.card.id, first.card.id);
  await queue.act([{ id: first.card.id, action: { kind: 'choose', option: 'no' } }]);
  assert.ok(!queue.add(draft()).duplicate);
});

test('the risk is scored when the card is filed', () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const card = queue.add(draft({ kind: 'validation', title: 'Push --force sur main ?', declaredRisk: 'low' })).card;
  assert.equal(card.risk, 'high');
  assert.deepEqual(card.riskWhy, ['force', 'main']);
});

test('an action goes to the handler of the card source and settles the card', async () => {
  let changes = 0;
  const queue = new DecisionQueue(new DecisionStore(null), () => void changes++, () => 1000);
  const master = recorder();
  const other = recorder();
  queue.register('master', master.handler);
  queue.register('pot', other.handler);
  const a = queue.add(draft()).card;
  const b = queue.add(draft({ source: 'pot', kind: 'pot', ref: 'pot-7', items: [{ ref: 'i1', title: 'Idée 1' }, { ref: 'i2', title: 'Idée 2' }] })).card;
  const results = await queue.act([
    { id: a.id, action: { kind: 'reply', text: '  Plutôt le second.  ' } },
    { id: b.id, action: { kind: 'later' } },
  ]);
  assert.deepEqual(results, [{ id: a.id, ok: true }, { id: b.id, ok: true }]);
  assert.deepEqual(master.seen.map(([id, action]) => [id, action.kind]), [[a.id, 'reply']]);
  assert.deepEqual(other.seen.map(([id, action]) => [id, action.kind]), [[b.id, 'later']]);
  assert.deepEqual([master.flushes(), other.flushes()], [1, 1]);
  assert.deepEqual([queue.get(a.id)?.status, queue.get(a.id)?.reply, queue.get(a.id)?.decidedAt], ['decided', 'Plutôt le second.', 1000]);
  assert.equal(queue.get(b.id)?.status, 'deferred');
  await queue.act([{ id: b.id, action: { kind: 'reopen' } }]);
  assert.equal(queue.get(b.id)?.status, 'open');
  assert.ok(changes >= 4);
});

test('what cannot be done is refused with its reason and leaves the card as it was', async () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  const master = recorder();
  queue.register('master', master.handler);
  queue.register('broken', {
    apply: () => {
      throw new Error('worker gone');
    },
  });
  const plain = queue.add(draft()).card;
  const risky = queue.add(draft({ title: 'Supprimer la base de production ?', declaredRisk: 'high' })).card;
  const orphan = queue.add(draft({ source: 'nobody', ref: 'x' })).card;
  const broken = queue.add(draft({ source: 'broken', ref: 'y' })).card;
  const act = async (id: number, action: DecisionAction) => (await queue.act([{ id, action }]))[0];
  assert.deepEqual(await act(99, { kind: 'later' }), { id: 99, ok: false, error: 'gone' });
  assert.deepEqual(await act(plain.id, { kind: 'choose', option: 'maybe' }), { id: plain.id, ok: false, error: 'option' });
  assert.deepEqual(await act(plain.id, { kind: 'reply', text: '   ' }), { id: plain.id, ok: false, error: 'empty' });
  assert.deepEqual(await act(plain.id, { kind: 'reopen' }), { id: plain.id, ok: false, error: 'closed' });
  assert.deepEqual(await act(risky.id, { kind: 'choose', option: 'yes' }), { id: risky.id, ok: false, error: 'look' });
  assert.deepEqual(await act(orphan.id, { kind: 'later' }), { id: orphan.id, ok: false, error: 'source' });
  assert.deepEqual(await act(broken.id, { kind: 'later' }), { id: broken.id, ok: false, error: 'failed', detail: 'worker gone' });
  assert.equal(master.seen.length, 0);
  assert.deepEqual([plain, risky, orphan, broken].map((c) => queue.get(c.id)?.status), ['open', 'open', 'open', 'open']);

  // Refusing a high-risk card needs no look; approving it does.
  queue.viewed(risky.id);
  assert.deepEqual(await act(risky.id, { kind: 'choose', option: 'yes' }), { id: risky.id, ok: true });
  assert.deepEqual(await act(risky.id, { kind: 'choose', option: 'no' }), { id: risky.id, ok: false, error: 'closed' });
});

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

test('the window gets the active cards and the last closed ones, without their detail', async () => {
  const queue = new DecisionQueue(new DecisionStore(null));
  queue.register('master', recorder().handler);
  for (let i = 0; i < 40; i++) queue.add(draft({ title: `Question numéro ${i} ?`, detail: 'long' }));
  await queue.act(queue.active().slice(0, 35).map((c) => ({ id: c.id, action: { kind: 'choose', option: 'yes' } as DecisionAction })));
  const list = queue.list();
  assert.equal(list.filter((c) => c.status === 'open').length, 5);
  assert.equal(list.length, 20);
  assert.ok(!('detail' in list[0]) && !('dedupe' in list[0]));
  assert.equal(queue.active('master').length, 5);
});
