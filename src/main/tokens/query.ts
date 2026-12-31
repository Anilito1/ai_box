// What the screen asks of the index: the ranking of a period, the costliest actions of a category, and what the
// user's own figures say could be changed.

import type { Amount, Category, CategoryLine, Choice, TokenAction, TokenAdvice, TokenDetail, TokenFilters, TokenReport } from '../../shared/tokens';
import { SLOT } from './engine';
import { priceName, priceOf, type Price } from './prices';
import type { Store } from './store';

/** Who holds a conversation and what it is about, as the hub knows it: the journals only give names. */
export interface Roster {
  masters: string[];
  workers: string[];
  topics: { id: string; title: string; workers: string[] }[];
}

export interface Scope {
  filters: TokenFilters;
  from: number;
  to: number;
  roster: Roster;
}

export const providerOfModel = (model: string): string =>
  /^(claude|anthropic\.)/i.test(model) ? 'anthropic' : /^(gpt|o\d|codex)/i.test(model) ? 'openai' : /^gemini/i.test(model) ? 'gemini' : /^deepseek/i.test(model) ? 'deepseek' : /^qwen/i.test(model) ? 'alibaba' : 'other';

/** Advice is given from this share of what is shown: under it, a change would not be felt. */
const WORTH = 0.02;
const LONG_CONTEXT = 100_000;
const BIG_RESULT = 10_000;
const ACTIONS = 40;
/** Entries of a server that are there whether it is used or not. */
const STANDING = "('definitions','instructions','listing')";

const SUMS = 'SUM(b.input) input, SUM(b.write) write, SUM(b.read) read, SUM(b.output) output, SUM(b.units) units, SUM(b.reread) reread, SUM(b.reread_units) rereadUnits';
const zero = (): Amount => ({ input: 0, write: 0, read: 0, output: 0, units: 0, reread: 0, rereadUnits: 0 });
function add(into: Amount, from: Amount): void {
  for (const k of ['input', 'write', 'read', 'output', 'units', 'reread', 'rereadUnits'] as const) into[k] += from[k];
}
const tokens = (a: Amount) => a.input + a.write + a.read + a.output;

interface ThreadRow {
  id: number;
  source: string;
  session: string;
  sub: number;
  agent: string;
  name: string;
  folder: string;
  first_at: number;
}

/** Every conversation's threads, a sub-agent's under its conversation's name. */
function threadsOf(store: Store): ThreadRow[] {
  const rows = store.all<ThreadRow>('SELECT id, source, session, sub, agent, name, folder, first_at FROM threads');
  const main = new Map(rows.filter((t) => !t.sub).map((t) => [t.session, t]));
  return rows.map((t) => (t.sub ? { ...t, name: main.get(t.session)?.name ?? '', folder: main.get(t.session)?.folder ?? t.folder, first_at: main.get(t.session)?.first_at ?? t.first_at } : t));
}

const roleOf = (name: string, roster: Roster): 'master' | 'worker' | 'outside' =>
  roster.masters.includes(name) ? 'master' : roster.workers.includes(name) || /^hub-/.test(name) ? 'worker' : 'outside';

const rolled = new WeakMap<Store, string>();

/**
 * The period's buckets summed once per thread, model and part, in a temporary table the other questions read: a
 * long history has hundreds of thousands of buckets, and every question scanning them again took seconds.
 */
function roll(store: Store, scope: Scope): void {
  const [from, to] = bounds(scope);
  const key = `${store.revision} ${from} ${Math.floor(to / SLOT)}`;
  if (rolled.get(store) === key) return;
  rolled.set(store, key);
  store.db.exec('DROP TABLE IF EXISTS temp.rolled');
  store.run(
    `CREATE TEMP TABLE rolled AS SELECT thread, model, cat, detail, SUM(input) input, SUM(write) write, SUM(read) read, SUM(output) output,
     SUM(units) units, SUM(reread) reread, SUM(reread_units) reread_units FROM buckets WHERE slot >= ? AND slot < ? GROUP BY thread, model, cat, detail`,
    from, to);
}

