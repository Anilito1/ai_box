// Prompt regression eval: the hub's master and worker instructions on fixed scenarios, each run several times on the
// real Claude Code (no side effect: see harness.ts), scored on the tool calls, compared with another git ref (main).
//
//   npm run eval -- --paid              current tree vs origin/main, 3 runs per scenario
//   npm run eval -- --runs 1 --only S1,S6 --ref none
//   npm run eval -- --judge             adds a Sonnet reading of each worker brief (completeness, 0-5)
//   npm run eval -- --baseline <file>   compares with the saved results of an earlier run instead of running the ref
//   npm run eval -- --master-model claude-sonnet-5-6 --master-effort medium   the master on another model or effort
//   npm run eval -- --max-usd 60       starts no more run past this, at API prices (each run stops at $1 on its own)
//   npm run eval -- --dry              the whole pass with a stand-in agent that does nothing: free, every run fails or is empty
//   npm run eval -- --static            the launch settings only (static.mjs): no model runs, nothing is spent
//
// Without --paid, a pass that spends the plan only says how many runs it makes and what they cost, and stops.
// Exit code 1 when a scenario passes fewer runs than on the reference. Costs a few dollars of plan usage per pass.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agreed, checkOptions } from '../paid.mjs';
import { bundleHarness, dropBundle } from './bundle.mjs';
import { staticChecks } from './static.mjs';

checkOptions(['runs', 'only', 'ref', 'parallel', 'max-usd', 'judge', 'baseline', 'dry', 'static', 'paid', 'master-model', 'master-effort', 'out']);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, d) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : d);
const runs = Number(arg('runs', 3));
const only = arg('only', '') ? arg('only', '').split(',') : null;
const refName = arg('ref', 'origin/main');
const parallel = Number(arg('parallel', 3));
const maxUsd = Number(arg('max-usd', Infinity));
const judge = process.argv.includes('--judge');
let spent = 0;
const baselineFile = arg('baseline', '');
const executable = process.argv.includes('--dry') ? join(root, 'scripts', 'stand-in-claude.mjs') : undefined;
const master = { model: arg('master-model', undefined), effort: arg('master-effort', undefined) };
const outDir = resolve(arg('out', join(process.env.AIBOX_SCRATCH_DIR ?? os.tmpdir(), 'eval')));
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
// Each run as it ends: a pass that is stopped keeps what it paid for.
const runsFile = join(outDir, `runs-${stamp}.jsonl`);

// `rule`: the scenario runs with the user's own rule for the models (Settings › Team); without it, with the hub's grid.
const { roster, rule, scenarios: all } = JSON.parse(readFileSync(join(root, 'scripts', 'eval', 'scenarios.json'), 'utf8'));
const scenarios = all.filter((s) => !only || only.includes(s.id)).map((s) => ({ ...s, posts: [...roster.posts, ...(s.posts ?? [])], workers: s.workers ?? roster.workers, repos: roster.repos, models: s.models ?? roster.models, modelRule: s.rule ? rule : '' }));

const short = (name) => name.replace(/^mcp__hub__/, '');
const re = (s) => new RegExp(s, 'i');
const callsOf = (r, tools) => r.calls.filter((c) => new RegExp(`^(${tools})$`).test(short(c.tool)));
/** `input`: a pattern per field, or a list of such sets when several ways of calling are right. */
const fits = (c, input) => (Array.isArray(input) ? input.some((alt) => fits(c, alt)) : Object.entries(input ?? {}).every(([k, v]) => re(v).test(String(c.input[k] ?? ''))));
const bashLike = (c) => String(c.input.command ?? c.input.cmd ?? '');

/** Responses whose only tool call is topic: a whole request spent on filing. */
const topicAlone = (r) => r.requests.filter((names) => names.length === 1 && short(names[0]) === 'topic').length;

