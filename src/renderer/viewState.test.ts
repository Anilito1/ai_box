import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftKeyOf, draftSession, parseViewState, readViewState, viewStateKeeper } from './viewState';

test('what the page showed comes back; anything unreadable is left out', () => {
  assert.deepEqual(parseViewState(JSON.stringify({ opened: 'w-1', topic: 'site', drafts: { master: 'Bonjour', 'w-1': '' } })), { opened: 'w-1', topic: 'site', drafts: { master: 'Bonjour' } });
  for (const raw of [null, '', '{', '3', 'null', '{"opened":4,"topic":"","drafts":["x"]}'.replace('["x"]', '{"a":1}')]) {
    assert.deepEqual(parseViewState(raw), { opened: null, topic: null, drafts: {} }, String(raw));
  }
});

test('a reload brings back what the page showed, a restart of the app the text being written alone', async () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  Object.assign(globalThis, { window: globalThis, sessionStorage: store(), localStorage: store() });
  const view = { opened: 'w-1', topic: 'site', drafts: { master: 'Bonjour' } };
  viewStateKeeper(() => view)();
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(readViewState(), view);
  Object.assign(globalThis, { sessionStorage: store() });
  assert.deepEqual(readViewState(), { opened: null, topic: null, drafts: { master: 'Bonjour' } });
});

test('a draft saved before topics had their own is the one of the whole conversation', () => {
  assert.equal(draftKeyOf('master', null), 'master');
  assert.deepEqual([draftKeyOf('master', 'export'), draftKeyOf('w-1', null)].map(draftSession), ['master', 'w-1']);
});
