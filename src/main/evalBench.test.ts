import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hubWorker } from '../../scripts/eval/harness';
import { staticChecks } from '../../scripts/eval/static.mjs';
import { passSize, unknownOptions } from '../../scripts/paid.mjs';
import { refused } from '../../scripts/routing-study/guard.mjs';
import { layFiles, MISSIONS } from '../../scripts/routing-study/missions.mjs';
import * as team from '../shared/team';
import { fullWindow, launchSettings, WORKER_WINDOW } from './providers/claude/adapter';

// The prompt bench (npm run eval) costs plan usage, so it runs seldom: what it checks without a model is checked here.

test("the bench's launch settings check passes on this tree, and sees a wrong window", () => {
  const h = { launchSettings, fullWindow, workerWindow: WORKER_WINDOW, renewal: team };
  assert.deepEqual(staticChecks(h), []);
  assert.match(staticChecks({ ...h, workerWindow: WORKER_WINDOW + 1 }).join(), /worker autoCompactWindow/);
  assert.match(staticChecks({ ...h, launchSettings: () => ({ autoCompactWindow: 200_000 }) }).join(), /user's own conversation/);
});

test('every scenario of the bench has its own name, messages and readable expectations', () => {
  const { scenarios } = JSON.parse(readFileSync('scripts/eval/scenarios.json', 'utf8')) as {
    scenarios: { id: string; messages: string[]; expect: { anyCall?: Spec[]; allCalls?: Spec[]; text?: string } }[];
  };
  assert.equal(new Set(scenarios.map((s) => s.id)).size, scenarios.length);
  for (const { id, messages, expect } of scenarios) {
    assert.ok(messages.length > 0, id);
    assert.ok(Object.keys(expect).length > 0, id);
    for (const spec of [...(expect.anyCall ?? []), ...(expect.allCalls ?? [])]) {
      new RegExp(spec.tool);
      for (const set of [spec.input ?? {}].flat()) for (const pattern of Object.values(set)) new RegExp(pattern);
    }
    if (expect.text) new RegExp(expect.text);
  }
});

test('a replayed mission cannot read the answer in the repo or its worktrees, and works freely in its folder', () => {
  const root = '/home/u/hub';
  const dir = `${root}/.aibox/scratch/w/replay/T1`;
  const where = { dir, roots: [root, '/home/u/hub-other'] };
  const bash = (command: string) => refused('Bash', { command }, where);
  for (const cmd of [
    `cat ${root}/src/main/sessions.ts`,
    `git -C ${root} show HEAD`,
    `git --git-dir=${root}/.git log`,
    `GIT_DIR=${root}/.git git log -p`,
    'cat ../../../../../src/main/a.ts',
    'grep -rn "answer" /home/u',
    'grep -rn answer /home/u/hub-other/src',
    `sed -n '1,20p' "${root}/src/a.ts"`,
    'cd .. && ls',
    'cat $PWD/../T2/src/a.ts',
    'git push origin main',
    'npm install x',
  ]) assert.equal(bash(cmd), true, cmd);
  for (const cmd of [
    'node run-tests.mjs src/main/a.test.ts',
    'npx tsc --noEmit 2>/dev/null | head -20',
    `cat ${dir}/src/a.ts`,
    'cat $PWD/src/a.ts',
    'git diff HEAD -- src/main',
    'sed -i "s/a/b/" src/a.ts',
    'grep -rn "from \'../shared" src',
    'cp src/a.ts /tmp/a.ts',
  ]) assert.equal(bash(cmd), false, cmd);
  assert.equal(refused('Read', { file_path: `${root}/src/a.ts` }, where), true);
  assert.equal(refused('Read', { file_path: 'src/a.ts' }, where), false);
  assert.equal(refused('Grep', {}, where), false);
  assert.equal(refused('WebSearch', { query: 'x' }, where), true);
  // A mission that is to publish may, from its own folder.
  assert.equal(refused('Bash', { command: 'git push origin main' }, { ...where, publish: true }), false);
  assert.equal(refused('Bash', { command: `git -C ${root} push` }, { ...where, publish: true }), true);
});

interface Spec {
  tool: string;
  input?: Record<string, string> | Record<string, string>[];
}

test("each judge of the replay's own missions refuses the start and the bad endings, and takes the good one", (t) => {
  const base = mkdtempSync(join(tmpdir(), 'replay-judge-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const mission of (MISSIONS as unknown as Mission[]).filter((m) => m.files)) {
    const dir = join(base, mission.id);
    const wrong = (act: (dir: string) => object) => {
      layFiles(mission, dir);
      return mission.judge(dir, act(dir));
    };
    assert.notDeepEqual(wrong(() => ({ report: '' })), [], `${mission.id} start`);
    assert.deepEqual(wrong(mission.endings.good), [], `${mission.id} good`);
    for (const [name, act] of Object.entries(mission.endings.bad)) assert.notDeepEqual(wrong(act), [], `${mission.id} ${name}`);
  }
});

test('a replayed worker gets the instructions, the tools and the recall of a real one', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'replay-hub-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const w = hubWorker(cwd, 'Étape 1.\nInterdits :\n- ne modifie jamais src/legacy.mjs', 'fr');
  t.after(w.close);
  assert.match(w.append, /message_master/);
  assert.ok(w.allowedTools.includes('mcp__hub__message_master'));
  assert.match(w.prompt('Étape 1.', true), /^\[Mission du maître — tu es le worker "hub-replay"\]\nÉtape 1\./);
  assert.match(JSON.stringify(await w.recall?.({ hook_event_name: 'SessionStart', source: 'compact' } as never, undefined, { signal: AbortSignal.timeout(1000) })), /ne modifie jamais src\/legacy\.mjs/);
});

interface Mission {
  id: string;
  files?: Record<string, string>;
  judge(dir: string, told: object): string[];
  endings: { good(dir: string): object; bad: Record<string, (dir: string) => object> };
}

test('a pass that spends the plan starts with --paid only, its size said first; a mistyped option starts nothing', () => {
  assert.equal(passSize({ runs: 222, each: 0.25, most: 60 }), "222 runs of real models, on the user's plan: about $56, $60 at most, at API prices.");
  assert.match(passSize({ runs: 16, most: 40 }), /^16 runs .*: \$40 at most/);
  assert.match(passSize({ runs: 8 }), /cost unknown/);
  assert.match(unknownOptions(['--runs', '3', '--verify'], ['runs', 'paid']), /^Unknown option: --verify\./);
  assert.equal(unknownOptions(['--runs', '3', '--paid'], ['runs', 'paid']), '');
  // Nothing to run in each of these, should the guard ever fail: the test itself spends nothing.
  for (const [script, ...nothing] of [['eval/run.mjs', '--only', 'none', '--max-usd', '0'], ['routing-study/replay.mjs', '--only', 'none', '--max-usd', '0'], ['routing-study/mechanical.mjs', '--only', 'none']]) {
    const start = (...more: string[]) => spawnSync(process.execPath, [join('scripts', script), ...nothing, ...more], { encoding: 'utf8', timeout: 60_000 });
    const bare = start();
    assert.equal(bare.status, 2, `${script}: ${bare.stderr}`);
    assert.match(bare.stdout, /^0 runs of real models/);
    assert.match(bare.stderr, /add --paid\. Nothing was run/);
    const mistyped = start('--paid', '--piad');
    assert.equal(mistyped.status, 2, script);
    assert.match(mistyped.stderr, /Unknown option: --piad\..* Nothing was run/);
  }
});
