// What the token detail screen (renderer/tokens.ts) asks for and gets back from the indexer (main/tokens/).
//
// A category is what spent the tokens: an action of the agent's ('files', 'commands'…), an MCP server
// ('mcp:<name>'), or what surrounds the actions (the fixed prompt, the user's messages, the summaries, a prompt
// cache written again). Every measured token lands in exactly one, 'unknown' when nothing explains it.

export const FIXED_CATEGORIES = [
  'answer',
  'chrome',
  'websearch',
  'webfetch',
  'files',
  'commands',
  'edits',
  'agents',
  'tools',
  'system',
  'user',
  'compaction',
  'cache',
  'keepalive',
  'unknown',
] as const;
export type FixedCategory = (typeof FIXED_CATEGORIES)[number];
export type Category = FixedCategory | `mcp:${string}`;

export const TOKEN_PERIODS = ['window5h', 'week', 'today', 'month', 'all'] as const;
export type TokenPeriod = (typeof TOKEN_PERIODS)[number];

export interface TokenFilters {
  period: TokenPeriod;
  /** 'anthropic', 'openai', 'gemini', or another provider's id; '' for all. */
  provider: string;
  /** A conversation (the CLI's session id), '' for all. */
  conversation: string;
  /** A worker's or the master's name, '' for all. */
  name: string;
  role: '' | 'master' | 'worker' | 'outside';
  /** A topic id, '' for all. */
  topic: string;
  model: string;
  /** Sub-agents' tokens under what they did instead of under 'agents'. */
  splitAgents: boolean;
}

export const NO_FILTERS: TokenFilters = { period: 'window5h', provider: '', conversation: '', name: '', role: '', topic: '', model: '', splitAgents: false };

/**
 * Raw tokens by kind, their weighted value (USD at the official API list price, what the weighted share divides), and
 * the part of both that is content read again by later requests. `direct` is the rest: the first time it was paid.
 */
export interface Amount {
  input: number;
  write: number;
  read: number;
  output: number;
  units: number;
  reread: number;
  rereadUnits: number;
}

export const amountTokens = (a: Amount): number => a.input + a.write + a.read + a.output;

export interface CategoryLine extends Amount {
  category: Category;
}

export interface TokenAdvice {
  kind: 'longContext' | 'cache' | 'screenshots' | 'unusedMcp' | 'model' | 'bigResults';
  /** Weighted units that the advice would have saved on what is shown, an estimate. */
  gain: number;
  /** The figures the advice rests on, for its sentence. */
  data: Record<string, string | number>;
}

export interface Choice {
  id: string;
  label: string;
  /** When a conversation began, ms. */
  at?: number;
}

export interface TokenReport {
  /** The bounds the period came to, in ms; 0 for no lower bound. */
  from: number;
  to: number;
  total: Amount;
  categories: CategoryLine[];
  advice: TokenAdvice[];
  /** What the filters can be set to, from what the index holds in the period. */
  providers: Choice[];
  conversations: Choice[];
  names: Choice[];
  topics: Choice[];
  models: Choice[];
  /** Tokens of models without a known price: in the raw figures, not in the weighted ones. */
  unpriced: number;
  /** Web searches and page reads whose own model call no journal of theirs counts. */
  unmeasuredCalls: number;
  /** The provider's own measure of the window, when the period is one of its windows. */
  window: { used: number; resetsAt: number } | null;
}

export interface TokenProgress {
  /** Journals read, and journals in all; equal once the index is up to date. */
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
}

export interface TokenState {
  report: TokenReport;
  progress: TokenProgress;
}

/** One costly action of a category: what it was, when, where. Never its content. */
export interface TokenAction extends Amount {
  /** The tool or the source ('Read', 'instructions'…). */
  detail: string;
  /** A few safe words: a file's name, a command's program, a site's host. */
  label: string;
  at: number;
  /** The conversation it belongs to, and who held it. */
  conversation: string;
  name: string;
  model: string;
  agent: string;
}

export interface TokenDetail {
  /** By tool or source, the biggest first. */
  parts: (Amount & { detail: string; count: number })[];
  actions: TokenAction[];
}

const HOUR = 3_600_000;

/**
 * The bounds of a period, ms. The 5 h window and the week are the plan's own when its reset times are known and still
 * ahead, else the last 5 hours and the last 7 days. Reset times are in seconds, as the plan gives them.
 */
export function periodBounds(period: TokenPeriod, now: number, resets: { fiveHour: number | null; sevenDay: number | null }): { from: number; to: number; plan: boolean } {
  const to = now + HOUR;
  const windowed = (seconds: number | null, length: number) => {
    const reset = seconds === null ? null : seconds * 1000;
    const plan = reset !== null && reset > now && reset - length <= now;
    return { from: plan ? reset - length : now - length, to, plan };
  };
  if (period === 'window5h') return windowed(resets.fiveHour, 5 * HOUR);
  if (period === 'week') return windowed(resets.sevenDay, 7 * 24 * HOUR);
  if (period === 'all') return { from: 0, to, plan: false };
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (period === 'month') day.setDate(1);
  return { from: day.getTime(), to, plan: false };
}

const FILTER_MAX = 200;
const text = (v: unknown): string => (typeof v === 'string' && v.length <= FILTER_MAX ? v : '');

/** The filters a page asked with, whatever it sent: what is not one of theirs is left out. */
export function parseFilters(raw: unknown): TokenFilters {
  const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    period: TOKEN_PERIODS.find((p) => p === f.period) ?? NO_FILTERS.period,
    provider: text(f.provider),
    conversation: text(f.conversation),
    name: text(f.name),
    role: f.role === 'master' || f.role === 'worker' || f.role === 'outside' ? f.role : '',
    topic: text(f.topic),
    model: text(f.model),
    splitAgents: f.splitAgents === true,
  };
}

export function parseCategory(raw: unknown): Category | null {
  const value = text(raw);
  return (FIXED_CATEGORIES as readonly string[]).includes(value) || /^mcp:./.test(value) ? (value as Category) : null;
}

/**
 * Puts a question again, at most every `gap` ms, while told there is more to see, and never on top of one still out:
 * an answer slower than the pace would be dropped for the next one, and the screen would never change.
 */
export function pacer(run: () => Promise<void>, gap: number): { ask(): Promise<void>; more(): void; stop(): void } {
  let out = 0;
  let again = false;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async () => {
    last = Date.now();
    out++;
    try {
      await run();
    } finally {
      out--;
    }
    if (!out && again) {
      again = false;
      more();
    }
  };
  const more = () => {
    if (out) return void (again = true);
    timer ??= setTimeout(() => {
      timer = undefined;
      if (out) again = true;
      else void ask();
    }, Math.max(0, last + gap - Date.now()));
  };
  return {
    ask,
    more,
    stop() {
      clearTimeout(timer);
      timer = undefined;
      again = false;
    },
  };
}
