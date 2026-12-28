import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import type { McpHub } from './mcpHub';
import { checkResult, checksIn, exitOf, filesOf, gapLine, newFacts, seenOf, seeStep } from './missionFacts';
import { SessionManager } from './sessions';

// What the hub saw of a mission: only facts, silent when it saw nothing.

const OK = { failed: false, exit: 0, output: '' };
const KO = { failed: true, exit: 1, output: '' };

test('the checks of a command, whatever leads to them', () => {
  assert.deepEqual(checksIn('cd app && npm test'), ['tests']);
  assert.deepEqual(checksIn('npm run typecheck && npm test && npm run build 2>&1 | tail -5'), ['tests', 'types', 'build']);
  assert.deepEqual(checksIn('npx tsc --noEmit | head'), ['types']);
  assert.deepEqual(checksIn("/bin/zsh -lc 'cd app && pytest -q'"), ['tests']);
  for (const other of ['git status', 'grep -rn "npm test" docs', 'cat vitest.config.ts', 'ls build', 'npm run build-docs']) assert.deepEqual(checksIn(other), [], other);
});

test('a command is known behind what leads to it; a text it carries is no command', () => {
  for (const c of ['CI=1 npm test', 'timeout 600 npm test', 'env CI=1 timeout -k 5 10m npx vitest run', 'npm --prefix web test', 'pnpm -C web run test', 'time npm test']) assert.deepEqual(checksIn(c), ['tests'], c);
  for (const c of ['git commit -m "fix\nnpm test green"', "git commit -F - <<'E'\nnpm test passes\nE", 'echo "a; npm test"', "cat > x.sh <<EOF\nnpm test\nEOF"]) assert.deepEqual(checksIn(c), [], c);
  assert.deepEqual(checksIn("cat > a <<'E'\nnpm run build\nE\nnpm test"), ['tests']);
});

test('a check passed or failed only when that is known', () => {
  assert.equal(checkResult('tests', 'npm test', 0, ''), 'passed');
  assert.equal(checkResult('tests', 'npm test', 0, 'name of a test: 2 failed logins'), 'passed', 'the exit code comes first');
  assert.equal(checkResult('tests', 'cd app && npm test 2>&1', 1, 'Error'), 'failed');
  // Refused, not found, out of time, or no code given (Gemini).
  for (const exit of [null, 127, 124, 137]) assert.equal(checkResult('tests', 'npm test', exit, ''), 'ran', String(exit));
  assert.equal(checkResult('types', 'npx tsc --noEmit | head', 0, "a.ts(1,2): error TS2304: Cannot find name 'x'."), 'failed');
  // A pipe hides the exit code, a list which command failed, the background both: only the report counts.
  const piped = (output: string) => checkResult('tests', 'npm test | tail -20', 0, output);
  for (const ok of [' Tests  12 passed (12)', 'Tests:       9 passed, 9 total', '===== 10 passed in 1.2s =====', 'ℹ pass 10\nℹ fail 0', '\u001b[32m  10 passing\u001b[0m (2s)']) assert.equal(piped(ok), 'passed', ok);
  for (const ko of ['Tests  2 failed | 10 passed', 'ℹ pass 10\nℹ fail 2', '10 passed, 1 error in 2.1s', ' Tests  9 passed\n Errors  1 error']) assert.equal(piped(ko), 'failed', ko);
  for (const unknown of ['done', '  10 passed (3s)', 'ℹ pass 10', '... [120 lines truncated] ...\nℹ fail 0']) assert.equal(piped(unknown), 'ran', unknown);
  assert.equal(checkResult('types', 'npm run typecheck && npm test', 1, 'Tests 1 failed'), 'ran');
  assert.equal(checkResult('tests', 'npm test && npm run build', 1, 'ℹ fail 0'), 'ran');
  assert.equal(checkResult('tests', 'npm test', 0, 'Command running in background with ID: b1'), 'ran');
});

test('the exit code, from each program', () => {
  assert.equal(exitOf({}, 'ok', true), 0);
  assert.equal(exitOf({ is_error: true }, 'Exit code 2\nboom', true), 2);
  assert.equal(exitOf({ is_error: true }, 'The user refused.', true), null);
  assert.equal(exitOf({ is_error: true, exit_code: 1 }, 'boom', false), 1);
  assert.equal(exitOf({ is_error: false }, 'ok', false), null);
});

test('the line says what failed last, or what changed after the last check', () => {
  setLang('fr');
  const f = newFacts();
  seeStep(f, null, OK, ['/p/a.ts']);
  assert.equal(gapLine(f), '', 'no check seen: nothing to say');
  seeStep(f, 'npm test', OK);
  assert.equal(gapLine(f), '', 'passed, and nothing changed since');
  seeStep(f, null, OK, ['/p/README.md']);
  assert.equal(gapLine(f), '', 'a document calls for no new test');
  seeStep(f, null, KO, ['/p/b.ts']);
  assert.equal(gapLine(f), '', 'an edit that failed changed nothing');
  seeStep(f, null, OK, ['/p/a.ts', '/p/b.ts']);
  seeStep(f, null, OK, ['/p/a.ts']);
  const line = gapLine(f);
  assert.match(line, /dernier passage réussi : tests ; puis 2 fichiers modifiés, sans nouveau contrôle vu/);
  assert.match(line, /ne voit ni une CI/);
  assert.equal(gapLine(f), '', 'not told twice');
  seeStep(f, 'npm test', KO);
  assert.match(gapLine(f), /dernier passage en échec : tests\./);
  seeStep(f, 'npm test', OK);
  seeStep(f, 'npm test', KO);
  assert.match(gapLine(f), /en échec/, 'broken again: told again');
  assert.deepEqual(seenOf(f), { checks: { tests: 'failed' }, changed: 0, summaries: 0, faults: 0 });
});