/** The threads the filters keep, and the models of the period they keep, put in temporary tables. */
function select(store: Store, scope: Scope): { all: ThreadRow[]; threads: Map<number, ThreadRow> } {
  const { filters: f, roster } = scope;
  const topic = f.topic ? (roster.topics.find((x) => x.id === f.topic)?.workers ?? []) : null;
  const all = threadsOf(store);
  const kept = new Map(
    all
      .filter((t) => (!f.conversation || t.session === f.conversation) && (!f.name || t.name === f.name) && (!f.role || roleOf(t.name, roster) === f.role) && (!topic || topic.includes(t.name)))
      .map((t) => [t.id, t]),
  );
  roll(store, scope);
  const models = store
    .all<{ model: string }>('SELECT DISTINCT model FROM rolled')
    .map((r) => r.model)
    .filter((m) => (!f.provider || providerOfModel(m) === f.provider) && (!f.model || m === f.model));
  store.db.exec('CREATE TEMP TABLE IF NOT EXISTS picked(thread INTEGER PRIMARY KEY); CREATE TEMP TABLE IF NOT EXISTS named(model TEXT PRIMARY KEY); DELETE FROM picked; DELETE FROM named;');
  store.transaction(() => {
    for (const id of kept.keys()) store.run('INSERT INTO picked VALUES(?)', id);
    for (const m of models) store.run('INSERT OR IGNORE INTO named VALUES(?)', m);
  });
  return { all, threads: kept };
}

const BUCKETS = 'FROM rolled b JOIN picked p ON p.thread = b.thread JOIN named n ON n.model = b.model JOIN threads t ON t.id = b.thread WHERE 1';
const bounds = (scope: Scope): [number, number] => [Math.floor(scope.from / SLOT) * SLOT, scope.to];

export function report(store: Store, scope: Scope): TokenReport {
  const { all, threads } = select(store, scope);
  const rows = store.all<Amount & { cat: Category; sub: number; model: string }>(`SELECT b.cat, t.sub, b.model, ${SUMS} ${BUCKETS} GROUP BY b.cat, t.sub, b.model`);
  const total = zero();
  const lines = new Map<Category, CategoryLine>();
  let unpriced = 0;
  for (const row of rows) {
    const category: Category = row.sub && !scope.filters.splitAgents ? 'agents' : row.cat;
    let line = lines.get(category);
    if (!line) lines.set(category, (line = { category, ...zero() }));
    add(line, row);
    add(total, row);
    if (!row.units && !priceOf(row.model, 0, scope.to, store.listed)) unpriced += tokens(row);
  }
  const categories = [...lines.values()].sort((a, b) => b.units - a.units || tokens(b) - tokens(a));
  return {
    from: scope.from,
    to: scope.to,
    total,
    categories,
    advice: advice(store, scope, total, threads),
    ...choices(store, scope, all),
    unpriced,
    unmeasuredCalls: unmeasured(store, scope),
    window: null,
  };
}

/** What each filter can be set to: everything the period holds, the biggest first. */
function choices(store: Store, scope: Scope, all: ThreadRow[]): Pick<TokenReport, 'providers' | 'conversations' | 'names' | 'topics' | 'models'> {
  const rows = store.all<{ thread: number; model: string; units: number; tokens: number }>(
    'SELECT thread, model, SUM(units) units, SUM(input + write + read + output) tokens FROM rolled GROUP BY thread, model');
  const threads = new Map(all.map((t) => [t.id, t]));
  type Weighed = Map<string, { weight: number; label: string; at?: number }>;
  const providers: Weighed = new Map();
  const conversations: Weighed = new Map();
  const names: Weighed = new Map();
  const models: Weighed = new Map();
  const weigh = (map: Weighed, id: string, label: string, weight: number, at?: number) => {
    if (!id) return;
    const entry = map.get(id) ?? { weight: 0, label, at };
    entry.weight += weight;
    map.set(id, entry);
  };
  for (const r of rows) {
    const t = threads.get(r.thread);
    if (!t) continue;
    // Unpriced models still have their place in the lists.
    const weight = r.units || r.tokens / 1e9;
    const provider = providerOfModel(r.model);
    weigh(providers, provider, provider, weight);
    if (scope.filters.provider && provider !== scope.filters.provider) continue;
    weigh(models, r.model, r.model, weight);
    weigh(names, t.name, t.name, weight);
    if (t.source !== 'app') weigh(conversations, t.session, t.name || t.folder, weight, t.first_at);
  }
  const list = (map: Weighed, max = 200): Choice[] =>
    [...map].sort((a, b) => b[1].weight - a[1].weight).slice(0, max).map(([id, v]) => ({ id, label: v.label, ...(v.at ? { at: v.at } : {}) }));
  return {
    providers: list(providers),
    conversations: list(conversations, 80),
    names: list(names),
    topics: scope.roster.topics.filter((x) => x.workers.some((w) => names.has(w))).map((x) => ({ id: x.id, label: x.title })),
    models: list(models),
  };
}

