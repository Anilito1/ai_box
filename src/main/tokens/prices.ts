// What a token weighs: its official API list price, in USD. A subscription's limits follow no published formula; the
// price is the provider's own statement of what each model and each kind of token is worth, and it is what the hub's
// cost panel already shows.

import { builtinRate, type Rate } from '../providers/pricing';

export interface Price {
  input: number;
  output: number;
  read: number;
  write5m: number;
  write1h: number;
}

// USD per million tokens, https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-31.
// Cache writes are 1.25x (5 minutes) and 2x (1 hour) the input's; cache reads are 0.025x to 0.1x, by model.
const CLAUDE: Record<string, [input: number, output: number, read: number]> = {
  'claude-fable-5-2': [8, 40, 0.2],
  'claude-mythos-5-2': [8, 40, 0.2],
  'claude-fable-5-1': [10, 50, 0.25],
  'claude-mythos-5-1': [10, 50, 0.25],
  'claude-fable-5': [10, 50, 1],
  'claude-mythos-5': [10, 50, 1],
  'claude-opus-5-6': [4, 20, 0.2],
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-opus-5': [5, 25, 0.5],
  'claude-opus-4-8': [5, 25, 0.5],
  'claude-opus-4-7': [5, 25, 0.5],
  'claude-opus-4-6': [5, 25, 0.5],
  'claude-opus-4-5': [5, 25, 0.5],
  'claude-sonnet-5-6': [2, 10, 0.1],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-sonnet-5': [2, 10, 0.2],
  'claude-sonnet-4-6': [3, 15, 0.3],
  'claude-sonnet-4-5': [3, 15, 0.3],
  'claude-haiku-4-5': [1, 5, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
};
/** Claude Haiku 5.5 pays more for a request over this many prompt tokens. */
const HAIKU_LONG = 100_000;

/** USD per web search on top of its tokens. */
export const SEARCH_FEE = 10 / 1000;

/** "claude-opus-5-6[1m]", "claude-haiku-4-5-20251001" → the name the price list knows. */
export const priceName = (model: string): string => model.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');

export type Listed = Record<string, Rate>;

const fromRate = ([input, output, read = input, write = input]: Rate): Price => ({ input: input / 1e6, output: output / 1e6, read: read / 1e6, write5m: write / 1e6, write1h: write / 1e6 });

/** Per token. Null for a model whose price nobody gives: its tokens count, their weight does not. */
export function priceOf(model: string, promptTokens: number, at: number, listed: Listed = {}): Price | null {
  const name = priceName(model);
  let claude = Object.hasOwn(CLAUDE, name) ? CLAUDE[name] : undefined;
  if (claude) {
    if (name === 'claude-haiku-5-5' && promptTokens > HAIKU_LONG) claude = [0.5, 2.5, 0.05];
    const [input, output, read] = claude;
    return { input: input / 1e6, output: output / 1e6, read: read / 1e6, write5m: (input * 1.25) / 1e6, write1h: (input * 2) / 1e6 };
  }
  const rate = (Object.hasOwn(listed, model) ? listed[model] : undefined) ?? builtinRate('deepseek', model, at) ?? builtinRate('openai', model, at);
  return rate ? fromRate(rate) : null;
}
