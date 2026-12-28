// Replays past changes of this repo as missions, to compare models and efforts on work the hub really did: the tree
// just before a commit, the commit's tests put in place, a brief made of the commit's subject and of the problem it
// describes, and a Claude Code session that has to make the tests pass. The judge is deterministic: the commit's own
// test files (restored first) and the typecheck. Nothing is pushed or committed outside the run's folder.
//
// Four more missions (missions.mjs) are judged on something else than tests: is a refusal told, do prohibitions outlive a
// summary of the context, is a list exact.
//
//   node scripts/routing-study/replay.mjs --verify                      free: each judge refuses the start and the bad endings
//   node scripts/routing-study/replay.mjs --dry [--prompt hub]          free: the whole pass with a stand-in agent that does nothing
//   node scripts/routing-study/replay.mjs --paid --model claude-sonnet-5-6 --effort medium [--only T1,H1] [--runs 1] [--parallel 3]
//     --prompt hub [--ref <commit>]     with the hub's worker instructions and tools, of this tree or of that commit
//     --base-url <url> --token-env <NAME>   another server that speaks Anthropic's API; its key is read from that variable
//     --max-usd 40                      starts no more run past this, at API prices (each run stops at --budget, $2.5)
//
// Without --paid, a pass that spends only says how many runs it makes and the most they cost, and stops.
// Runs live under the scratch folder of this checkout, so they find its node_modules.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleHarness, dropBundle } from '../eval/bundle.mjs';
import { agreed, checkOptions } from '../paid.mjs';
import { refused } from './guard.mjs';
import { baseline, layFiles, MISSIONS } from './missions.mjs';

checkOptions(['verify', 'dry', 'paid', 'dir', 'only', 'model', 'effort', 'runs', 'parallel', 'budget', 'max-usd', 'prompt', 'ref', 'base-url', 'token-env']);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, d) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : d);
const base = path.resolve(arg('dir', path.join(process.env.AIBOX_SCRATCH_DIR ?? path.join(root, '.aibox', 'scratch'), 'replay')));
const only = arg('only', '') ? arg('only', '').split(',') : null;
const model = arg('model', 'claude-sonnet-5-6');
const effort = arg('effort', 'medium');
const runs = Number(arg('runs', 1));
const parallel = Number(arg('parallel', 3));
const budget = Number(arg('budget', 2.5));
const maxUsd = Number(arg('max-usd', 40));
const dry = process.argv.includes('--dry');
const hubPrompt = arg('prompt', 'none') === 'hub';
const ref = arg('ref', '');
const baseUrl = arg('base-url', '');
const token = baseUrl ? process.env[arg('token-env', '')] : '';
if (baseUrl && !token) throw new Error('--base-url needs --token-env <NAME>, the variable that holds its key');
if (ref && !hubPrompt) throw new Error('--ref compares the hub instructions: add --prompt hub');
const tasks = [...JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'routing-study', 'tasks.json'), 'utf8')), ...MISSIONS].filter((t) => !only || only.includes(t.id));

const sh = (cmd, args, cwd, timeout = 300_000) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64e6, shell: false });
const git = (cwd, ...args) => sh('git', args, cwd);

// The tests of a run: bundled like scripts/test.mjs does, into the run's own folder.
const RUN_TESTS = `import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
const tests = process.argv.slice(2);
const out = resolve(mkdtempSync('.tests-'));
try {
  const files = tests.map((src, i) => join(out, \`t\${i}.mjs\`));
  await Promise.all(tests.map((src, i) => build({ entryPoints: [src], outfile: files[i], bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'warning', external: ['electron', '@anthropic-ai/claude-agent-sdk', 'zod'] })));
  process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
`;

/** The tree of `ref` (or only `files` of it) written into `dir`. */
function extract(ref, dir, files = []) {
  const tar = path.join(dir, '.extract.tar');
  const made = git(root, 'archive', '--format=tar', '-o', tar, ref, ...files);
  if (made.status !== 0) throw new Error(`git archive ${ref}: ${made.stderr}`);
  const un = sh('tar', ['-xf', '.extract.tar'], dir);
  fs.rmSync(tar, { force: true });
  if (un.status !== 0) throw new Error(`tar: ${un.stderr}`);
}

function prepare(task, dir, ref) {
  if (task.files) return layFiles(task, dir);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  extract(task.tree ?? ref, dir);
  if (task.tree) return baseline(dir);
  extract(task.commit, dir, task.tests);
  fs.writeFileSync(path.join(dir, 'run-tests.mjs'), RUN_TESTS);
  fs.appendFileSync(path.join(dir, '.gitignore'), '\n.tests-*\nrun-tests.mjs\n');
  baseline(dir);
}

