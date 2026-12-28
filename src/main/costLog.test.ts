import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CostLog } from './costLog';

const u = (cost: number) => ({ cost, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

test("today's cost: kept as turns are appended, read back at start, 0 the next day", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const now = Date.now();
    const log = new CostLog(dir);
    assert.equal(log.today(now).cost, 0);
    log.append({ at: now, id: 'w', name: 'hub-w', role: 'worker', models: { a: u(1.5) }, repo: '/dev/shop' });
    log.append({ at: now - 2 * 86_400_000, id: 'w', name: 'hub-w', role: 'worker', models: { a: u(7) } }); // another day
    assert.equal(log.today(now).cost, 1.5);
    await log.read(0, now + 1); // the appends are on disk
    assert.equal(new CostLog(dir).today(now).cost, 1.5);
    assert.equal(log.today(now + 86_400_000).cost, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plan-limit readings: one line per change, per account, in a file of their own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const at = Date.UTC(2026, 10, 17, 12);
    const log = new CostLog(dir);
    const l = { fiveHourPct: 12, fiveHourResetsAt: 100, sevenDayPct: 40, sevenDayResetsAt: 200 };
    log.limits(at, 'a-1', l);
    log.limits(at + 60_000, 'a-1', l); // nothing changed
    log.limits(at + 90_000, 'a-1', { ...l, sevenDayResetsAt: 200.4 }); // the same reset, read a few tenths later
    log.limits(at + 120_000, 'a-1', { ...l, sevenDayPct: 41, fablePct: 7 });
    log.limits(at + 120_000, 'a-2', l); // another account
    await log.read(0, at + 1); // waits for the writes
    const lines = readFileSync(join(dir, 'usage', 'limits-2026-11.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
    assert.deepEqual(lines.map((x) => [x.a, x.d7, x.fb, x.r7]), [['a-1', 40, undefined, 180], ['a-1', 41, 7, 180], ['a-2', 40, undefined, 180]]);
    assert.deepEqual(await log.read(0, at + 1e9), []); // not taken for turns
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missions: logged apart from turns, read back by period, and each session\'s current one known at the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const at = Date.UTC(2026, 10, 17, 12);
    const log = new CostLog(dir);
    const ev = (t: number, mission: string, id: string, kind: 'start' | 'follow') => ({ at: t, mission, id, name: `hub-${id}`, kind, model: 'opus', effort: 'high', by: 'master' as const });
    log.mission(ev(at, 'm-1', 'w1', 'start'));
    log.mission(ev(at + 1000, 'm-1', 'w1', 'follow'));
    log.mission(ev(at + 2000, 'm-2', 'w1', 'start'));
    log.mission(ev(at + 3000, 'm-3', 'w2', 'start'));
    assert.deepEqual((await log.readMissions(at, at + 2500)).events.map((e) => e.mission), ['m-1', 'm-1', 'm-2']);
    assert.deepEqual(await log.read(0, at + 1e9), []); // not taken for turns
    assert.deepEqual([...new CostLog(dir).lastMissions(at + 5000)], [['w1', 'm-2'], ['w2', 'm-3']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('monthSpend: read once from the log, then counted as turns are appended; a new month starts afresh', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const qwen = { id: 'a-qwen0001', name: 'Qwen', provider: 'qwen' };
    const dec = new Date(2026, 11, 10, 12).getTime();
    const turn = (at: number, cost: number, input: number, unpriced = false) => ({
      at, id: 'm', name: 'hub-maitre', role: 'master' as const,
      models: { 'qwen4-max': { cost, input, output: 0, cacheRead: 0, cacheWrite: 0 } },
      provider: 'qwen', ...(unpriced ? { unpriced: ['qwen4-max'] } : {}),
    });
    const log = new CostLog(dir);
    log.append(turn(dec - 86_400_000 * 20, 9, 999)); // last month: out of the window
    log.append(turn(dec - 3_600_000, 0, 1000, true));
    await log.read(0, dec + 1);

    const first = await log.monthSpend(qwen, dec);
    assert.deepEqual([first.turns, first.usage.input, first.unpricedTokens, first.priced], [1, 1000, 1000, false]);
    assert.equal(first.from, new Date(2026, 11, 1).getTime(), 'the calendar month has its own start, whatever the log\'s');

    // A turn appended after the reading counts without a re-read; another provider does not.
    log.append(turn(dec + 60_000, 0, 500, true));
    log.append({ at: dec + 60_000, id: 'w', name: 'hub-w', role: 'worker', models: { 'claude-opus-5-5': { cost: 3, input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } }, provider: 'anthropic' });
    const second = await log.monthSpend(qwen, dec + 120_000);
    assert.deepEqual([second.turns, second.usage.input, second.unpricedTokens], [2, 1500, 1500]);
    assert.equal(second.to, dec + 120_000);

    // The next month starts from zero even though the cache holds the last one.
    const jan = new Date(2027, 0, 2, 12).getTime();
    const third = await log.monthSpend(qwen, jan);
    assert.deepEqual([third.turns, third.usage.input], [0, 0]);

    // A restart reads the same figures back from the files.
    const again = await new CostLog(dir).monthSpend(qwen, dec + 120_000);
    assert.deepEqual([again.turns, again.usage.input], [2, 1500]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('spendWithAnchor: tokens since the pasted console reading, counted as turns land; a new reading reads again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const qwen = { id: 'a-qwen0001', name: 'Qwen', provider: 'qwen' };
    const dec = new Date(2026, 11, 10, 12).getTime();
    const turn = (at: number, input: number, provider = 'qwen') => ({
      at, id: 'm', name: 'hub-maitre', role: 'master' as const,
      models: { 'qwen4-max': { cost: 0, input, output: 0, cacheRead: 0, cacheWrite: 0 } }, provider,
    });
    const log = new CostLog(dir);
    log.append(turn(dec - 7_200_000, 1000)); // before the reading: not "since"
    log.append(turn(dec - 3_600_000, 500));
    log.append(turn(dec - 3_600_000, 9999, 'anthropic')); // another provider never counts
    await log.read(0, dec + 1);
    const anchor = { pct: 11.17, at: dec - 5_400_000, resetDay: 2 };

    const first = await log.spendWithAnchor(qwen, anchor, 'https://console.example/plan', dec);
    assert.deepEqual([first.anchor?.pct, first.sinceTokens, first.sinceWeight, first.consoleUrl], [11.17, 500, 500, 'https://console.example/plan']);
    assert.equal(first.resetAt, new Date(Date.UTC(2027, 0, 1, 16)).getTime());
    assert.equal(first.anchorStale, false);

    // A turn after the reading counts without a re-read; one before it, or another provider's, does not.
    log.append(turn(dec + 60_000, 200));
    log.append(turn(dec - 7_200_000, 8888));
    log.append(turn(dec + 90_000, 8888, 'anthropic'));
    const second = await log.spendWithAnchor(qwen, anchor, undefined, dec + 120_000);
    assert.equal(second.sinceTokens, 700);

    // A turn spent after the reading but logged after the first count (it was still under way then): counts too.
    log.append(turn(dec - 120_000, 300));
    const late = await log.spendWithAnchor(qwen, anchor, undefined, dec + 180_000);
    assert.deepEqual([late.sinceTokens, late.sinceWeight], [1000, 1000]);

    // A new reading (another moment) reads the log again from that moment.
    const moved = await log.spendWithAnchor(qwen, { ...anchor, at: dec }, undefined, dec + 120_000);
    assert.deepEqual([moved.sinceTokens, moved.sinceWeight], [200, 200]);

    // No anchor: the plain month spend, no since figure.
    const none = await log.spendWithAnchor(qwen, null, undefined, dec + 120_000);
    assert.deepEqual([none.anchor, none.sinceTokens], [undefined, undefined]);

    // The reset has passed: the reading is the last cycle's, said as such.
    const jan = new Date(2027, 0, 3, 12).getTime();
    const stale = await log.spendWithAnchor(qwen, anchor, undefined, jan);
    assert.equal(stale.anchorStale, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('calibrate: a second reading of the cycle sets the rate from the turns between, weighed as the plan bills them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-costlog-'));
  try {
    const t0 = Date.parse('2026-12-15T11:10:51Z');
    const log = new CostLog(dir);
    const models = { 'deepseek-v4.1-flash-1214': { cost: 0, input: 1.15e6, output: 0.62e6, cacheRead: 75.59e6, cacheWrite: 0 } };
    log.append({ at: t0 + 3_600_000, id: 'w', name: 'w', role: 'worker', models, provider: 'qwen' });
    log.append({ at: t0 + 3_600_000, id: 'w', name: 'w', role: 'worker', models, provider: 'anthropic' });
    const first = await log.calibrate(undefined, { pct: 31.29, at: t0, resetDay: 2 }, 'qwen');
    assert.equal(first.weightedRate, undefined);
    const second = await log.calibrate(first, { pct: 31.81, at: Date.parse('2026-12-15T13:05:10Z'), resetDay: 2 }, 'qwen');
    assert.equal(Math.round(second.weightedRate! * 1e4), 418);
    // Saved again unchanged: the rate stays.
    assert.equal((await log.calibrate(second, { ...second, weightedRate: undefined }, 'qwen')).weightedRate, second.weightedRate);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