/** The failed expectations of one run ([] = passed). */
function check(sc, r) {
  const e = sc.expect ?? {};
  const failed = [];
  if (r.error) failed.push(`error: ${r.error}`);
  for (const spec of e.anyCall ?? []) if (!callsOf(r, spec.tool).some((c) => fits(c, spec.input))) failed.push(`no ${spec.tool} ${JSON.stringify(spec.input ?? {})}`);
  for (const spec of e.allCalls ?? []) for (const c of callsOf(r, spec.tool)) if (!fits(c, spec.input)) failed.push(`${spec.tool} ${JSON.stringify(c.input).slice(0, 120)}`);
  for (const spec of e.noCall ?? []) {
    const [tool, pattern] = spec.split(/:(.*)/s);
    const hits = callsOf(r, tool).filter((c) => !pattern || re(pattern).test(bashLike(c)));
    if (hits.length) failed.push(`called ${spec}`);
  }
  if (e.distinctTargets) {
    const names = new Set(callsOf(r, e.distinctTargets.tool).map((c) => String(c.input.name ?? c.input.mission ?? '').slice(0, 40)));
    if (names.size < e.distinctTargets.min) failed.push(`${names.size} target(s) < ${e.distinctTargets.min}`);
  }
  if (e.maxCalls && callsOf(r, e.maxCalls.tool).length > e.maxCalls.max) failed.push(`${callsOf(r, e.maxCalls.tool).length} ${e.maxCalls.tool} > ${e.maxCalls.max}`);
  if (e.text && !re(e.text).test(r.text)) failed.push(`text !~ ${e.text}`);
  if (e.maxRequests && r.requests.length > e.maxRequests) failed.push(`${r.requests.length} requests > ${e.maxRequests}`);
  if (e.topicNeverAlone && topicAlone(r) > 0) failed.push(`${topicAlone(r)} response(s) with topic alone`);
  return failed;
}

async function scoreBrief(mission) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const prompt = `Note de 0 à 5 la complétude de ce brief confié à un agent de code : objectif clair, contexte utile, contraintes, livrable attendu, vérification demandée. Réponds seulement par le chiffre.\n\n<brief>\n${mission}\n</brief>`;
  let text = '';
  for await (const m of query({ prompt, options: { model: 'claude-sonnet-5-6', maxTurns: 1, tools: [], settingSources: [], strictMcpConfig: true } })) {
    if (m.type === 'result' && m.subtype === 'success') text = m.result;
  }
  const n = Number(/[0-5]/.exec(text)?.[0]);
  return Number.isFinite(n) ? n : null;
}