/** Web searches and page reads in conversations that keep no totals: their own model calls are not counted anywhere. */
function unmeasured(store: Store, scope: Scope): number {
  return store.all<{ n: number }>(
    `SELECT COUNT(*) n FROM causes c JOIN picked p ON p.thread = c.thread JOIN threads t ON t.id = c.thread
     WHERE c.kind != 'compaction' AND c.at >= ? AND c.at < ? AND NOT EXISTS(SELECT 1 FROM totals x JOIN threads m ON m.id = x.thread WHERE m.session = t.session AND x.at >= c.at)`,
    scope.from, scope.to)[0].n;
}

/** The request numbers of each thread that fall in the period. */
function spans(store: Store, scope: Scope): void {
  store.db.exec('CREATE TEMP TABLE IF NOT EXISTS span(thread INTEGER PRIMARY KEY, lo INTEGER, hi INTEGER); DELETE FROM span;');
  store.run(
    'INSERT INTO span SELECT r.thread, MIN(r.seq), MAX(r.seq) FROM requests r JOIN picked p ON p.thread = r.thread JOIN named n ON n.model = r.model WHERE r.at >= ? AND r.at < ? GROUP BY r.thread',
    scope.from, scope.to);
}

/**
 * A segment's figures within the period: what it cost when it came, if it came then, and what reading it again cost
 * over the requests of the period that held it (the difference of the thread's running totals).
 */
const COSTS = `
  SELECT s.thread, s.action, s.detail, s.label, s.at, s.tokens, s.cat, t.sub, t.agent,
    CASE WHEN s.at >= ? AND s.at < ? THEN s.dtokens ELSE 0 END dtokens,
    CASE WHEN s.at >= ? AND s.at < ? THEN s.dunits ELSE 0 END dunits,
    CASE WHEN s.first > 0 AND MIN(COALESCE(s.last, span.hi), span.hi) > MAX(s.first, span.lo - 1)
      THEN s.tokens * (COALESCE(a.cum_count, 0) - COALESCE(b.cum_count, 0)) ELSE 0 END rtokens,
    CASE WHEN s.first > 0 AND MIN(COALESCE(s.last, span.hi), span.hi) > MAX(s.first, span.lo - 1)
      THEN s.tokens * (COALESCE(a.cum_units, 0) - COALESCE(b.cum_units, 0)) ELSE 0 END runits
  FROM segments s JOIN span ON span.thread = s.thread JOIN threads t ON t.id = s.thread
  LEFT JOIN requests a ON a.thread = s.thread AND a.seq = MIN(COALESCE(s.last, span.hi), span.hi)
  LEFT JOIN requests b ON b.thread = s.thread AND b.seq = MAX(s.first, span.lo - 1)`;
const costArgs = (scope: Scope) => [scope.from, scope.to, scope.from, scope.to];

interface Grouped {
  thread: number;
  detail: string;
  label: string;
  at: number;
  dtokens: number;
  dunits: number;
  rtokens: number;
  runits: number;
  /** The size of its biggest piece in the context. */
  tokens: number;
}

/** The segments `where` keeps, gathered by `group`, the costliest first. */
function actions(store: Store, scope: Scope, where: string, args: string[], group: string, limit: number): Grouped[] {
  return store.all<Grouped>(
    // With a single MAX(), SQLite takes the other columns from that row: the biggest piece names the action.
    `SELECT thread, detail, label, at, SUM(dtokens) dtokens, SUM(dunits) dunits, SUM(rtokens) rtokens, SUM(runits) runits, MAX(tokens) tokens
     FROM (${COSTS} WHERE ${where}) GROUP BY ${group} HAVING SUM(dunits) + SUM(runits) + SUM(dtokens) > 0 ORDER BY SUM(dunits) + SUM(runits) DESC, SUM(dtokens) DESC LIMIT ${limit}`,
    ...costArgs(scope), ...args);
}

