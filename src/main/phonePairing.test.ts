import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PhonePairing } from './phonePairing';
import type { AgentPhones } from './providers/types';

function fake(over: Partial<AgentPhones> = {}, until = () => Date.now() + 60_000) {
  const told: string[] = [];
  const st = { phones: [] as { id: string; name: string; seen: number }[], claimed: false, codes: 0, asked: 0 };
  const phones: AgentPhones = {
    computer: () => 'Demo computer',
    list: async () => [...st.phones],
    pair: async () => ({ code: `CODE-${++st.codes}`, until: until() }),
    paired: async () => (st.asked++, st.claimed),
    remove: async (id) => void (st.phones = st.phones.filter((p) => p.id !== id)),
    giveUp: () => undefined,
    ...over,
  };
  const pairing = new PhonePairing(phones, { changed: () => undefined, paired: () => told.push('paired'), failed: () => told.push('failed') }, 5);
  return { pairing, st, told };
}
const PHONE = { id: 'p1', name: 'Test phone', seen: 0 };
const until = async (test: () => boolean) => {
  for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(test(), 'nothing came');
};

test('turned on with no phone yet: a code at once, then the phone that used it', async (t) => {
  const { pairing, st, told } = fake();
  t.after(() => pairing.end());
  await pairing.read(true);
  assert.equal(pairing.view.code, 'CODE-1');
  st.phones = [PHONE];
  st.claimed = true;
  await until(() => pairing.view.list?.length === 1);
  assert.equal(pairing.view.pairing, 'paired');
  assert.equal(pairing.view.code, '', 'a code used is no longer shown');
  assert.deepEqual(told, ['paired']);
});

test('a phone paired before: no new code, at any start', async () => {
  const { pairing, st } = fake();
  st.phones = [PHONE];
  await pairing.read(true);
  assert.equal(st.codes, 0);
  assert.deepEqual(pairing.view.list, [PHONE]);
});

test('kept on by the setting: the phones are read, no code is made unasked', async () => {
  const { pairing, st } = fake();
  await pairing.read();
  assert.equal(st.codes, 0);
  assert.deepEqual(pairing.view.list, []);
});

test('a code not used in time goes away, and nothing more is asked about it', async (t) => {
  const { pairing, st } = fake({}, () => Date.now() + 20);
  t.after(() => pairing.end());
  await pairing.code();
  await until(() => pairing.view.pairing === 'expired');
  assert.equal(pairing.view.code, '');
  const asked = st.asked;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(st.asked, asked);
});

test('a new code replaces the one on screen; what is said of the old one no longer counts', async (t) => {
  const { pairing, st } = fake();
  t.after(() => pairing.end());
  await Promise.all([pairing.code(), pairing.code()]);
  assert.equal(st.codes, 2);
  assert.equal(pairing.view.code, 'CODE-2');
});

test('ChatGPT does not answer: said, with a way to ask again', async () => {
  const { pairing, told } = fake({ list: async () => Promise.reject(new Error('offline')), pair: async () => Promise.reject(new Error('offline')) });
  await pairing.read(true);
  assert.equal(pairing.view.unread, true);
  await pairing.code();
  assert.equal(pairing.view.pairing, 'failed');
  assert.deepEqual(told, ['failed', 'failed']);
});

test('the phone just paired is removed: it is no longer said to be connected', async (t) => {
  const { pairing, st } = fake();
  t.after(() => pairing.end());
  await pairing.read(true);
  st.phones = [PHONE];
  st.claimed = true;
  await until(() => pairing.view.pairing === 'paired');
  await pairing.remove('p1');
  assert.equal(pairing.view.pairing, '');
  assert.deepEqual(pairing.view.list, []);
});

test('a phone removed leaves the list', async () => {
  const { pairing, st } = fake();
  st.phones = [PHONE, { ...PHONE, id: 'p2' }];
  await pairing.read();
  await pairing.remove('p1');
  assert.deepEqual(pairing.view.list?.map((p) => p.id), ['p2']);
});

test('ended: the code is asked about no more, and nothing changes the view', async () => {
  const { pairing, st, told } = fake();
  await pairing.code();
  pairing.end();
  st.claimed = true;
  const asked = st.asked;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(st.asked, asked);
  assert.deepEqual(told, []);
});
