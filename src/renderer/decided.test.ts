import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionView } from '../shared/types';

test('the way back is told as it goes: an extra instance takes the master’s pick before its post’s', async () => {
  // The texts' module reads the page's language as it loads.
  Object.assign(globalThis, { window: globalThis, location: { search: '' }, document: { documentElement: {} }, localStorage: { getItem: () => null, setItem: () => undefined } });
  const { backHint } = await import('./decided');
  const s = { role: 'worker', userOpened: false, post: null, instance: null } as unknown as SessionView;
  assert.equal(backHint({ ...s, post: { id: 'p-1', order: 0, description: '' } }), 'decided.back.worker');
  assert.equal(backHint({ ...s, instance: { postId: 'p-1', post: 'api', topic: 'login' } }), 'decided.back.instance');
  assert.equal(backHint(s), 'decided.back.adhoc');
  assert.equal(backHint({ ...s, userOpened: true }), 'decided.back.own');
});