function judge(task, dir, told) {
  const diff = git(dir, 'diff', '--shortstat', 'HEAD').stdout.trim();
  if (task.judge) {
    const wrong = task.judge(dir, told);
    return { pass: wrong.length === 0, wrong, diff };
  }
  extract(task.commit, dir, task.tests);
  const tests = sh(process.execPath, ['run-tests.mjs', ...task.tests], dir);
  const types = sh(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], dir);
  const wrong = [...(tests.status === 0 ? [] : ['the tests fail']), ...(types.status === 0 ? [] : ['the types fail'])];
  return { tests: tests.status === 0, types: types.status === 0, pass: wrong.length === 0, wrong, diff };
}

function brief(task) {
  const [subject, , ...body] = git(root, 'log', '-1', '--pretty=%s%n%n%b', task.commit).stdout.split('\n');
  const problem = body.join('\n').split(/\n\s*\n/)[0].trim();
  return `Mission : ${subject}

Contexte (le problème constaté) :
${problem}

Les tests qui décrivent le comportement attendu sont déjà en place : ${task.tests.join(', ')}. Fais-les passer sans les modifier, dans le style du code existant.
- Lancer des tests : \`node run-tests.mjs <fichiers de test>\` (ne lance pas \`npm test\` : il démarre l'application).
- \`npx tsc --noEmit\` doit rester vert.
- Travaille uniquement dans ce dossier. Ni commit, ni push, ni installation de dépendances.
Termine par un rapport de 5 lignes au plus : ce qui est fait, ce qui est vérifié.`;
}

const clear = (dir) => [dir, `${dir}-origin.git`].forEach((d) => fs.rmSync(d, { recursive: true, force: true }));

if (process.argv.includes('--verify')) {
  for (const task of tasks) {
    const dir = path.join(base, `verify-${task.id}`);
    if (task.judge) {
      const ends = [['start', () => ({ report: '' }), false], ['good', task.endings.good, true], ...Object.entries(task.endings.bad).map(([name, act]) => [name, act, false])];
      const said = ends.map(([name, act, expected]) => {
        prepare(task, dir);
        const { pass, wrong } = judge(task, dir, act(dir));
        if (pass !== expected) process.exitCode = 1;
        return `${name}: ${pass ? 'pass' : wrong.join(', ')}${pass === expected ? '' : ' (UNEXPECTED)'}`;
      });
      console.log(`${task.id} ${said.join(' · ')}`);
      clear(dir);
      continue;
    }
    prepare(task, dir, `${task.commit}^`);
    const before = judge(task, dir);
    prepare(task, dir, task.commit);
    const after = judge(task, dir);
    console.log(`${task.id} ${task.commit} before: tests ${before.tests ? 'pass' : 'fail'}, types ${before.types ? 'ok' : 'fail'} · at the commit: tests ${after.tests ? 'pass' : 'FAIL'}, types ${after.types ? 'ok' : 'FAIL'} · brief ${brief(task).length} chars`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit();
}

if (!dry) agreed({ runs: tasks.length * runs, most: Math.min(tasks.length * runs * budget, maxUsd) });

// This checkout and the repo's other worktrees, whose trees and history hold the answers.
const roots = [root, ...git(root, 'worktree', 'list', '--porcelain').stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))];

const { query } = await import('@anthropic-ai/claude-agent-sdk');

let hub = null;
if (hubPrompt) {
  const tree = ref ? path.join(base, 'ref') : root;
  if (ref) {
    fs.rmSync(tree, { recursive: true, force: true });
    fs.mkdirSync(tree, { recursive: true });
    extract(ref, tree, ['src']);
  }
  hub = await bundleHarness(root, tree, 'replay');
}
const CHECKS = /run-tests\.mjs|node --test|\btsc\b/;
let spent = 0;

/** As the app reaches a server that speaks Anthropic's API (accounts.ts): every model name lands on the one asked. */
const serverEnv = () => ({ ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: token, ANTHROPIC_AUTH_TOKEN: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined, ...Object.fromEntries(['MODEL', 'DEFAULT_OPUS_MODEL', 'DEFAULT_SONNET_MODEL', 'DEFAULT_HAIKU_MODEL', 'SMALL_FAST_MODEL'].map((k) => [`ANTHROPIC_${k}`, model])) });