test('the files a step writes, several in one patch', () => {
  assert.deepEqual(filesOf('Write', { file_path: '/p/a.ts' }), ['/p/a.ts']);
  assert.deepEqual(filesOf('ApplyPatch', { file_path: '/p/a.ts', changes: [{ path: '/p/a.ts' }, { path: '/p/b.ts' }] }), ['/p/a.ts', '/p/b.ts']);
  assert.deepEqual(filesOf('Read', { file_path: '/p/a.ts' }), []);
  assert.deepEqual(filesOf('Edit', null), []);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

test('a report carries the line to the master and its figures to the log; a new mission starts clean, a restart keeps them', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-facts-'));
  const logged: Internal[] = [];
  const open = () => {
    const m = new SessionManager({
      cfg: loadConfig(dir, 'en'),
      dataDir: dir,
      executable: () => '',
      codexExecutable: () => '',
      geminiExecutable: () => '',
      mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }),
      persist: () => undefined,
      costLog: { today: () => 0, append: () => undefined, mission: (e: Internal) => logged.push(e) } as unknown as CostLog,
      capabilities: async () => '',
    });
    (m as Internal).launch = async () => undefined;
    return { m, inner: m as Internal };
  };
  const { m, inner } = open();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  setLang('en');
  if (!inner.sessions.has('master')) inner.create('master', 'master', 'hub-master', '', dir, '', null);
  const s = inner.create('w-1', 'worker', 'hub-x', 'Fix', join(dir, 'work'), 'sonnet', 'high');
  s.scratch = join(dir, 'work', '.aibox');
  s.query = { close: () => undefined };
  const step = (id: string, name: string, input: object, content = '') => {
    inner.onEvent(s, s.query, { type: 'assistant', id: `a-${id}`, blocks: [{ type: 'tool_use', id, name, input }], error: '', contextTokens: 0 });
    inner.onEvent(s, s.query, { type: 'toolResults', blocks: [{ type: 'tool_result', tool_use_id: id, content }] });
  };
  const told: string[] = [];
  inner.deliver = (_: unknown, p: { text: string }) => told.push(p.text);
  inner.openMission(s, 'start', 'master');
  step('1', 'Bash', { command: 'npm test' });
  step('2', 'Write', { file_path: join(s.scratch, 'try.mjs'), content: '' });
  inner.messageMaster(s, 'Half way.');
  assert.doesNotMatch(told[0], /Seen by the hub/, 'a scratch file is not the work');
  step('3', 'Edit', { file_path: join(s.cwd, 'a.ts'), old_string: 'a', new_string: 'b' });
  inner.messageMaster(s, 'Done.');
  assert.match(told[1], /last run passed: tests; then 1 file changed/);
  const reports = logged.filter((e) => e.kind === 'report');
  assert.deepEqual(reports.map((r) => [r.mission === logged[0].mission, r.seen.changed]), [[true, 0], [true, 1]]);

  s.query = null;
  m.killAll();
  const again = open();
  assert.deepEqual(again.inner.sessions.get('w-1').facts.checks, { tests: 'passed' });
  again.inner.openMission(again.inner.sessions.get('w-1'), 'start', 'master');
  assert.deepEqual(again.inner.sessions.get('w-1').facts, newFacts());
  again.m.killAll();

  // Saved by an app that did not note them.
  const file = again.inner.stateFile as string;
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const x of state.sessions) delete x.facts;
  writeFileSync(file, JSON.stringify(state));
  const old = open();
  assert.deepEqual(old.inner.sessions.get('w-1').facts, newFacts());
  old.m.killAll();
});

test('a check refused, or never reached, neither ran nor failed', () => {
  const f = newFacts();
  seeStep(f, 'npm test', OK);
  seeStep(f, null, OK, ['/p/a.ts']);
  const said = gapLine({ ...f, changed: [...f.changed] });
  seeStep(f, 'npm test', { failed: true, exit: null, output: 'The user refused this command.' });
  assert.equal(gapLine(f), said, 'the change is still told');
  seeStep(f, 'npm run typecheck && npm test', { failed: true, exit: 2, output: 'src/a.ts(1,1): error TS2322: no' });
  assert.deepEqual(seenOf(f).checks, { types: 'failed' });
  for (const [command, output] of [['cd /nope && npm test', 'cd:cd:1: no such file or directory: /nope'], ['npm run test:unit', 'npm error Missing script: "test:unit"']]) {
    const g = newFacts();
    seeStep(g, command, { failed: true, exit: 1, output });
    assert.deepEqual(seenOf(g).checks, {}, command);
  }
  for (const command of ['tsc --version', 'npm run test:unit -- --listTests', 'npx vitest --help']) assert.deepEqual(checksIn(command), [], command);
});
