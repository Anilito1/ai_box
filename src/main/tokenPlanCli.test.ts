import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TokenPlanCli } from './tokenPlanCli';

const PLAN = 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1';

/** A stand-in for `bl`: logs each call (args, the quiet switches), then answers as told by a file the test rewrites. */
function fakeBl(dir: string): { exe: string; answer(kind: 'ok' | 'signin' | 'offline' | 'nodata'): void; calls(): string[] } {
  const exe = join(dir, 'bl.mjs');
  const mode = join(dir, 'mode');
  const log = join(dir, 'calls');
  writeFileSync(log, '');
  writeFileSync(
    exe,
    `import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + ' | ' + process.env.DO_NOT_TRACK + process.env.NO_UPDATE_NOTIFIER + '\\n');
// The browser sign-in waits for its callback a moment.
if (process.argv.includes('login')) await new Promise((r) => setTimeout(r, 400));
const mode = readFileSync(${JSON.stringify(mode)}, 'utf8');
if (mode === 'ok') process.stdout.write(JSON.stringify({ per1MonthPercentage: 0.3472, per1MonthResetTime: 1798819200000, hasQuotaData: true }));
else if (mode === 'nodata') process.stdout.write('{"hasQuotaData":false}');
else if (mode === 'signin') { process.stderr.write('{"error":{"code":3,"message":"No console access token found."}}'); process.exit(3); }
else process.exit(6);
`,
  );
  return {
    exe,
    answer: (kind) => writeFileSync(mode, kind),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
  };
}

test('the plan is read through the CLI, quietly, on the plan’s console; a failure keeps the last figures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-token-plan-'));
  try {
    const bl = fakeBl(dir);
    const cli = new TokenPlanCli(async () => bl.exe);
    bl.answer('ok');
    await cli.refresh(PLAN);
    const view = cli.view();
    assert.equal(view.state, 'ok');
    assert.equal(Math.round(view.reading?.windows[0].pct ?? 0), 35);
    assert.deepEqual(bl.calls(), ['usage token-plan --output json --console-site international --console-region ap-southeast-1 | 11']);

    // Within five minutes, no second read.
    await cli.refresh(PLAN);
    assert.equal(bl.calls().length, 1);

    bl.answer('offline');
    await cli.refresh(PLAN, 0);
    assert.equal(cli.view().state, 'failed');
    assert.equal(cli.lastReading().reading, view.reading, 'offline: the last figures stay');

    bl.answer('nodata');
    await cli.refresh(PLAN, 0);
    assert.deepEqual([cli.view().state, cli.lastReading().reading?.windows], ['nodata', []]);

    bl.answer('signin');
    await cli.refresh(PLAN, 0);
    assert.deepEqual([cli.view().state, cli.lastReading().reading], ['signin', null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('another address of the plan (its region changed) drops the reading and reads at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-token-plan-'));
  try {
    const bl = fakeBl(dir);
    const cli = new TokenPlanCli(async () => bl.exe);
    bl.answer('ok');
    await cli.refresh(PLAN);
    bl.answer('signin');
    await cli.cardRefresh(PLAN);
    assert.equal(bl.calls().length, 1, 'the card keeps a reading under five minutes old');
    await cli.refresh('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
    assert.deepEqual([cli.view().state, cli.lastReading().reading], ['signin', null]);
    assert.match(bl.calls()[1], /--console-site domestic --console-region cn-beijing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the background poll does not repeat the same sign-in warning during backoff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-token-plan-'));
  try {
    const bl = fakeBl(dir);
    const cli = new TokenPlanCli(async () => bl.exe);
    bl.answer('signin');
    let told = 0;
    await cli.refresh(PLAN);
    cli.poll(PLAN, () => told++);
    await cli.refresh(PLAN);
    assert.deepEqual([bl.calls().length, told], [1, 0], 'signed out: the poll waits before retrying');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the sign-in runs the CLI’s browser login on the plan’s console, then reads the plan', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-token-plan-'));
  try {
    const bl = fakeBl(dir);
    const cli = new TokenPlanCli(async () => bl.exe);
    bl.answer('ok');
    const first = cli.signIn(PLAN);
    while (!cli.view().signingIn) await new Promise((r) => setTimeout(r, 10));
    // The page was closed: a second click stops the first wait and opens it again.
    const second = cli.signIn(PLAN);
    assert.deepEqual(await Promise.all([first, second]), [false, true]);
    assert.equal(cli.view().signingIn, false);
    assert.equal(cli.view().state, 'ok');
    const calls = bl.calls().map((c) => c.split(' | ')[0]);
    assert.equal(calls.at(-1), 'usage token-plan --output json --console-site international --console-region ap-southeast-1');
    // The first login may be stopped before it even logs its call.
    assert.equal(calls.at(-2), 'auth login --oauth --console-site international --console-region ap-southeast-1');
    assert.equal(calls.filter((c) => c.startsWith('usage')).length, 1, 'one read, after the sign-in that ended');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without the CLI, the plan says so and nothing runs', async () => {
  const cli = new TokenPlanCli(async () => '');
  await cli.refresh(PLAN);
  assert.deepEqual(cli.view(), { state: 'missing', reading: null, signingIn: false });
  assert.equal(await cli.signIn(PLAN), false);
});

test('card and poll share progressive retries, report failure without a reading and reset after recovery', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-token-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const bl = fakeBl(dir);
  const cli = new TokenPlanCli(async () => bl.exe);
  const states: string[] = [];
  const poll = () => cli.poll(PLAN, () => states.push(cli.lastReading().state));
  bl.answer('offline');
  poll();
  await cli.cardRefresh(PLAN);
  assert.deepEqual(states, ['failed']);
  let calls = 1;
  for (const delay of [1, 2, 5, 10, 10, 10]) {
    t.mock.timers.tick(delay * 60_000 - 1);
    poll();
    await cli.cardRefresh(PLAN);
    assert.equal(bl.calls().length, calls);
    t.mock.timers.tick(1);
    if (calls === 6) bl.answer('ok');
    poll();
    await cli.cardRefresh(PLAN);
    assert.equal(bl.calls().length, ++calls);
  }
  assert.deepEqual(states, ['failed', 'ok']);
  bl.answer('signin');
  t.mock.timers.tick(5 * 60_000);
  await cli.refresh(PLAN);
  assert.equal(cli.lastReading().state, 'signin');
  bl.answer('ok');
  t.mock.timers.tick(60_000);
  poll();
  await cli.cardRefresh(PLAN);
  assert.equal(cli.lastReading().state, 'ok');
});
