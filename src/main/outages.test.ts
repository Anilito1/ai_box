import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { FAULT_WAITS_MS, type FaultKind } from '../shared/providerFault';
import { GIVE_UP_MS, Outages, TRY_EVERY_MS, type CutSession } from './outages';

// One outage per account: a single session tries, all the others wait for it and go on once the provider answers.

interface S extends CutSession { name: string }
const MIN = 60_000;
const session = (name: string): S => ({ name, faults: 0, cutSince: 0, outage: null, ownFaults: 0, cutAt: 0, resumedAt: 0, heardAt: 0 });

function setup(t: TestContext, online = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const went: { name: string; at: number }[] = [];
  const net = { online };
  const out = new Outages<S>({
    resume: (s) => (went.push({ name: s.name, at: Date.now() }), true),
    online: () => net.online,
    changed: () => undefined,
    random: () => 0.5,
  });
  t.after(() => out.stop());
  const cut = (s: S, kind: FaultKind = 'provider', model = 'opus', key = 'claude') => out.cut(s, key, model, kind);
  const pass = (ms: number) => { for (let left = ms; left > 0; left -= 1000) t.mock.timers.tick(Math.min(left, 1000)); };
  return { out, went, cut, pass, net, names: () => went.map((w) => w.name) };
}

test('a single session tries for all; it fails, the next one tries: never two at once', (t) => {
  const { cut, pass, went, names } = setup(t);
  const [a, b, c] = [session('a'), session('b'), session('c')];
  for (const s of [a, b, c]) assert.ok(cut(s));
  pass(MIN);
  assert.deepEqual(names(), ['a']);
  assert.equal(a.outage, null);
  assert.equal(b.outage?.at, null, 'no time is promised while a try is under way');
  pass(10 * MIN);
  assert.deepEqual(names(), ['a'], 'the others wait for its answer');
  cut(a);
  assert.equal(b.outage!.at! - Date.now(), TRY_EVERY_MS);
  pass(TRY_EVERY_MS);
  assert.deepEqual(names(), ['a', 'b']);
  assert.equal(went.length, 2);
});

test('the one that tries gets an answer: all the others go on, a few seconds apart', (t) => {
  const { out, cut, pass, names } = setup(t);
  const all = ['a', 'b', 'c', 'd'].map(session);
  for (const s of all) cut(s);
  pass(MIN);
  out.heard(all[0]!, 'claude', 'opus', Date.now());
  pass(4_000);
  assert.deepEqual(names(), ['a']);
  pass(12_000);
  assert.deepEqual(names(), ['a', 'b', 'c', 'd']);
});

test('an outage has no end of tries, and no session gives up on it', (t) => {
  const { cut, pass, names } = setup(t);
  const [a, b] = [session('a'), session('b')];
  cut(a);
  cut(b);
  for (let i = 0; i < 60; i++) {
    const before = names().length;
    pass(TRY_EVERY_MS);
    assert.equal(names().length, before + 1);
    assert.ok(cut(names().at(-1) === 'a' ? a : b));
  }
});

test('cut again while its provider answers: it waits longer each time, then gives up alone', (t) => {
  const { out, cut, pass, names } = setup(t);
  const [bad, good] = [session('bad'), session('good')];
  for (const wait of FAULT_WAITS_MS) {
    assert.ok(cut(bad));
    const before = names().length;
    pass(1000);
    // Another session of the same model is answered all along.
    out.heard(good, 'claude', 'opus', Date.now());
    if (wait > MIN) {
      pass(wait - 10_000);
      assert.equal(names().length, before, 'the answers of the others do not hurry it');
    }
    pass(15_000);
    assert.equal(names().length, before + 1);
    pass(1000);
  }
  assert.equal(cut(bad), null);
  pass(60 * MIN);
  assert.equal(names().length, FAULT_WAITS_MS.length);
});

