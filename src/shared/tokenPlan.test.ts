import assert from 'node:assert/strict';
import { test } from 'node:test';
import { monthWindow, parseTokenPlanUsage, tokenPlanAccount, tokenPlanCliAccount, tokenPlanConsole, tokenPlanFailure } from './tokenPlan';
import type { Account } from './types';

test('the CLI’s windows are read as percents, shortest first, the unknown keys left out', () => {
  const text = JSON.stringify({ per1MonthPercentage: 0.3472, per1MonthResetTime: 1798819200000, per5HourPercentage: 0.12, per5HourResetTime: 1797500000000, per1WeekPercentage: 0.31, hasQuotaData: true, other: 3 });
  const windows = parseTokenPlanUsage(text);
  assert.deepEqual(
    windows?.map((w) => [w.key, Math.round((w.pct ?? -1) * 100) / 100, w.resetsAt]),
    [
      ['per5Hour', 12, 1797500000000],
      ['per1Week', 31, null],
      ['per1Month', 34.72, 1798819200000],
    ],
  );
  assert.equal(monthWindow(windows ?? [])?.key, 'per1Month');
});

test('a percent out of range is held to 0–100, a value that is not a number is not a figure', () => {
  const windows = parseTokenPlanUsage(JSON.stringify({ per1MonthPercentage: 1.4, per5HourPercentage: '0.5', per1DayPercentage: -0.1 }));
  assert.deepEqual(windows?.map((w) => [w.key, w.pct]), [['per1Day', 0], ['per1Month', 100]]);
});

test('no figure at all is an empty list, and a text that is not the object is null', () => {
  assert.deepEqual(parseTokenPlanUsage('{"hasQuotaData":false}'), []);
  assert.equal(monthWindow([]), undefined);
  assert.equal(parseTokenPlanUsage('Update available 2.25.0'), null);
  assert.equal(parseTokenPlanUsage('[1,2]'), null);
  assert.equal(parseTokenPlanUsage('null'), null);
});

test('a month without its percent is no month figure', () => {
  assert.equal(monthWindow(parseTokenPlanUsage('{"per1MonthResetTime":1798819200000}') ?? []), undefined);
});

test('the console follows the plan’s address: Singapore on the international site, Beijing on the Chinese one', () => {
  assert.deepEqual(tokenPlanConsole('https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'), { site: 'international', region: 'ap-southeast-1' });
  assert.deepEqual(tokenPlanConsole('https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic'), { site: 'domestic', region: 'cn-beijing' });
  assert.equal(tokenPlanConsole('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'), undefined, 'pay as you go: no plan');
  assert.equal(tokenPlanConsole('https://api.deepseek.com'), undefined);
  assert.equal(tokenPlanConsole('not a url'), undefined);
});

test('exit 3 is a missing console session, any other failure a failed read', () => {
  assert.equal(tokenPlanFailure(3), 'signin');
  assert.equal(tokenPlanFailure(6), 'failed');
  assert.equal(tokenPlanFailure(null), 'failed');
});

test('the plan’s account is the Alibaba provider or a Model Studio server, never another', () => {
  const acct = (over: Partial<Account>): Account => ({ id: 'a-1', name: 'x', kind: 'openai', slug: 'other', baseUrl: 'https://api.example.com/v1', ...over }) as Account;
  assert.equal(tokenPlanAccount([acct({}), acct({ id: 'a-2', slug: 'qwen' })])?.id, 'a-2');
  assert.equal(tokenPlanAccount([acct({ id: 'a-3', baseUrl: 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1' })])?.id, 'a-3');
  assert.equal(tokenPlanAccount([acct({ kind: 'anthropic-compatible', slug: 'qwen' })]), undefined);
  assert.equal(tokenPlanAccount([acct({})]), undefined);
  assert.equal(tokenPlanCliAccount([acct({ slug: 'qwen', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' })]), undefined, 'no CLI read off a Token Plan address');
  assert.equal(tokenPlanCliAccount([acct({ id: 'a-4', slug: 'qwen', baseUrl: 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1' })])?.id, 'a-4');
});
