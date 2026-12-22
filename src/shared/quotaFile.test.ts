import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotaWeight, type AccountSpend } from './costs';
import { calibratedRate, closedFigures, lastQuotaReset, QUOTA_STALE_MS, quotaFigures } from './quotaFile';
import type { TokenPlanWindow } from './tokenPlan';
import type { QuotaAnchor } from './types';
import { usageFailed, usageRead } from './usage';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const S = NOW / 1000;
const LIMITS = { fiveHourPct: 12.4, fiveHourResetsAt: S + 3600, sevenDayPct: 40.6, sevenDayResetsAt: S + 3 * 86400 };

const spend = (anchor?: QuotaAnchor, sinceWeight = 0, anchorStale = false): AccountSpend => ({
  id: 'a',
  name: 'Qwen',
  provider: 'qwen',
  from: 0,
  to: NOW,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  turns: 0,
  unpricedTokens: 0,
  priced: false,
  ...(anchor ? { anchor, sinceTokens: sinceWeight * 6, sinceWeight, anchorStale } : {}),
});

test('Claude gives its week, Codex its 5 h and its week, rounded, with ISO resets', () => {
  const f = quotaFigures({ claude: usageRead(LIMITS, NOW - 60_000), openai: usageRead(LIMITS, NOW - 60_000) }, NOW);
  assert.deepEqual(f.claude, { pct: 41, window: '7d', resets_at: new Date((S + 3 * 86400) * 1000).toISOString(), ok: true });
  assert.deepEqual(f.openai, { pct_5h: 12, resets_5h_at: new Date((S + 3600) * 1000).toISOString(), pct_7d: 41, resets_7d_at: new Date((S + 3 * 86400) * 1000).toISOString(), ok: true });
});

test('a figure never read, too old, of an ended window or of an account without plan limits is not claimed', () => {
  assert.deepEqual(quotaFigures({}, NOW).claude, { ok: false, reason: 'not read yet' });
  assert.deepEqual(quotaFigures({ claude: usageRead(LIMITS, NOW - QUOTA_STALE_MS - 1) }, NOW).claude, { ok: false, reason: 'stale' });
  assert.deepEqual(quotaFigures({ claude: usageRead(null, NOW) }, NOW).claude, { ok: false, reason: 'no plan limits' });
  assert.deepEqual(quotaFigures({ claude: usageFailed(undefined) }, NOW).claude, { ok: false, reason: 'read failed' });
  const ended = usageRead({ ...LIMITS, fiveHourResetsAt: S - 1 }, NOW - 60_000);
  assert.equal(quotaFigures({ openai: ended }, NOW).openai.ok, false, 'the 5 h window ended since: its figure is the last one');
  assert.equal(quotaFigures({ claude: ended }, NOW).claude.ok, true, 'Claude only needs its week');
});

test('a failed reading keeps the last good one while it is fresh', () => {
  const f = quotaFigures({ claude: usageFailed(usageRead(LIMITS, NOW - 60_000)) }, NOW);
  assert.equal(f.claude.ok, true);
});

test('the Token Plan adds the turns spent since the console reading, as the plan bills them, at the calibrated rate', () => {
  const at = Date.parse('2026-12-15T11:10:51Z');
  const anchor: QuotaAnchor = { pct: 31.29, at, resetDay: 2, weightedRate: 0.5, planEnd: Date.parse('2027-01-01T16:00:00Z') };
  const f = quotaFigures({ deepseek: spend(anchor, 10e6) }, NOW);
  assert.deepEqual(f.deepseek, { pct: 36, window: 'month', resets_at: '2027-01-01T16:00:00.000Z', plan_ends_at: '2027-01-01T16:00:00.000Z', estimated: true, ok: true });
  const fresh = quotaFigures({ deepseek: spend({ ...anchor, weightedRate: undefined }, 0) }, NOW).deepseek;
  assert.equal(fresh.ok && fresh.pct === 31 && !fresh.estimated, true, 'at the reading itself, the console figure as is');
});

