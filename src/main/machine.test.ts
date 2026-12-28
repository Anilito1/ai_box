import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freeRam } from './machine';

test('on macOS the memory its caches give back counts as free; elsewhere the system says it already', () => {
  const available = () => 6;
  const free = () => 1;
  assert.equal(freeRam('darwin', available, free), 6);
  assert.equal(freeRam('linux', available, free), 1);
  assert.equal(freeRam('win32', available, free), 1);
  assert.equal(freeRam('darwin', null, free), 1, 'a Node.js without it');
});