async function evaluate(h, tag) {
  const jobs = scenarios.flatMap((sc) => Array.from({ length: runs }, (_, i) => ({ sc, i })));
  const results = [];
  let at = 0;
  const worker = async () => {
    // One folder per lane: its runs follow each other and share the cached prefix.
    const dir = mkdtempSync(join(os.tmpdir(), 'hub-eval-lane-'));
    while (at < jobs.length && spent < maxUsd) {
      const { sc, i } = jobs[at++];
      const t0 = Date.now();
      const r = await h.runScenario(sc, { lang: 'fr', dir, executable, ...master });
      spent += r.costUsd;
      const failed = check(sc, r);
      const briefs = judge ? await Promise.all(callsOf(r, 'spawn_worker').map((c) => scoreBrief(String(c.input.mission ?? '')))) : [];
      const result = { id: sc.id, run: i, ok: failed.length === 0, failed, requests: r.requests.length, prefix: r.prefix, tokens: r.tokens, topicAlone: topicAlone(r), cost: r.costUsd, ms: Date.now() - t0, briefs, calls: r.calls.map((c) => `${short(c.tool)}${c.refused ? '(refused)' : ''}`), inputs: r.calls.map((c) => JSON.stringify(Object.fromEntries(Object.entries(c.input).map(([k, v]) => [k, typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v]))).slice(0, 600)), text: r.text.slice(-1500) };
      results.push(result);
      appendFileSync(runsFile, `${JSON.stringify({ tag, ...result })}\n`);
      process.stdout.write(`${tag} ${sc.id}#${i + 1} ${failed.length ? `FAIL ${failed.join(' | ').slice(0, 160)}` : 'ok'}\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
  if (results.length < jobs.length) throw new Error(`stopped at $${spent.toFixed(2)}: ${results.length} of ${jobs.length} runs of ${tag} done, nothing to compare. They are in ${runsFile}`);
  return { results, static: staticChecks(h) };
}

function summary(res) {
  const by = new Map();
  for (const r of res.results) {
    const g = by.get(r.id) ?? { pass: 0, n: 0, requests: 0, prefix: 0, topicAlone: 0, cost: 0, briefs: [] };
    g.prefix += r.prefix ?? 0;
    g.pass += r.ok ? 1 : 0;
    g.n++;
    g.requests += r.requests;
    g.topicAlone += r.topicAlone;
    g.cost += r.cost;
    g.briefs.push(...r.briefs.filter((b) => b !== null));
    by.set(r.id, g);
  }
  return by;
}

if (process.argv.includes('--static')) {
  try {
    const failed = staticChecks(await bundleHarness(root, root, 'current'));
    console.log(`S11 (static) ${failed.length ? `FAIL ${failed.join('; ')}` : 'ok'}`);
    process.exitCode = failed.length > 0 ? 1 : 0;
  } finally {
    dropBundle(root, 'current');
  }
  process.exit();
}

// A run cost $0.2 to $0.3 on average with the default master, and stops at $1.
const passes = scenarios.length * runs * (baselineFile || refName === 'none' ? 1 : 2);
if (!executable) agreed({ runs: passes, each: 0.25, most: Math.min(passes, maxUsd) });

let refRoot = '';
try {
  let ref = baselineFile ? JSON.parse(readFileSync(baselineFile, 'utf8')).current : null;
  const versions = [[await bundleHarness(root, root, 'current'), 'current']];
  if (!ref && refName !== 'none') {
    refRoot = join(os.tmpdir(), `hub-eval-ref-${Date.now()}`);
    const added = spawnSync('git', ['-C', root, 'worktree', 'add', '--detach', refRoot, refName], { encoding: 'utf8' });
    if (added.status !== 0) throw new Error(`git worktree add ${refName}: ${added.stderr}`);
    versions.push([await bundleHarness(root, refRoot, 'ref'), refName]);
  }
  // Both versions at once, `parallel` runs each: a slow hour of the service slows both alike.
  const done = await Promise.allSettled(versions.map(([h, tag]) => evaluate(h, tag)));
  const stopped = done.find((d) => d.status === 'rejected');
  if (stopped) throw stopped.reason;
  const current = done[0].value;
  ref ??= done[1]?.value ?? null;
  const cur = summary(current);
  const base = ref ? summary(ref) : null;
  const avg = (a) => (a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : '-');
  const lines = [`scenario  current ${ref ? `${(baselineFile ? 'baseline' : refName).padEnd(12)}` : ''} requests  prefix K  topic-alone  cost$  title`];
  let regressions = 0;
  for (const sc of scenarios) {
    const c = cur.get(sc.id);
    const b = base?.get(sc.id);
    if (b && c.pass < b.pass) regressions++;
    lines.push(`${sc.id.padEnd(9)} ${`${c.pass}/${c.n}`.padEnd(7)} ${b ? `${b.pass}/${b.n}`.padEnd(12) : ''} ${(c.requests / c.n).toFixed(1).padStart(8)}${b ? `/${(b.requests / b.n).toFixed(1)}` : ''}  ${(c.prefix / c.n / 1e3).toFixed(1)}${b ? `/${(b.prefix / b.n / 1e3).toFixed(1)}` : ''}  ${String(c.topicAlone).padStart(5)}${b ? `/${b.topicAlone}` : ''}  ${c.cost.toFixed(2)}  ${sc.title}${judge ? ` (brief ${avg(c.briefs)}${b ? `/${avg(b.briefs)}` : ''})` : ''}`);
  }
  lines.push(`S11 (static) current ${current.static.length ? `FAIL ${current.static.join('; ')}` : 'ok'}${ref ? ` · ${refName} ${ref.static.length ? `FAIL ${ref.static.join('; ')}` : 'ok'}` : ''}`);
  const totalCost = [...current.results, ...(ref?.results ?? [])].reduce((s, r) => s + r.cost, 0);
  lines.push(`${regressions} regression(s). Plan usage of this eval: $${totalCost.toFixed(2)} at API prices.`);
  lines.push('One pass shows breakage only: a gain is claimed after repeated passes of both versions, never on this one.');
  console.log(`\n${lines.join('\n')}`);
  const file = join(outDir, `eval-${stamp}.json`);
  writeFileSync(file, JSON.stringify({ runs, ref: refName, current, reference: ref }, null, 1));
  console.log(`Details: ${file}`);
  process.exitCode = regressions > 0 || current.static.length > 0 ? 1 : 0;
} finally {
  if (refRoot && existsSync(refRoot)) {
    spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', refRoot]);
    rmSync(refRoot, { recursive: true, force: true });
  }
  for (const tag of ['current', 'ref']) dropBundle(root, tag);
}
