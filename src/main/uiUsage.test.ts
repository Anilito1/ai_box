import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DAYS_KEPT, dayKey, dayText, emptyDay, lastDays } from '../shared/uiUsage';
import { UiUsage } from './uiUsage';

const BATCH = { uses: { 'nav.ideas': 1 }, views: { 'ideas.list': { opens: 1, ms: 5_000 } } };

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'ui-usage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A clock the test sets, starting on 31 January 2027 at noon. */
function clock() {
  let at = new Date(2027, 0, 31, 12).getTime();
  return { now: () => at, to: (d: Date) => (at = d.getTime()) };
}

test('switched off, nothing is written, not even the folder', async (t) => {
  const data = folder(t);
  const u = new UiUsage(data, false, clock().now);
  u.add(BATCH);
  u.flush();
  u.stop();
  assert.deepEqual(readdirSync(data), []);
  assert.deepEqual(await u.days(), []);
  const report = await u.report();
  assert.equal(report.on, false);
  assert.equal(report.since, null);
});

test('switched off on the way, it keeps what was counted and counts no more', async (t) => {
  const u = new UiUsage(folder(t), true, clock().now);
  u.add(BATCH);
  u.set(false);
  const file = join(u.dir, '2027-01-31.json');
  const before = readFileSync(file, 'utf8');
  u.add(BATCH);
  u.stop();
  assert.equal(readFileSync(file, 'utf8'), before);
  u.set(true);
  u.add(BATCH);
  assert.equal((await u.days())[0].uses['nav.ideas'], 2);
  u.stop();
});

test('closing the app saves the last counts, and the next start goes on from them', async (t) => {
  const data = folder(t);
  const first = new UiUsage(data, true, clock().now);
  first.add(BATCH);
  first.add(BATCH);
  assert.equal(existsSync(first.dir), false, 'saves are grouped');
  first.stop();
  const second = new UiUsage(data, true, clock().now);
  second.add(BATCH);
  second.stop();
  const [d] = await new UiUsage(data, true, clock().now).days();
  assert.equal(d.uses['nav.ideas'], 3);
  assert.deepEqual(d.views['ideas.list'], { opens: 3, ms: 15_000 });
  assert.equal(d.launches, 2);
  assert.deepEqual(readdirSync(second.dir), ['2027-01-31.json']);
});

test('nothing but ids of the code reaches the disk', (t) => {
  const u = new UiUsage(folder(t), true, clock().now);
  u.add({ uses: { 'nav.ideas': 1, 'Refund Alice Martin': 1, '/home/user/shop': 1 }, views: {}, title: 'Refund Alice' });
  u.stop();
  assert.deepEqual(JSON.parse(readFileSync(join(u.dir, '2027-01-31.json'), 'utf8')), { version: 1, day: '2027-01-31', launches: 1, uses: { 'nav.ideas': 1 }, views: {} });
});

test('each local day has its file', async (t) => {
  const at = clock();
  const u = new UiUsage(folder(t), true, at.now);
  at.to(new Date(2027, 0, 31, 23, 59));
  u.add(BATCH);
  at.to(new Date(2027, 1, 1, 0, 1));
  u.add({ uses: { 'nav.purge': 1 }, views: {} });
  u.stop();
  const days = await u.days();
  assert.deepEqual(days.map((d) => [d.day, { ...d.uses }]), [['2027-01-31', { 'nav.ideas': 1 }], ['2027-02-01', { 'nav.purge': 1 }]]);
});

test('the days too old go, and only them', async (t) => {
  const data = folder(t);
  const at = clock();
  const dir = join(data, 'ui-usage');
  mkdirSync(dir);
  const kept = lastDays(DAYS_KEPT, at.now())[0];
  const old = dayKey(new Date(2025, 0, 1, 12).getTime());
  for (const day of [old, kept]) writeFileSync(join(dir, `${day}.json`), dayText({ ...emptyDay(day), launches: 1, uses: { 'nav.mcp': 1 } }));
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  const u = new UiUsage(data, true, at.now);
  u.add(BATCH);
  u.stop();
  for (let i = 0; i < 100 && existsSync(join(dir, `${old}.json`)); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(readdirSync(dir).sort(), [`${kept}.json`, '2027-01-31.json', 'notes.txt'].sort());
});

test('erasing takes all of it, what is not saved yet included', async (t) => {
  const data = folder(t);
  const u = new UiUsage(data, true, clock().now);
  u.add(BATCH);
  u.flush();
  u.add(BATCH);
  await u.clear();
  assert.deepEqual(readdirSync(data), []);
  assert.equal((await u.report()).since, null);
  u.add(BATCH);
  u.stop();
  assert.equal((await u.days())[0].uses['nav.ideas'], 1);
});

test('what the page sends while everything is being erased brings nothing back', async (t) => {
  const data = folder(t);
  const u = new UiUsage(data, true, clock().now);
  u.add(BATCH);
  u.flush();
  const erased = u.clear();
  u.add(BATCH);
  const again = u.clear();
  u.add(BATCH);
  await Promise.all([erased, again]);
  u.stop();
  assert.deepEqual(readdirSync(data), []);
  // Erased, the count goes on.
  u.add(BATCH);
  u.stop();
  assert.equal((await u.days())[0].uses['nav.ideas'], 1);
});

test('a day that cannot be read for a moment is not taken for a new one', async (t) => {
  const data = folder(t);
  const before = new UiUsage(data, true, clock().now);
  before.add(BATCH);
  before.stop();
  const file = join(before.dir, '2027-01-31.json');
  const kept = readFileSync(file, 'utf8');

  const said = t.mock.method(console, 'error', () => undefined);
  const read = t.mock.method(fs, 'readFileSync', () => {
    throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  });
  syncBuiltinESMExports();
  const u = new UiUsage(data, true, clock().now);
  try {
    u.add(BATCH);
    u.stop();
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(said.mock.callCount(), 1);
  assert.equal(readFileSync(file, 'utf8'), kept);
  // Readable again, it goes on from what it held.
  u.add(BATCH);
  u.stop();
  assert.equal((await u.days())[0].uses['nav.ideas'], 2);
});

test('a file of another\'s in the folder is left alone', async (t) => {
  const u = new UiUsage(folder(t), true, clock().now);
  u.add(BATCH);
  u.flush();
  writeFileSync(join(u.dir, 'notes.txt'), 'mine');
  await u.clear();
  assert.deepEqual(readdirSync(u.dir), ['notes.txt']);
});

test('a folder that cannot be written does not stop the app', (t) => {
  const data = folder(t);
  writeFileSync(join(data, 'ui-usage'), 'a file where the folder goes');
  t.mock.method(console, 'error', () => undefined);
  const u = new UiUsage(data, true, clock().now);
  u.add(BATCH);
  assert.doesNotThrow(() => u.stop());
});
