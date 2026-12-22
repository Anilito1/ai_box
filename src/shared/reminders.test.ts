import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missed, nextRun, rung, sync } from './reminders';

const at = (month: number, day: number, h: number, m: number, year = 2026) => new Date(year, month - 1, day, h, m).getTime();
const NOW = at(12, 22, 16, 40); // A Tuesday.

test('the next run of a cron: one date, steps, weekdays, next year, and nothing for what is no cron', () => {
  assert.equal(nextRun('13 17 22 12 *', NOW), at(12, 22, 17, 13));
  assert.equal(nextRun('40 16 * * *', NOW), at(12, 23, 16, 40), 'strictly after');
  assert.equal(nextRun('*/20 * * * *', NOW), at(12, 22, 17, 0));
  assert.equal(nextRun('7,27,47 9-17/4 * * *', NOW), at(12, 22, 17, 7));
  assert.equal(nextRun('0 9 * * 1-5', at(12, 25, 10, 0)), at(12, 28, 9, 0));
  assert.equal(nextRun('0 9 * * 7', NOW), at(12, 27, 9, 0));
  assert.equal(nextRun('0 9 25 * 3', NOW), at(12, 23, 9, 0), 'a date or a weekday');
  assert.equal(nextRun('0 8 2 1 *', NOW), at(1, 2, 8, 0, 2027));
  for (const bad of ['', 'soon', '61 * * * *', '* * * *', '5-2 * * * *', '*/0 * * * *', '0 0 31 2 *']) assert.equal(nextRun(bad, NOW), null, bad);
});

test('a list said again keeps the date of a one-shot, so its time going by is seen', () => {
  const once = { id: '413d6e3d', cron: '13 17 22 12 *', recurring: false, prompt: 'Look at the CI' };
  const loop = { id: 'loop', cron: '*/20 * * * *', recurring: true, prompt: 'Round' };
  const known = sync([], [once, loop], NOW);
  const later = at(12, 22, 18, 42);
  assert.deepEqual(missed(known, NOW), []);
  assert.deepEqual(missed(known, later).map((r) => r.id), ['413d6e3d']);
  assert.deepEqual(sync(known, [once, loop], later).map((r) => r.at), [at(12, 22, 17, 13), at(12, 22, 19, 0)]);
  assert.deepEqual(sync(known, [], later), []);
  assert.equal(sync(known, [{ ...once, prompt: 'Look… [+8 chars]' }], NOW)[0].prompt, 'Look at the CI', 'the list cuts long texts');
});

test('one that rings is no longer due, even early; a loop goes on, and of two alike the first goes', () => {
  const reminder = (id: string, cron: string, recurring = false) => ({ id, cron, recurring, prompt: 'Look at the CI' });
  const known = sync([], [reminder('late', '30 18 22 12 *'), reminder('soon', '13 17 22 12 *'), reminder('loop', '*/20 * * * *', true)], NOW);
  assert.deepEqual(rung(known, 'Look at the CI\n').map((r) => r.id), ['late', 'loop']);
  assert.deepEqual(rung(known, 'Something else'), known);
});
