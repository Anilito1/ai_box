import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseViewState } from './viewState';

test('what the page showed comes back; anything unreadable is left out', () => {
  assert.deepEqual(parseViewState(JSON.stringify({ opened: 'w-1', topic: 'site', drafts: { master: 'Bonjour', 'w-1': '' } })), { opened: 'w-1', topic: 'site', drafts: { master: 'Bonjour' } });
  for (const raw of [null, '', '{', '3', 'null', '{"opened":4,"topic":"","drafts":["x"]}'.replace('["x"]', '{"a":1}')]) {
    assert.deepEqual(parseViewState(raw), { opened: null, topic: null, drafts: {} }, String(raw));
  }
});
