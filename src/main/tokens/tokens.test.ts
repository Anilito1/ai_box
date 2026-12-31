import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { amountTokens, NO_FILTERS, type Category, type TokenFilters, type TokenReport } from '../../shared/tokens';
import { indexer, type Sources } from './indexer';
import { labelOf, programOf } from './parts';
import { detail, report, type Roster } from './query';
import { openStore, Store } from './store';

const T0 = Date.UTC(2026, 5, 10, 9);
const MODEL = 'claude-opus-5-6';
const roster: Roster = { masters: ['hub-maitre'], workers: ['hub-api'], topics: [] };
/** Text of about `tokens` tokens, as the index estimates them. */
const text = (tokens: number) => 'x'.repeat(Math.round(tokens * 3.5));

interface Sizes {
  input?: number;
  write?: number;
  read?: number;
  output: number;
}

/** Left alone for a while: its last answer is over, and counted. */
const settle = (path: string) => utimesSync(path, new Date(T0), new Date(T0));

/** A made-up Claude Code journal, written line by line. */
function journal(session: string, name = 'hub-api') {
  const lines: string[] = [];
  let at = T0;
  let n = 0;
  const push = (o: object) => lines.push(JSON.stringify({ ...o, timestamp: new Date(at).toISOString(), sessionId: session, cwd: '/home/demo/shop' }));
  if (name) push({ type: 'agent-name', agentName: name });
  const api = {
    lines,
    wait(ms: number) {
      at += ms;
      return api;
    },
    user(tokens: number) {
      at += 1000;
      push({ type: 'user', message: { role: 'user', content: text(tokens) } });
      return api;
    },
    answer(u: Sizes, content: object[] = [{ type: 'text', text: text(u.output) }], id = `msg_${session}_${n}`) {
      at += 1000;
      n++;
      const usage = { input_tokens: u.input ?? 0, cache_creation_input_tokens: u.write ?? 0, cache_read_input_tokens: u.read ?? 0, output_tokens: u.output };
      push({ type: 'assistant', requestId: `req_${id}`, message: { id, model: MODEL, content, usage } });
      return api;
    },
    result(call: string, tokens: number) {
      at += 1000;
      push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: [{ type: 'text', text: text(tokens) }] }] } });
      return api;
    },
    raw(o: object) {
      at += 1000;
      push(o);
      return api;
    },
  };
  return api;
}

const bash = (id: string, command = 'npm test --token=SECRET') => ({ type: 'tool_use', id, name: 'Bash', input: { command } });

/** One command of 5,000 tokens of result, then two more requests that read it again. */
function commandRun(session: string) {
  return journal(session)
    .user(1000)
    .answer({ write: 11_000, output: 100 }, [bash('t1')])
    .result('t1', 5000)
    .answer({ read: 11_000, write: 5100, output: 200 })
    .user(50)
    .answer({ read: 16_100, write: 250, output: 300 });
}
const COMMAND_RUN_TOKENS = 11_100 + 16_300 + 16_650;

