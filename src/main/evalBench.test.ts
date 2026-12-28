import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { staticChecks } from '../../scripts/eval/static.mjs';
import { refused } from '../../scripts/routing-study/guard.mjs';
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
});

interface Spec {
  tool: string;
  input?: Record<string, string> | Record<string, string>[];
}
