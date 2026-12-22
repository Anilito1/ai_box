import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CRASH_WINDOW_MS, PageCrashes } from './pageCrashes';

test('the page is loaded again twice, not after its third crash in five minutes', () => {
  let now = 0;
  const crashes = new PageCrashes(() => now);
  assert.equal(crashes.again(), true);
  now += 60_000;
  assert.equal(crashes.again(), true);
  now += 60_000;
  assert.equal(crashes.again(), false);
  crashes.reset();
  assert.equal(crashes.again(), true, 'the user asked for another try');
});

test('crashes far apart never add up', () => {
  let now = 0;
  const crashes = new PageCrashes(() => now);
  for (let i = 0; i < 6; i++) {
    assert.equal(crashes.again(), true);
    now += CRASH_WINDOW_MS / 2;
  }
});

test('put off, the reload is offered again when the user comes back to the window, or opens the app again', () => {
  const crashes = new PageCrashes();
  crashes.left();
  assert.equal(crashes.back(true), false, 'the page is alive');
  crashes.later();
  assert.equal(crashes.back(), false, 'the question closing gives the window the focus');
  assert.equal(crashes.back(true), true);
  crashes.left();
  assert.equal(crashes.back(), true);
  crashes.reset();
  crashes.left();
  assert.equal(crashes.back(), false);
});