export function detail(store: Store, scope: Scope, category: Category): TokenDetail {
  const { threads } = select(store, scope);
  spans(store, scope);
  const split = scope.filters.splitAgents;
  // Under 'agents' when the sub-agents are kept together: their parts are what they did.
  const agents = category === 'agents' && !split;
  const inBuckets = agents ? '(t.sub = 1 OR b.cat = ?)' : split ? 'b.cat = ?' : 'b.cat = ? AND t.sub = 0';
  const parts = store.all<Amount & { detail: string; count: number }>(
    `SELECT ${agents ? 'b.cat' : 'b.detail'} detail, COUNT(*) count, ${SUMS} ${BUCKETS} AND ${inBuckets} GROUP BY 1 ORDER BY SUM(b.units) DESC`, category);
  const inSegments = agents ? '(t.sub = 1 OR s.cat = ?)' : split ? 's.cat = ?' : 's.cat = ? AND t.sub = 0';
  const rows = actions(store, scope, inSegments, [category], agents ? 'thread' : 'thread, action', ACTIONS);
  const list: TokenAction[] = rows.map((r) => {
    const t = threads.get(r.thread)!;
    const model = store.all<{ model: string }>('SELECT model FROM requests WHERE thread = ? AND at >= ? ORDER BY seq LIMIT 1', r.thread, r.at)[0]?.model ?? '';
    return {
      // A sub-agent's run is one line: what it was, not its first step.
      detail: agents && t.sub ? 'run' : r.detail,
      label: agents && t.sub ? t.agent : r.label,
      at: r.at,
      conversation: t.session,
      name: t.name || t.folder,
      model: priceName(model),
      agent: t.sub ? t.agent : '',
      // Raw kinds are not kept per action: what it brought in and what reading it again took.
      input: r.dtokens,
      write: 0,
      read: r.rtokens,
      output: 0,
      units: r.dunits + r.runits,
      reread: r.rtokens,
      rereadUnits: r.runits,
    };
  });
  return { parts, actions: list };
}

/** Each kind of token priced for a model other than the one that ran it. */
const repriced = (a: Amount, price: Price) => a.input * price.input + a.write * price.write5m + a.read * price.read + a.output * price.output;

