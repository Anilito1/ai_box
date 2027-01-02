import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultTarget, lastActive } from './captureTarget';

const s = (id: string, createdAt: number, busySince: number | null = null, idleSince: number | null = null) => ({ id, createdAt, busySince, idleSince });

test('the session in use comes first, then the others in view', () => {
  const all = [s('master', 1), s('w1', 2), s('w2', 3)];
  assert.equal(defaultTarget(all, ['w1', 'w2', 'master']), 'w1');
  assert.equal(defaultTarget(all, [null, 'w2', 'master']), 'w2');
  assert.equal(defaultTarget(all, [undefined, null, 'master']), 'master');
});

test('a session in view that takes no message any more is passed over', () => {
  assert.equal(defaultTarget([s('master', 1), s('w2', 3)], ['gone', 'master']), 'master');
});

test('with none in view, the last active one', () => {
  assert.equal(defaultTarget([s('old', 10, null, 50), s('working', 5, 90), s('new', 60)], []), 'working');
  assert.equal(defaultTarget([s('old', 10, null, 95), s('working', 5, 90)], [null]), 'old');
  assert.equal(lastActive(s('new', 60)), 60);
});

test('no session, no target', () => {
  assert.equal(defaultTarget([], ['master']), null);
});