test('the Token Plan says nothing without a reading, a reset day, or after the plan ended', () => {
  const anchor: QuotaAnchor = { pct: 31.29, at: NOW - 3600_000, resetDay: 2 };
  assert.deepEqual(quotaFigures({ deepseek: null }, NOW).deepseek, { ok: false, reason: 'no account' });
  assert.deepEqual(quotaFigures({ deepseek: spend() }, NOW).deepseek, { ok: false, reason: 'no console reading' });
  assert.deepEqual(quotaFigures({ deepseek: spend({ ...anchor, resetDay: 0 }) }, NOW).deepseek, { ok: false, reason: 'no reset day' });
  assert.deepEqual(quotaFigures({ deepseek: spend({ ...anchor, planEnd: NOW - 1 }) }, NOW).deepseek, { ok: false, reason: 'plan ended' });
});

test('past the reading reset, only a calibrated rate tells the new cycle', () => {
  const anchor: QuotaAnchor = { pct: 80, at: Date.parse('2026-11-20T00:00:00Z'), resetDay: 2 };
  assert.deepEqual(quotaFigures({ deepseek: spend(anchor, 5e6, true), deepseekSinceReset: 4e6 }, NOW).deepseek, { ok: false, reason: 'new cycle, no reading' });
  const f = quotaFigures({ deepseek: spend({ ...anchor, weightedRate: 2 }, 5e6, true), deepseekSinceReset: 4e6 }, NOW).deepseek;
  assert.deepEqual(f, { pct: 8, window: 'month', resets_at: '2027-01-01T16:00:00.000Z', estimated: true, ok: true });
});

test('the plan’s own month, read by the CLI within the half hour, replaces the estimate; else the estimate stands', () => {
  const anchor: QuotaAnchor = { pct: 31.29, at: NOW - 3600_000, resetDay: 2, weightedRate: 0.5, planEnd: Date.parse('2027-06-01T16:00:00Z') };
  const month: TokenPlanWindow = { key: 'per1Month', count: 1, unit: 'Month', pct: 34.72, resetsAt: Date.parse('2027-01-01T16:00:00Z') };
  const live = (at: number, windows = [month]) => ({ state: 'ok' as const, reading: { windows, at } });
  assert.deepEqual(quotaFigures({ deepseek: spend(anchor, 10e6), tokenPlan: live(NOW - 60_000) }, NOW).deepseek, { pct: 35, window: 'month', resets_at: '2027-01-01T16:00:00.000Z', plan_ends_at: '2027-06-01T16:00:00.000Z', estimated: false, ok: true });
  assert.deepEqual(quotaFigures({ deepseek: spend(undefined), tokenPlan: live(NOW) }, NOW).deepseek, { pct: 35, window: 'month', resets_at: '2027-01-01T16:00:00.000Z', estimated: false, ok: true }, 'no pasted reading is needed');
  const estimate = quotaFigures({ deepseek: spend(anchor, 10e6) }, NOW).deepseek;
  assert.deepEqual(quotaFigures({ deepseek: spend(anchor, 10e6), tokenPlan: live(NOW - QUOTA_STALE_MS - 1) }, NOW).deepseek, estimate, 'a stale read');
  assert.deepEqual(quotaFigures({ deepseek: spend(anchor, 10e6), tokenPlan: live(NOW, [{ ...month, resetsAt: NOW - 1 }]) }, NOW).deepseek, estimate, 'a month that has ended since');
  assert.deepEqual(quotaFigures({ deepseek: spend(anchor, 10e6), tokenPlan: live(NOW, [{ ...month, unit: 'Hour', count: 5, key: 'per5Hour' }]) }, NOW).deepseek, estimate, 'no month window');
  assert.deepEqual(quotaFigures({ deepseek: null, tokenPlan: live(NOW) }, NOW).deepseek, { ok: false, reason: 'no account' });
});

