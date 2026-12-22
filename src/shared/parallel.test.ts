import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capReached, firstFree, isParallel, NO_LIMIT, PARALLEL_LIMITS, parallelFromFile, parallelToFile } from './parallel';

/** The check of the versions from before "no limit": what they refuse puts both limits back to 3 and 8. */
const olderAccepts = (v: { perPost: number; maxWorkers: number }) =>
  Number.isInteger(v.perPost) && v.perPost >= 1 && v.perPost <= 5 && Number.isInteger(v.maxWorkers) && v.maxWorkers >= 1 && v.maxWorkers <= 20;

test('a limit is a number of its range, or 0 for none', () => {
  for (const ok of [{ perPost: 5, maxWorkers: 20 }, { perPost: 1, maxWorkers: 1 }, { perPost: NO_LIMIT, maxWorkers: NO_LIMIT }, { perPost: 3, maxWorkers: NO_LIMIT }]) assert.equal(isParallel(ok), true);
  for (const bad of [{ perPost: 6, maxWorkers: 20 }, { perPost: 5, maxWorkers: 21 }, { perPost: -1, maxWorkers: 8 }, { perPost: 3, maxWorkers: null }, { perPost: 3 }, { perPost: '0', maxWorkers: 8 }, null]) assert.equal(isParallel(bad), false);
});

test('without a limit, no number of workers is refused; each limit works alone', () => {
  assert.equal(capReached({ maxWorkers: NO_LIMIT, running: 500, perPost: NO_LIMIT, instances: 500 }), null);
  assert.equal(capReached({ maxWorkers: NO_LIMIT, running: 40, perPost: 5, instances: 5 }), 'post');
  assert.equal(capReached({ maxWorkers: 20, running: 20, perPost: NO_LIMIT, instances: 20 }), 'workers');
  assert.equal(capReached({ maxWorkers: 20, running: 19, perPost: 5, instances: 4 }), null);
});

test('in the file, an older version always finds two numbers it accepts', () => {
  for (const p of [{ perPost: 5, maxWorkers: 20 }, { perPost: NO_LIMIT, maxWorkers: NO_LIMIT }, { perPost: 2, maxWorkers: NO_LIMIT }, { perPost: NO_LIMIT, maxWorkers: 12 }]) {
    const file = JSON.parse(JSON.stringify(parallelToFile(p)));
    assert.equal(olderAccepts(file), true);
    const back = parallelFromFile(file);
    assert.equal(isParallel(back), true);
    assert.deepEqual({ perPost: (back as typeof p).perPost, maxWorkers: (back as typeof p).maxWorkers }, p);
  }
  assert.deepEqual(parallelToFile({ perPost: 5, maxWorkers: 20 }), { perPost: 5, maxWorkers: 20 });
  assert.equal(PARALLEL_LIMITS.maxWorkers.max, 20);
});

test('a name is found however many are taken', () => {
  const taken = new Set(['work', ...Array.from({ length: 249 }, (_, i) => `work-${i + 2}`)]);
  assert.equal(firstFree('work', (n) => taken.has(n)), 'work-251');
  assert.equal(firstFree('agenda', (n) => taken.has(n)), 'agenda');
});
