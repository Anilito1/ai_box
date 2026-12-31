import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_FILTERS, parseCategory, parseFilters, periodBounds, pacer } from './tokens';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 5, 10, 12);

test("the 5 h window and the week are the plan's own while its reset is ahead", () => {
  const reset = (NOW + 2 * HOUR) / 1000;
  assert.deepEqual(periodBounds('window5h', NOW, { fiveHour: reset, sevenDay: null }), { from: NOW - 3 * HOUR, to: NOW + HOUR, plan: true });
  // Past, unknown or too far ahead to be this window's: the last 5 hours.
  for (const stale of [(NOW - HOUR) / 1000, null, (NOW + 9 * HOUR) / 1000]) assert.deepEqual(periodBounds('window5h', NOW, { fiveHour: stale, sevenDay: null }), { from: NOW - 5 * HOUR, to: NOW + HOUR, plan: false });
  assert.equal(periodBounds('week', NOW, { fiveHour: null, sevenDay: null }).from, NOW - 7 * 24 * HOUR);
  assert.equal(periodBounds('all', NOW, { fiveHour: null, sevenDay: null }).from, 0);
});

test('what a page asks with is kept only when it is one of the filters', () => {
  assert.deepEqual(parseFilters(null), NO_FILTERS);
  assert.deepEqual(parseFilters({ period: 'year', role: 'admin', name: 5, model: 'x'.repeat(500), splitAgents: 'yes' }), NO_FILTERS);
  assert.equal(parseFilters({ period: 'week', role: 'worker' }).role, 'worker');
  assert.equal(parseCategory('mcp:demo'), 'mcp:demo');
  assert.equal(parseCategory('commands'), 'commands');
  assert.equal(parseCategory('mcp:'), null);
  assert.equal(parseCategory("'; DROP TABLE buckets"), null);
});

test('a question still out is not asked again on top of itself, and is asked once more after', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const answers: (() => void)[] = [];
  const pace = pacer(() => new Promise<void>((resolve) => answers.push(resolve)), 100);
  const first = pace.ask();
  for (let i = 0; i < 5; i++) {
    pace.more();
    t.mock.timers.tick(100);
  }
  assert.equal(answers.length, 1, 'however long it takes');
  answers[0]();
  await first;
  t.mock.timers.tick(100);
  assert.equal(answers.length, 2);
  pace.stop();
  pace.more();
  answers[1]();
  pace.stop();
  t.mock.timers.tick(1000);
  assert.equal(answers.length, 2, 'nothing after the screen closed');
});