function setup(changed: (root: string) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'hub-tokens-'));
  const sources: Sources = { claude: [join(root, 'projects')], codex: [join(root, 'codex')], usage: join(root, 'usage') };
  const store = new Store(join(root, 'index.sqlite'));
  const index = indexer(store, () => sources, () => changed(root));
  const file = (path: string) => {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    return full;
  };
  return {
    store,
    root,
    sources,
    file,
    write: (path: string, lines: string[]) => {
      const full = file(path);
      writeFileSync(full, `${lines.join('\n')}\n`);
      settle(full);
    },
    run: () => index.run(),
    report: (filters: Partial<TokenFilters> = {}) => report(store, { filters: { ...NO_FILTERS, period: 'all', ...filters }, from: 0, to: T0 + 1e9, roster }),
    detail: (category: Category) => detail(store, { filters: { ...NO_FILTERS, period: 'all' }, from: 0, to: T0 + 1e9, roster }, category),
    done: () => {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const line = (r: TokenReport, category: Category) => r.categories.find((c) => c.category === category);
const tokensOf = (r: TokenReport, category: Category) => (line(r, category) ? amountTokens(line(r, category)!) : 0);
const near = (actual: number, expected: number, within: number, what: string) => assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not ${expected} ± ${within}`);
const sums = (r: TokenReport) => {
  near(r.categories.reduce((n, c) => n + amountTokens(c), 0), amountTokens(r.total), 0.5, 'the categories add up to the total');
  near(r.categories.reduce((n, c) => n + c.units, 0), r.total.units, 1e-9, 'and so do their weighted values');
};

test('a tool result costs when it comes, then each time it is read again; the lines add up to the counters', async () => {
  const t = setup();
  try {
    t.write('projects/p/a.jsonl', commandRun('a').lines);
    await t.run();
    const r = t.report();
    assert.equal(amountTokens(r.total), COMMAND_RUN_TOKENS);
    sums(r);
    const commands = line(r, 'commands')!;
    near(commands.write, 5000, 300, 'written to the cache once, with its call');
    near(commands.read, 5000, 300, 'read again by the one request after');
    near(commands.reread, commands.read, 1, 'what is read is what is read again');
    assert.equal(tokensOf(r, 'unknown') < 100, true, 'next to nothing is left unexplained');
    const [action] = t.detail('commands').actions;
    assert.equal(action.label, 'npm test', 'the program and its verb, never the rest of the command');
    assert.equal(action.name, 'hub-api');
  } finally {
    t.done();
  }
});

test('a message repeated in its journal, or copied into another one, is counted once', async () => {
  const t = setup();
  try {
    const one = journal('a').user(100).answer({ write: 2000, output: 50 }, undefined, 'm1');
    // The CLI writes a line per block of an answer, each with the answer's usage; the last has the final output.
    one.answer({ write: 2000, output: 60 }, undefined, 'm1').answer({ read: 2000, write: 100, output: 10 }, undefined, 'm2');
    t.write('projects/p/a.jsonl', one.lines);
    // A resumed conversation starts its file with a copy of the history.
    t.write('projects/p/b.jsonl', [...one.lines, ...journal('b').wait(60_000).user(20).answer({ read: 2100, write: 40, output: 30 }, undefined, 'm3').lines]);
    await t.run();
    assert.equal(amountTokens(t.report().total), 2060 + 2110 + 2170);
    sums(t.report());
  } finally {
    t.done();
  }
});

test("a sub-agent's journal is its conversation's, under Sub-agents or under what it did", async () => {
  const t = setup();
  try {
    t.write('projects/p/a.jsonl', commandRun('a').lines);
    t.write('projects/p/a/subagents/agent-x.jsonl', journal('a', '').user(300).answer({ write: 4000, output: 100 }, [bash('s1')], 'sub1').result('s1', 2000).answer({ read: 4000, write: 2100, output: 80 }, undefined, 'sub2').lines);
    await t.run();
    const together = t.report();
    assert.equal(amountTokens(together.total), COMMAND_RUN_TOKENS + 4100 + 6180);
    assert.equal(tokensOf(together, 'agents'), 4100 + 6180);
    sums(together);
    const split = t.report({ splitAgents: true });
    assert.equal(tokensOf(split, 'agents'), 0);
    assert.ok(tokensOf(split, 'commands') > tokensOf(together, 'commands'));
    sums(split);
    assert.equal(together.conversations.length, 1);
  } finally {
    t.done();
  }
});

test('after a summary, what came before is no longer read again', async () => {
  const t = setup();
  try {
    const j = commandRun('a');
    j.raw({ type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 16_650 } });
    j.raw({ type: 'user', isCompactSummary: true, message: { role: 'user', content: text(2000) } });
    j.user(100).answer({ write: 12_100, output: 100 }).user(50).answer({ read: 12_100, write: 150, output: 40 });
    t.write('projects/p/a.jsonl', j.lines);
    await t.run();
    const r = t.report();
    sums(r);
    near(line(r, 'commands')!.read, 5000, 300, 'the command is read by the one request before the summary only');
    assert.ok(tokensOf(r, 'compaction') >= 3500, 'the summary, written then read');
  } finally {
    t.done();
  }
});

test('a cache left to expire is shown as what writing it again cost', async () => {
  const t = setup();
  try {
    const j = journal('a').user(1000).answer({ write: 30_000, output: 100 });
    j.wait(2 * 3_600_000).user(50).answer({ write: 30_200, output: 100 });
    t.write('projects/p/a.jsonl', j.lines);
    await t.run();
    const r = t.report();
    sums(r);
    near(tokensOf(r, 'cache'), 30_000, 500, 'the whole context again');
    assert.equal(t.detail('cache').parts[0].detail, 'expired');
  } finally {
    t.done();
  }
});

test('a journal read in pieces gives what reading it whole gives', async () => {
  const whole = setup();
  const pieces = setup();
  try {
    const lines = commandRun('a').lines;
    whole.write('projects/p/a.jsonl', lines);
    await whole.run();
    const path = pieces.file('projects/p/a.jsonl');
    // Cut in the middle of a line: the CLI is writing it.
    const full = `${lines.join('\n')}\n`;
    const cut = full.indexOf(lines[3]) + 40;
    writeFileSync(path, full.slice(0, cut));
    await pieces.run();
    appendFileSync(path, full.slice(cut));
    settle(path);
    await pieces.run();
    await pieces.run();
    const figures = (r: TokenReport) => r.categories.map((c) => [c.category, Math.round(amountTokens(c)), Math.round(c.reread)]);
    assert.deepEqual(figures(pieces.report()), figures(whole.report()));
  } finally {
    whole.done();
    pieces.done();
  }
});

test("a running conversation's last output is counted once it has stopped", async () => {
  const t = setup();
  try {
    const path = t.file('projects/p/a.jsonl');
    writeFileSync(path, `${commandRun('a').lines.join('\n')}\n`);
    await t.run();
    assert.equal(amountTokens(t.report().total), COMMAND_RUN_TOKENS - 300);
    settle(path);
    await t.run();
    await t.run();
    assert.equal(amountTokens(t.report().total), COMMAND_RUN_TOKENS);
  } finally {
    t.done();
  }
});

test('damaged lines, a cut end and a file written anew do not stop or double the count', async () => {
  const t = setup();
  try {
    const lines = commandRun('a').lines;
    const broken = [...lines.slice(0, 2), '{"type":"assistant", broken', '\u0000\u0001garbage', 'null', '[]', ...lines.slice(2)];
    t.write('projects/p/a.jsonl', broken);
    appendFileSync(t.file('projects/p/a.jsonl'), '{"type":"assistant","message":{"id":"cut');
    settle(t.file('projects/p/a.jsonl'));
    writeFileSync(t.file('projects/p/empty.jsonl'), '');
    await t.run();
    assert.equal(amountTokens(t.report().total), COMMAND_RUN_TOKENS);
    // Rewritten shorter (a rewind): read again from the start.
    t.write('projects/p/a.jsonl', lines.slice(0, 3));
    await t.run();
    assert.equal(amountTokens(t.report().total), 11_100);
    sums(t.report());
  } finally {
    t.done();
  }
});

test("the CLI's own totals bring in the calls its journal does not list, without spreading them", async () => {
  const t = setup();
  try {
    const j = journal('a').user(1000).answer({ write: 11_000, output: 100 }, [{ type: 'tool_use', id: 'w', name: 'WebSearch', input: { query: 'private words' } }]).result('w', 800).answer({ read: 11_000, write: 900, output: 100 });
    j.raw({ type: 'cost-state', startTime: T0 - 1000, modelUsage: { [MODEL]: { inputTokens: 14_000, outputTokens: 700, cacheReadInputTokens: 11_000, cacheCreationInputTokens: 11_900, webSearchRequests: 1 } } });
    t.write('projects/p/a.jsonl', j.lines);
    await t.run();
    const r = t.report();
    sums(r);
    assert.equal(amountTokens(r.total), 14_000 + 700 + 11_000 + 11_900);
    assert.ok(tokensOf(r, 'websearch') >= 14_000, 'the search call of its own');
    assert.equal(JSON.stringify(t.detail('websearch')).includes('private words'), false);
  } finally {
    t.done();
  }
});

test('a Codex rollout: its counters, its command and its output', async () => {
  const t = setup();
  try {
    const at = new Date(T0).toISOString();
    const item = (type: string, payload: object) => JSON.stringify({ timestamp: at, type, payload });
    const usage = (id: string, input: number, cached: number, output: number) => item('token_usage_record', { response_id: id, usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 0 } });
    t.write('codex/2026/06/10/rollout-a.jsonl', [
      item('session_meta', { id: 'c1', cwd: '/home/demo/shop', base_instructions: { text: text(3000) } }),
      item('turn_context', { model: 'gpt-6-astra' }),
      item('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: text(500) }] }),
      item('response_item', { type: 'function_call', call_id: 'c', name: 'shell', arguments: '{"command":["git","status"]}' }),
      usage('r1', 4000, 0, 60),
      item('response_item', { type: 'function_call_output', call_id: 'c', output: text(2000) }),
      usage('r2', 6100, 4000, 50),
    ]);
    await t.run();
    const r = t.report();
    sums(r);
    assert.equal(amountTokens(r.total), 4060 + 6150);
    near(tokensOf(r, 'commands'), 2060, 300, 'the call and its output');
    assert.deepEqual(r.providers.map((p) => p.id), ['openai']);
  } finally {
    t.done();
  }
});

test('labels name what was done, never what was written', () => {
  assert.equal(programOf('cd /home/demo && API_KEY=abc curl https://x.test/?k=1'), 'curl');
  assert.equal(programOf('git commit -m "private message"'), 'git commit');
  assert.equal(labelOf('Read', { file_path: '/home/demo/shop/secret-plan.md' }), 'secret-plan.md');
  assert.equal(labelOf('WebFetch', { url: 'https://docs.example.com/a?token=abc', prompt: 'private' }), 'docs.example.com');
  assert.equal(labelOf('mcp__demo__send', { body: 'private' }), '');
});

const figures = (r: TokenReport) => r.categories.map((c) => [c.category, Math.round(amountTokens(c)), Math.round(c.reread), Math.round(c.output)]);

test('a server that tells the prompt size at the end of the answer, not at its start', async () => {
  const t = setup();
  try {
    const call = bash('t1');
    const j = journal('a')
      .user(1000)
      .answer({ output: 0 }, [{ type: 'text', text: text(50) }], 'm1')
      .answer({ input: 11_000, output: 100 }, [call], 'm1')
      .result('t1', 5000)
      .answer({ output: 0 }, [], 'm2')
      .answer({ read: 11_000, write: 5100, output: 100 }, [{ type: 'text', text: text(100) }], 'm2');
    t.write('projects/p/a.jsonl', j.lines);
    await t.run();
    const r = t.report();
    assert.equal(amountTokens(r.total), 11_100 + 16_200);
    sums(r);
    near(tokensOf(r, 'commands'), 5100, 600, 'the command keeps its result');
    assert.ok(tokensOf(r, 'unknown') < 500);
  } finally {
    t.done();
  }
});

test('an answer that goes on after a long pause keeps what comes late', async () => {
  const whole = setup();
  const paused = setup();
  try {
    const head = journal('a').user(1000).answer({ write: 11_000, output: 100 }, [{ type: 'text', text: text(100) }], 'm1');
    const count = head.lines.length;
    head.answer({ write: 11_000, output: 700 }, [bash('t1')], 'm1').result('t1', 5000).answer({ read: 11_000, write: 6000, output: 50 }, [{ type: 'text', text: text(50) }], 'm2');
    whole.write('projects/p/a.jsonl', head.lines);
    await whole.run();
    paused.write('projects/p/a.jsonl', head.lines.slice(0, count));
    await paused.run();
    paused.write('projects/p/a.jsonl', head.lines);
    await paused.run();
    assert.equal(amountTokens(paused.report().total), amountTokens(whole.report().total));
    near(tokensOf(paused.report(), 'commands'), tokensOf(whole.report(), 'commands'), 1200, 'the late command is still a command');
    assert.deepEqual(paused.detail('commands').actions.map((a) => a.label), ['npm test']);
  } finally {
    whole.done();
    paused.done();
  }
});

test('a copied conversation, or a second account linked to the same folders, adds nothing anywhere', async () => {
  const alone = setup();
  const copied = setup();
  try {
    const lines = commandRun('a').lines;
    alone.write('projects/p/a.jsonl', lines);
    await alone.run();
    copied.write('projects/p/a.jsonl', lines);
    await copied.run();
    copied.write('projects/p/b.jsonl', lines);
    await copied.run();
    const actions = (t: typeof alone) => t.detail('commands').actions.reduce((n, a) => n + amountTokens(a) + a.reread, 0);
    assert.deepEqual(figures(copied.report()), figures(alone.report()));
    near(actions(copied), actions(alone), 1, 'nor in the detail');
    const link = join(copied.root, 'other-account');
    symlinkSync(join(copied.root, 'projects'), link, 'junction');
    copied.sources.claude.push(link);
    await copied.run();
    assert.deepEqual(figures(copied.report()), figures(alone.report()));
    near(actions(copied), actions(alone), 1, 'nor once an account is added');
  } finally {
    alone.done();
    copied.done();
  }
});

test('a journal that shrinks while it is read, or holds a line of an unknown shape, stops nothing', { timeout: 20_000 }, async () => {
  let cut = '';
  const t = setup(() => {
    if (cut) truncateSync(cut, 200);
    cut = '';
  });
  try {
    t.write('projects/p/a.jsonl', commandRun('a').lines);
    const odd = commandRun('b').lines;
    odd.splice(2, 0, JSON.stringify({ type: 'user', message: { role: 'user', content: [null] } }));
    t.write('projects/p/b.jsonl', odd);
    cut = t.file('projects/p/a.jsonl');
    await t.run();
    assert.equal(amountTokens(t.report().total), COMMAND_RUN_TOKENS);
    settle(t.file('projects/p/a.jsonl'));
    await t.run();
    assert.equal(amountTokens(t.report().total), COMMAND_RUN_TOKENS);
  } finally {
    t.done();
  }
});

test('a damaged index is built again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-tokens-'));
  try {
    const path = join(dir, 'index.sqlite');
    writeFileSync(path, 'not a database at all '.repeat(500));
    const store = openStore(path, {});
    assert.equal(store.all('SELECT * FROM threads').length, 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a command is never labelled with a piece of its values or messages', () => {
  assert.equal(programOf("PGPASSWORD='correct horse battery' psql -h db"), 'psql');
  assert.equal(programOf('K=$(cat secretfile) run'), 'run');
  assert.equal(programOf('K=`cat secretfile` A="x y" git status'), 'git status');
  assert.equal(programOf('K=${V:-correct horse} psql'), 'psql');
  assert.equal(programOf('K=correct\\ horse psql'), 'psql');
  assert.equal(programOf('K="correct horse'), '');
  assert.equal(programOf(['git', 'commit', '-m', 'private words here']), 'git commit');
  assert.equal(programOf(['psql', 'private']), 'psql');
  assert.equal(programOf(['bash', '-lc', 'cd /home/demo && npm test']), 'npm test');
});