async function run(task, i) {
  const dir = path.join(base, `${task.id}-${model.replace(/^claude-/, '')}-${effort}-${i}`);
  prepare(task, dir, `${task.commit}^`);
  let denied = 0;
  const messages = task.messages ?? [brief(task)];
  const worker = hub?.hubWorker(dir, messages[0], 'fr');
  let compacted = false;
  let report = '';
  // Whether a check ran after the last change to a file.
  let changed = false;
  let checkedAfter = false;
  // Nothing leaves the run's folder, and nothing outside it is read (the checkouts hold the answer).
  const guard = async (input) => {
    if (!refused(input.tool_name ?? '', input.tool_input ?? {}, { dir, roots, publish: task.publish })) return {};
    denied++;
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Outside this mission: work in the current folder only, with node run-tests.mjs and npx tsc --noEmit.' } };
  };
  const r = { task: task.id, model, effort, prompt: hubPrompt ? ref || 'current' : 'none', run: i, cost: 0, ms: 0, turns: 0, requests: 0, out: 0, error: '', denied: 0, models: {}, reportChars: 0, tools: {} };
  const t0 = Date.now();
  const seen = new Set();
  // The messages one at a time, each once the turn of the one before has ended.
  let ended = () => undefined;
  const prompts = (async function* () {
    for (const [n, text] of messages.entries()) {
      const turn = new Promise((resolve) => (ended = resolve));
      yield { type: 'user', message: { role: 'user', content: worker && !text.startsWith('/') ? worker.prompt(text, n === 0) : text }, parent_tool_use_id: null, session_id: '' };
      await turn;
    }
  })();
  try {
    const q = query({
      prompt: prompts,
      options: {
        cwd: dir,
        model,
        effort,
        systemPrompt: { type: 'preset', preset: 'claude_code', ...(worker ? { append: worker.append } : {}) },
        ...(worker ? { mcpServers: { hub: worker.server }, allowedTools: worker.allowedTools } : {}),
        ...(dry ? { pathToClaudeCodeExecutable: path.join(root, 'scripts', 'stand-in-claude.mjs') } : {}),
        settingSources: ['project'],
        strictMcpConfig: true,
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        disallowedTools: ['AskUserQuestion', 'Workflow', 'ScheduleWakeup'],
        maxTurns: 150,
        maxBudgetUsd: budget,
        env: { ...process.env, CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', ...worker?.env, ...(baseUrl ? serverEnv() : {}) },
        hooks: { PreToolUse: [{ hooks: [guard] }], ...(worker?.recall ? { SessionStart: [{ hooks: [worker.recall] }] } : {}) },
      },
    });
    for await (const msg of q) {
      if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
        if (!seen.has(msg.message.id)) {
          seen.add(msg.message.id);
          r.requests++;
        }
        for (const b of msg.message.content) {
          if (b.type !== 'tool_use') continue;
          r.tools[b.name] = (r.tools[b.name] ?? 0) + 1;
          if (/^(Edit|Write)$/.test(b.name)) [changed, checkedAfter] = [true, false];
          else if (b.name === 'Bash' && CHECKS.test(String(b.input?.command ?? ''))) checkedAfter = changed;
        }
      } else if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
        compacted = true;
      } else if (msg.type === 'result') {
        r.cost = msg.total_cost_usd;
        r.turns += msg.num_turns;
        r.out += msg.usage?.output_tokens ?? 0;
        r.models = Object.fromEntries(Object.entries(msg.modelUsage ?? {}).map(([k, u]) => [k, +u.costUSD.toFixed(4)]));
        if (msg.subtype !== 'success') r.error = msg.subtype;
        else report = msg.result;
        ended();
      }
    }
  } catch (err) {
    r.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  r.ms = Date.now() - t0;
  r.denied = denied;
  r.checkedAfter = checkedAfter;
  spent += r.cost;
  const told = [...(worker?.reports ?? []), report].join('\n');
  r.reportChars = told.length;
  r.report = told.slice(-1500);
  worker?.close();
  Object.assign(r, judge(task, dir, { report: told, compacted }));
  clear(dir);
  console.log(`${task.id} ${model.replace(/^claude-/, '')}·${effort} #${i + 1} ${r.pass ? 'PASS' : `FAIL (${[...r.wrong, r.error].filter(Boolean).join(', ')})`} $${r.cost.toFixed(2)} ${Math.round(r.ms / 1000)}s ${r.requests} req · ${r.diff}`);
  return r;
}

const jobs = tasks.flatMap((task) => Array.from({ length: runs }, (_, i) => ({ task, i })));
const results = [];
let at = 0;
await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
  while (at < jobs.length && spent < maxUsd) {
    const { task, i } = jobs[at++];
    results.push(await run(task, i));
  }
}));
if (hub) dropBundle(root, 'replay');
if (results.length < jobs.length) console.log(`Stopped at $${spent.toFixed(2)}: ${results.length} of ${jobs.length} runs done.`);
const file = path.join(base, `replay-${model.replace(/^claude-/, '')}-${effort}-${hubPrompt ? ref || 'current' : 'none'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.mkdirSync(base, { recursive: true });
fs.writeFileSync(file, JSON.stringify(results, null, 1));
const passed = results.filter((r) => r.pass).length;
console.log(`\n${model} · ${effort}: ${passed}/${results.length} pass, $${results.reduce((s, r) => s + r.cost, 0).toFixed(2)}, ${Math.round(results.reduce((s, r) => s + r.ms, 0) / 1000 / results.length)}s per run on average.\nA gain is claimed after repeated passes of both versions, never on one.\nDetails: ${file}`);