test('an answer that proves nothing: asked before the cut, or of another model', (t) => {
  const { out, cut, pass, names } = setup(t);
  const [a, other] = [session('a'), session('other')];
  const before = Date.now() - 5000;
  cut(a);
  out.heard(other, 'claude', 'opus', before);
  pass(1000);
  out.heard(other, 'claude', 'haiku', Date.now());
  pass(20_000);
  assert.deepEqual(names(), []);
  out.heard(other, 'claude', 'opus', Date.now());
  pass(6000);
  assert.deepEqual(names(), ['a']);
});

test('accounts apart: the outage of one holds nothing of another', (t) => {
  const { cut, pass, names } = setup(t);
  cut(session('claude-1'));
  cut(session('gpt-1'), 'provider', 'gpt', 'openai');
  pass(MIN);
  assert.deepEqual(names().sort(), ['claude-1', 'gpt-1']);
});

test('the one that tries is stopped, or stays silent: another one tries', (t) => {
  const { out, cut, pass, names } = setup(t);
  const [a, b, c] = [session('a'), session('b'), session('c')];
  for (const s of [a, b, c]) cut(s);
  pass(MIN);
  out.leave(a);
  pass(1000);
  assert.deepEqual(names(), ['a', 'b']);
  pass(16 * MIN);
  assert.deepEqual(names(), ['a', 'b', 'c']);
});

test('offline no try is made; the network back, all go on within seconds', (t) => {
  const { out, cut, pass, names, net } = setup(t, false);
  const all = ['a', 'b', 'c'].map(session);
  for (const s of all) cut(s, 'network');
  assert.equal(all[0]!.outage!.at, null);
  pass(60 * MIN);
  assert.deepEqual(names(), []);
  net.online = true;
  out.networkBack();
  pass(5000);
  assert.deepEqual(names(), ['a', 'b', 'c']);
});

test('a session that worked for long since it went on starts its count again', (t) => {
  const { out, cut, pass } = setup(t);
  const s = session('s');
  for (let i = 0; i < 12; i++) {
    assert.ok(cut(s), `cut ${i + 1}`);
    pass(2 * MIN);
    pass(11 * MIN);
    s.heardAt = Date.now();
    out.heard(s, 'claude', 'opus', Date.now());
  }
});

test('alone on its account and cut for a whole day, a session gives up: nobody else can tell whether the provider answers', (t) => {
  const { cut, pass, went } = setup(t);
  const a = session('a');
  const since = Date.now();
  a.cutSince = since;
  while (Date.now() - since <= GIVE_UP_MS) {
    a.faults++;
    assert.ok(cut(a), `cut ${a.faults}`);
    pass(TRY_EVERY_MS * 1.25);
    assert.equal(went.length, a.faults);
  }
  a.faults++;
  assert.equal(cut(a), null);
  assert.equal(a.outage, null);
  // A computer off for a weekend: long, but hardly tried.
  const b = session('b');
  Object.assign(b, { cutSince: Date.now() - 2 * GIVE_UP_MS, faults: 3 });
  assert.ok(cut(b));
});

test('cut by the network more often than the provider has waits, then an outage of the provider: every wait is still a time', (t) => {
  const { out, cut, pass, names } = setup(t);
  const [flaky, other] = [session('flaky'), session('other')];
  // Cut four times by the network while its provider answered in between: past the number of waits of the other kind.
  for (let i = 0; i < 4; i++) {
    assert.ok(cut(flaky, 'network'));
    pass(1000);
    out.heard(flaky, 'claude', 'opus', Date.now());
  }
  assert.ok(cut(flaky, 'network'));
  assert.ok(cut(other, 'provider'));
  assert.ok(Number.isFinite(other.outage!.at), 'a time that can be told');
  const before = names().length;
  for (let i = 0; i < 10; i++) {
    pass(60_000);
    if (names().length > before) cut(other, 'provider');
  }
  assert.ok(names().length - before <= 5, `${names().length - before} tries in ten minutes`);
  // The other one leaves: the wait of the one that stays is still a wait.
  out.leave(other);
  assert.ok(Number.isFinite(flaky.outage!.at));
});
