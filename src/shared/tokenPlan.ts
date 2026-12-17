import type { Account } from './types';

// Alibaba's Token Plan quota, as Model Studio's own CLI (`bl usage token-plan --output json`) reads it from the
// console: the only way to see it, the plan's API key cannot. No Node and no DOM.

/** One quota window: `per1Month`, `per5Hour`… Percent 0–100 and reset time (epoch ms), null when the server left them out. */
export interface TokenPlanWindow {
  key: string;
  count: number;
  unit: 'Hour' | 'Day' | 'Week' | 'Month';
  pct: number | null;
  resetsAt: number | null;
}

export interface TokenPlanReading {
  windows: TokenPlanWindow[];
  /** Epoch ms of the read. */
  at: number;
}

/**
 * What the provider's card shows: `missing` (no `bl` on this computer), `signin` (no console session: the user signs
 * in once through the CLI), `nodata` (read, but the plan returned no figure), `failed` (offline, CLI error).
 */
export type TokenPlanState = 'unchecked' | 'missing' | 'signin' | 'ok' | 'nodata' | 'failed';

export interface TokenPlanView {
  state: TokenPlanState;
  reading: TokenPlanReading | null;
  /** A sign-in through the CLI is waiting for the browser. */
  signingIn: boolean;
}

const KEY = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/;
const HOURS = { Hour: 1, Day: 24, Week: 168, Month: 720 } as const;

/**
 * The windows of the CLI's JSON (`per1MonthPercentage: 0.3472`, `per1MonthResetTime: 1798819200000`), shortest first;
 * null when the text is not that object. The CLI gives a fraction of 1: the percent is that times 100.
 */
export function parseTokenPlanUsage(text: string): TokenPlanWindow[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const windows = new Map<string, TokenPlanWindow>();
  for (const [name, value] of Object.entries(raw)) {
    const m = KEY.exec(name);
    if (!m || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const key = `per${m[1]}${m[2]}`;
    const w = windows.get(key) ?? { key, count: Number(m[1]), unit: m[2] as TokenPlanWindow['unit'], pct: null, resetsAt: null };
    if (m[3] === 'Percentage') w.pct = Math.min(100, Math.max(0, value * 100));
    else w.resetsAt = value;
    windows.set(key, w);
  }
  return [...windows.values()].sort((a, b) => a.count * HOURS[a.unit] - b.count * HOURS[b.unit]);
}

/** The month window: the one the console shows and the widget's file carries; undefined when the plan has none. */
export const monthWindow = (windows: TokenPlanWindow[]) => windows.find((w): w is TokenPlanWindow & { pct: number } => w.unit === 'Month' && w.count === 1 && w.pct !== null);

/** The account of the Token Plan, when the user added one: Alibaba's provider, or a server of Model Studio. */
export const tokenPlanAccount = (accounts: Account[]) => accounts.find((a) => a.kind === 'openai' && a.slug !== '' && (a.slug === 'qwen' || /\.aliyuncs\.com/i.test(a.baseUrl)));

/**
 * The console the CLI must ask, from the plan's address (`token-plan.<region>.maas.aliyuncs.com`): Singapore's on the
 * international site, Beijing's on the Chinese one. Undefined for any other address: no Token Plan there to read.
 */
export function tokenPlanConsole(baseUrl: string): { site: 'international' | 'domestic'; region: string } | undefined {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const region = /^token-plan\.([a-z0-9-]+)\.maas\.aliyuncs\.com$/.exec(host)?.[1];
  if (!region) return undefined;
  return { site: region.startsWith('cn-') ? 'domestic' : 'international', region };
}

/** The plan's account when its address is a Token Plan's: the only one whose quota the CLI can read. */
export function tokenPlanCliAccount(accounts: Account[]): Account | undefined {
  const a = tokenPlanAccount(accounts);
  return a && tokenPlanConsole(a.baseUrl) ? a : undefined;
}

/** The CLI's exit codes the hub tells apart: 3 is "no console session" (its own table: 2 usage, 3 auth, 6 network). */
export const tokenPlanFailure = (exitCode: number | null): TokenPlanState => (exitCode === 3 ? 'signin' : 'failed');
