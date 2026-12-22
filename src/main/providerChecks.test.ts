import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountStatus } from '../shared/types';
import { PROOF_MS, ProviderChecks } from './providerChecks';

const ID = 'a-ali00001';
const MIN = 60_000;
const ok: AccountStatus = { ready: true, detail: 'plan.example · flash', error: '', models: ['flash'] };
const failed = (error: string): AccountStatus => ({ ready: false, detail: 'plan.example · flash', error, models: [] });

function checks() {
  const clock = { now: 1_000_000_000, answered: 0 };
  return { clock, checks: new ProviderChecks(() => clock.answered, () => clock.now) };
}

test('a check that learned nothing leaves a connected account connected, and is made again soon', () => {
  for (const error of ['rate-limited', 'http-500', 'http-503', 'network']) {
    const { clock, checks: c } = checks();
    assert.deepEqual(c.settle(ID, ok), { status: ok, unsure: false, known: true });
    clock.now += 10 * MIN;
    assert.deepEqual(c.settle(ID, failed(error)), { status: ok, unsure: true, known: true }, error);
  }
});

test('with no proof for longer than the quick checks take, the failure is told', () => {
  const { clock, checks: c } = checks();
  c.settle(ID, ok);
  clock.now += PROOF_MS;
  assert.deepEqual(c.settle(ID, failed('http-503')), { status: failed('http-503'), unsure: true, known: true });
});

test('sessions that get replies keep their account connected however long its checks fail', () => {
  const { clock, checks: c } = checks();
  for (let i = 0; i < 12; i++) {
    clock.now += 10 * MIN;
    clock.answered = clock.now - MIN;
    assert.equal(c.settle(ID, failed('rate-limited')).status.ready, true);
  }
  clock.now += PROOF_MS;
  assert.equal(c.settle(ID, failed('rate-limited')).status.ready, false, 'the replies stopped');
});

test('a refusal disconnects at once, and a later blip does not bring the account back', () => {
  const { clock, checks: c } = checks();
  c.settle(ID, ok);
  clock.now += MIN;
  assert.deepEqual(c.settle(ID, failed('unauthorized')), { status: failed('unauthorized'), unsure: false, known: true });
  clock.now += MIN;
  assert.deepEqual(c.settle(ID, failed('network')), { status: failed('network'), unsure: true, known: true });
});

test('an account no check got an answer about is not known, rather than disconnected', () => {
  const { checks: c } = checks();
  assert.deepEqual(c.settle(ID, failed('rate-limited')), { status: failed('rate-limited'), unsure: true, known: false });
});

test('a new key forgets what the old one proved, replies included', () => {
  const { clock, checks: c } = checks();
  c.settle(ID, ok);
  clock.answered = clock.now;
  assert.equal(c.answering(ID), true);
  clock.now += MIN;
  c.forget(ID);
  assert.equal(c.answering(ID), false);
  assert.equal(c.settle(ID, failed('network')).status.ready, false);
  clock.now += MIN;
  clock.answered = clock.now;
  assert.equal(c.answering(ID), true, 'a reply with the new key counts');
});

test('a reply older than a refusal does not connect the account again; a later one does', () => {
  const { clock, checks: c } = checks();
  c.settle(ID, ok);
  clock.answered = clock.now;
  clock.now += MIN;
  assert.equal(c.settle(ID, failed('unauthorized')).status.ready, false);
  clock.now += MIN;
  assert.equal(c.settle(ID, failed('rate-limited')).status.ready, false, 'the key was refused since');
  clock.answered = clock.now;
  clock.now += MIN;
  assert.equal(c.settle(ID, failed('rate-limited')).status.ready, true);
});