test('the last reset before now counts whole months from the reading', () => {
  const at = Date.parse('2026-10-20T00:00:00Z');
  assert.equal(lastQuotaReset(2, at, NOW), Date.parse('2026-12-01T16:00:00Z'));
  assert.equal(lastQuotaReset(2, at, Date.parse('2026-11-05T00:00:00Z')), Date.parse('2026-11-01T16:00:00Z'));
});

test('two readings of one cycle calibrate the rate; otherwise the known one stays', () => {
  const prev = { pct: 20, at: Date.parse('2026-12-05T00:00:00Z'), resetDay: 2 };
  assert.equal(calibratedRate(prev, { pct: 30, at: Date.parse('2026-12-10T00:00:00Z') }, 20e6), 0.5);
  assert.equal(calibratedRate({ ...prev, pct: 31.29 }, { pct: 31.54, at: Date.parse('2026-12-10T00:00:00Z') }, 20e6)! > 0, true, 'a quarter point, whatever the float subtraction gives');
  assert.equal(calibratedRate({ ...prev, weightedRate: 0.7 }, { pct: 20.2, at: Date.parse('2026-12-10T00:00:00Z') }, 20e6), 0.7, 'a 0.2 point rise is within the rounding');
  assert.equal(calibratedRate({ ...prev, weightedRate: 0.7 }, { pct: 10, at: Date.parse('2026-12-20T00:00:00Z') }, 20e6), 0.7, 'a reading of the next cycle');
  assert.equal(calibratedRate(prev, { pct: 30, at: Date.parse('2026-12-10T00:00:00Z') }, 1000), undefined, 'too few tokens');
  assert.equal(calibratedRate(undefined, { pct: 30, at: NOW }, 20e6), undefined);
});

test('the readings of 15/12 (31.29 % then 31.81 %, 77 M tokens nearly all cached) calibrate a rate that holds when the cache share drops', () => {
  const prev = { pct: 31.29, at: Date.parse('2026-12-15T11:10:51Z'), resetDay: 2 };
  const between = [{ at: Date.parse('2026-12-15T12:30:00Z'), id: 'w', name: 'w', role: 'worker' as const, models: { 'deepseek-v4.1-flash-1214': { cost: 0, input: 1.15e6, output: 0.62e6, cacheRead: 75.59e6, cacheWrite: 0 } } }];
  const rate = calibratedRate(prev, { pct: 31.81, at: Date.parse('2026-12-15T13:05:10Z') }, quotaWeight(between))!;
  // 0.52 % of 200,000 Credits: about 84 Credits per million weighed tokens.
  assert.equal(Math.round((rate / 100) * 200_000), 84);
  // The same 77 M tokens with half of them uncached cost the plan several times more, not the same.
  const lessCached = { ...between[0], models: { 'deepseek-v4.1-flash-1214': { cost: 0, input: 38e6, output: 0.62e6, cacheRead: 38.74e6, cacheWrite: 0 } } };
  assert.equal(Math.round((quotaWeight([lessCached]) * rate) / 1e6), 2);
});

test('a closed hub turns every figure off', () => {
  assert.equal(Object.values(closedFigures()).every((q) => !q.ok), true);
});

test('the widget distinguishes CLI failures and a cached month cannot certify a new read', () => {
  for (const [state, reason] of [['failed', 'temporary read failure'], ['signin', 'console sign-in required'], ['missing', 'bl command missing']] as const) {
    const f = quotaFigures({ deepseek: spend(), tokenPlan: { state, reading: null } }, NOW);
    assert.deepEqual(f.deepseek, { ok: false, reason });
    assert.equal(f.measuredAt, null);
  }
  const reading = { at: NOW - 60_000, windows: [{ key: 'per1Month', count: 1, unit: 'Month' as const, pct: 35, resetsAt: NOW + 1000 }] };
  const cached = quotaFigures({ deepseek: spend(), tokenPlan: { state: 'failed', reading } }, NOW);
  assert.equal(cached.deepseek.ok, true);
  assert.equal(cached.measuredAt, null);
  assert.equal(quotaFigures({ deepseek: spend(), tokenPlan: { state: 'ok', reading } }, NOW).measuredAt, reading.at);
});