function advice(store: Store, scope: Scope, total: Amount, threads: Map<number, ThreadRow>): TokenAdvice[] {
  if (total.units <= 0) return [];
  const found: TokenAdvice[] = [];
  const share = (units: number) => Math.round((1000 * units) / total.units) / 10;

  // Long conversations: what was read beyond LONG_CONTEXT tokens at each request.
  const long = store.all<{ model: string; over: number; n: number; all: number }>(
    `SELECT r.model, SUM(MAX(0, r.read - ${LONG_CONTEXT})) over, SUM(r.input + r.write + r.read > ${LONG_CONTEXT}) n, COUNT(*) "all"
     FROM requests r JOIN picked p ON p.thread = r.thread JOIN named m ON m.model = r.model WHERE r.counted = 1 AND r.at >= ? AND r.at < ? GROUP BY r.model`,
    scope.from, scope.to);
  const overUnits = long.reduce((s, r) => s + r.over * (priceOf(r.model, 0, scope.to, store.listed)?.read ?? 0), 0);
  const requests = long.reduce((s, r) => s + r.all, 0);
  if (overUnits) found.push({ kind: 'longContext', gain: overUnits, data: { percent: Math.round((100 * long.reduce((s, r) => s + r.n, 0)) / requests), tokens: LONG_CONTEXT } });

  const cache = store.all<{ detail: string; units: number; tokens: number }>(`SELECT b.detail, SUM(b.units) units, SUM(b.input + b.write) tokens ${BUCKETS} AND b.cat = 'cache' GROUP BY b.detail`);
  const expired = cache.find((c) => c.detail === 'expired');
  if (expired) found.push({ kind: 'cache', gain: expired.units, data: { percent: share(expired.units), tokens: expired.tokens } });

  // Screenshots against the text reads of the same pages, both measured on this user's own calls.
  const shots = store.all<{ units: number | null }>(`SELECT SUM(b.units) units ${BUCKETS} AND b.detail = 'screenshot'`)[0].units ?? 0;
  if (shots) {
    const size = (where: string) =>
      store.all<{ tokens: number | null; n: number }>(
        `SELECT AVG(s.tokens) tokens, COUNT(*) n FROM segments s JOIN picked p ON p.thread = s.thread WHERE s.at >= ? AND s.at < ? AND ${where}`, scope.from, scope.to)[0];
    const shot = size("s.detail = 'screenshot'");
    const text = size("s.detail IN ('get_page_text', 'read_page', 'browser_snapshot', 'find')");
    if (shot.tokens && text.tokens && text.n >= 3 && text.tokens < shot.tokens * 0.8)
      found.push({ kind: 'screenshots', gain: shots * (1 - text.tokens / shot.tokens), data: { count: shot.n, shot: Math.round(shot.tokens), text: Math.round(text.tokens) } });
  }

  // MCP servers that weighed in the context without one call.
  const standing = store.all<{ cat: Category; units: number; tokens: number }>(
    `SELECT b.cat, SUM(b.units) units, SUM(b.input + b.write + b.read + b.output) tokens ${BUCKETS} AND (b.cat LIKE 'mcp:%' OR b.cat = 'chrome') AND b.detail IN ${STANDING} GROUP BY b.cat ORDER BY 2 DESC`);
  for (const server of standing) {
    const used = store.all<{ n: number }>(
      `SELECT COUNT(*) n FROM segments s JOIN picked p ON p.thread = s.thread WHERE s.cat = ? AND s.at >= ? AND s.at < ? AND s.detail NOT IN ${STANDING} AND s.action NOT LIKE 'prefix:%'`,
      server.cat, scope.from, scope.to)[0].n;
    if (!used) {
      found.push({ kind: 'unusedMcp', gain: server.units, data: { server: server.cat === 'chrome' ? 'Claude in Chrome' : server.cat.slice(4), tokens: server.tokens } });
      break;
    }
  }

  // A lighter model for the work that was handed off (sub-agents), else for the most expensive one of the period.
  const byModel = store.all<Amount & { model: string; sub: number }>(`SELECT b.model, t.sub, ${SUMS} ${BUCKETS} GROUP BY b.model, t.sub`);
  const lighter = (model: string) => (/fable|mythos/.test(model) ? 'claude-opus-5-6' : /opus/.test(model) ? 'claude-sonnet-5-6' : '');
  const swaps = byModel
    .filter((r) => lighter(r.model) && r.units > 0)
    .map((r) => ({ ...r, to: lighter(r.model), gain: r.units - repriced(r, priceOf(lighter(r.model), 0, scope.to)!) }))
    .sort((a, b) => b.sub - a.sub || b.gain - a.gain);
  const swap = swaps.find((s) => s.gain >= total.units * WORTH);
  if (swap) found.push({ kind: 'model', gain: swap.gain, data: { from: swap.model, to: swap.to, percent: share(swap.units), agents: swap.sub } });

  // Very large results: what they cost beyond a bounded output, when they came and every time they were read again.
  spans(store, scope);
  const big = actions(store, scope, `s.tokens > ${BIG_RESULT} AND s.cat NOT IN ('system', 'user', 'compaction', 'agents') AND s.detail != 'screenshot'`, [], 'thread, action', 200);
  if (big.length) {
    const sizes = big.map((b) => ({ ...b, gain: (b.dunits + b.runits) * Math.max(0, 1 - BIG_RESULT / 2 / b.tokens) }));
    const first = sizes[0];
    found.push({ kind: 'bigResults', gain: sizes.reduce((s, b) => s + b.gain, 0), data: { count: big.length, tool: first.detail, label: first.label, name: threads.get(first.thread)?.name ?? '' } });
  }

  return found.filter((a) => a.gain >= total.units * WORTH).sort((a, b) => b.gain - a.gain).slice(0, 4);
}
