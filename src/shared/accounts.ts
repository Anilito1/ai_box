import { ACCOUNT_KINDS, type Account, type AccountKind, type HarnessId, type QuotaAnchor } from './types';
import { VIDEO_MODELS_MAX, videoAmong } from './video';

// Accounts sessions can run on: checks shared by the settings screen and the main process. No Node and no DOM.

/** The Claude access of Settings › Claude: always there, never stored in the account list. */
export const DEFAULT_ACCOUNT = 'default';
/**
 * "default" stands for the Anthropic account that is active (the user's own Claude Code sign-in, or one of the accounts
 * added beside it): the master and the new workers run on it. "own" is the user's own sign-in, whichever is active.
 */
export const OWN_ACCOUNT = 'own';
/** The two accounts that are always there, and that no account list holds. */
export const isBuiltinAccount = (id: string) => id === DEFAULT_ACCOUNT || id === OWN_ACCOUNT;
/** The account "default" stands for right now (the active Anthropic account, "own" when none is added and picked); any other id as it is. */
export const canonAccount = (account: string, active: string) => (account === DEFAULT_ACCOUNT ? active || OWN_ACCOUNT : account);
export const ACCOUNTS_MAX = 20;
export const ACCOUNT_ID = /^a-[a-z0-9]{8}$/;
export const ACCOUNT_LIMITS = { name: 40, baseUrl: 300, model: 120 } as const;
/** OpenAI's own API: the server of an OpenAI account unless the user names another. */
export const OPENAI_URL = 'https://api.openai.com/v1';
/** A model as OpenAI and compatible servers write it ("gpt-5", "openai/gpt-5", "qwen2.5-coder:14b"); never a leading dash. */
const MODEL = /^\w[\w.:/@+-]{0,119}$/;
const URL_RE = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/i;
/** This computer, the one place a server may be reached without TLS. */
const LOOPBACK = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/i;
/** The id of a provider the user adds ("venice", "my-llm"): what the master and the menus know it by. */
export const CUSTOM_SLUG = /^[a-z][a-z0-9-]{0,22}[a-z0-9]$/;
/** Ids a provider the user adds cannot take: the built-in providers', their aliases, the accounts that are always there. */
const RESERVED_SLUGS = ['anthropic', 'openai', 'deepseek', 'gemini', 'claude', 'codex', 'chatgpt', 'google', 'default', 'own', 'main', 'principal'];
export const CUSTOM_MODELS_MAX = 100;

/** A server's address: https, or plain http to this computer only (a local model). No user, query or fragment. */
export function isServerUrl(url: string): boolean {
  if (url.length > ACCOUNT_LIMITS.baseUrl || !URL_RE.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.test(u.hostname));
  } catch {
    return false;
  }
}

/** A page to open in the user's browser: https with a real host, never a local address. */
export function isHttpsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname.includes('.');
  } catch {
    return false;
  }
}

/** A readable id for a provider the user adds, made from its name once and kept: "Venice.ai" → "venice-ai". */
export function customSlug(name: string, taken: string[]): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .slice(0, 20)
      .replace(/-+$/, '') || 'custom';
  const used = new Set([...RESERVED_SLUGS, ...taken]);
  let slug = base.length < 2 ? `${base}-ai` : base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export const isAccountRef = (v: unknown): v is string => typeof v === 'string' && (isBuiltinAccount(v) || ACCOUNT_ID.test(v));
/** The account runs Claude models: Claude Code talks to Anthropic itself, no bridge in between. */
export const runsClaude = (kind: AccountKind | 'default') => kind !== 'openai' && kind !== 'codex' && kind !== 'gemini' && kind !== 'gemini-key';
/** A name Claude Code takes for one of Claude's models (an alias, a full id, Bedrock's or Vertex's); any other is another provider's. */
export const isClaudeModel = (model: string) => /^(default|best|opusplan|opus|sonnet|haiku|fable|arn:)|claude/i.test(model);
/** The account has a server address of its own, and models to name. */
export const hasServer = (kind: AccountKind | 'default') => kind === 'openai' || kind === 'anthropic-compatible';
/** Its sessions run one model of the account's, whatever model is asked for. An Anthropic-compatible account without one leaves Claude's names to its server. */
export const pinsModel = (a: Pick<Account, 'kind' | 'model'>) => a.kind === 'openai' || (a.kind === 'anthropic-compatible' && a.model !== '');
/** Claude Code on Anthropic's own API reports all along a reply. Elsewhere a model may think in silence: only Codex or Gemini's summaries, if any, or a server's stream would show it. */
export const modelStreams = (kind: AccountKind | 'default'): boolean => kind === 'default' || kind === 'claude' || kind === 'anthropic-key';

/** The program that runs the sessions of an account. */
export const harnessOf = (kind: AccountKind | 'default'): HarnessId => (kind === 'codex' ? 'codex' : kind === 'gemini' || kind === 'gemini-key' ? 'gemini' : 'claude');
/** A server on this computer (LM Studio, llama.cpp, Ollama…): it usually needs no key. */
export const isLocalUrl = (url: string) => /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(url);
/** OpenAI's own API names the output limit max_completion_tokens; most compatible servers, max_tokens. */
export const isOpenAIHost = (url: string) => /^https:\/\/api\.openai\.com(\/|$)/i.test(url);

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** A percent as typed: "11,17" or "11.17%" → 11.17; anything else NaN. */
export function parsePercent(text: string): number {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(text);
  return m ? Number(`${m[1]}.${m[2] ?? '0'}`) : NaN;
}

/** A pasted plan reading kept only when it can be shown honestly: a percent 0–100, read at a moment that has passed. */
export function normalizeQuota(raw: unknown, now = Date.now()): QuotaAnchor | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const pct = Math.round(num(o.pct) * 100) / 100;
  const at = num(o.at);
  // A future moment (a mistyped year) would show the percent as current while nothing counts since it.
  if (!(pct >= 0 && pct <= 100) || !(at > 0) || at > now + 60_000) return null;
  const day = Math.round(num(o.resetDay));
  // `rate` (per raw token, before the plan's weighing) is no longer read: the next two readings calibrate afresh.
  const weightedRate = num(o.weightedRate);
  const planEnd = num(o.planEnd);
  return { pct, at, resetDay: day >= 1 && day <= 28 ? day : 0, ...(weightedRate > 0 ? { weightedRate } : {}), ...(planEnd > 0 ? { planEnd } : {}) };
}

/** An account as the user typed it, trimmed; wrong types become empty values, an unknown kind a Claude account. */
export function normalizeAccount(raw: unknown): Account {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const kind = ACCOUNT_KINDS.includes(o.kind as AccountKind) ? (o.kind as AccountKind) : 'claude';
  const server = hasServer(kind);
  const slug = kind === 'openai' ? str(o.slug).trim().toLowerCase() : '';
  const models = slug && Array.isArray(o.models) ? [...new Set(o.models.map((m) => str(m).trim()).filter(Boolean))] : [];
  const videoModels = slug && Array.isArray(o.videoModels) ? [...new Set(o.videoModels.map((m) => str(m).trim()).filter(Boolean))] : [];
  const consoleUrl = slug ? str(o.consoleUrl).trim() : '';
  const quota = slug ? normalizeQuota(o.quota) : null;
  return {
    id: str(o.id),
    kind,
    name: str(o.name).trim().replace(/\s+/g, ' '),
    baseUrl: server ? str(o.baseUrl).trim().replace(/\/+$/, '') || (kind === 'openai' ? OPENAI_URL : '') : '',
    // A provider the user added runs its first model unless a session picks another.
    model: slug ? (models[0] ?? '') : server ? str(o.model).trim() : '',
    // Any server account may name a light model: the bridge maps the harness's small calls (haiku) onto it.
    smallModel: server ? str(o.smallModel).trim() : '',
    slug,
    models,
    ...(videoModels.length > 0 ? { videoModels } : {}),
    ...(consoleUrl ? { consoleUrl } : {}),
    ...(quota ? { quota } : {}),
    // A Gemini account always has a folder of its own: its sign-in and its conversations live there.
    isolated: kind === 'gemini' || kind === 'gemini-key' || (kind === 'codex' && o.isolated === true),
  };
}

export type AccountField = 'name' | 'baseUrl' | 'model' | 'smallModel' | 'models' | 'videoModels' | 'key' | 'accounts' | 'consoleUrl' | 'quotaPct' | 'quotaAt' | 'quotaReset';
export type AccountProblem = 'required' | 'tooLong' | 'format' | 'taken' | 'tooMany' | 'reserved' | 'video';
export interface AccountError {
  field: AccountField;
  problem: AccountProblem;
}

/** First problem of a normalized account among the others, or null. Its key is checked apart (main process). */
export function checkAccount(a: Account, others: Account[]): AccountError | null {
  const fail = (field: AccountField, problem: AccountProblem): AccountError => ({ field, problem });
  const rest = others.filter((o) => o.id !== a.id || !a.id);
  if (!a.id && rest.length >= ACCOUNTS_MAX) return fail('accounts', 'tooMany');
  if (!a.name) return fail('name', 'required');
  if (a.name.length > ACCOUNT_LIMITS.name) return fail('name', 'tooLong');
  // The master and the commands name accounts: "default" is the Claude access of Settings › Claude.
  if (a.name.toLowerCase() === DEFAULT_ACCOUNT || a.name.toLowerCase() === OWN_ACCOUNT) return fail('name', 'reserved');
  if (rest.some((o) => o.name.toLowerCase() === a.name.toLowerCase())) return fail('name', 'taken');
  if (!hasServer(a.kind)) return null;
  // A provider the user adds: https, or http to this computer only. An older account keeps the looser rule it was saved
  // under (a server on the local network): the config would otherwise drop it at start.
  if (a.slug ? !isServerUrl(a.baseUrl) : a.baseUrl.length > ACCOUNT_LIMITS.baseUrl || !URL_RE.test(a.baseUrl)) return fail('baseUrl', 'format');
  if (a.slug) {
    if (!CUSTOM_SLUG.test(a.slug) || RESERVED_SLUGS.includes(a.slug)) return fail('name', 'reserved');
    if (rest.some((o) => o.slug === a.slug)) return fail('name', 'taken');
    if (a.models.length === 0) return fail('models', 'required');
    if (a.models.length > CUSTOM_MODELS_MAX) return fail('models', 'tooMany');
    if (a.models.some((m) => !MODEL.test(m))) return fail('models', 'format');
    const video = a.videoModels ?? [];
    if (video.length > VIDEO_MODELS_MAX) return fail('videoModels', 'tooMany');
    if (video.some((m) => !MODEL.test(m))) return fail('videoModels', 'format');
    // A video model makes videos: it never runs a session.
    if (videoAmong(a.models, video).length > 0) return fail('models', 'video');
    // The plan's console link opens in the user's browser: a real https address, bounded like every stored one.
    if (a.consoleUrl && (a.consoleUrl.length > ACCOUNT_LIMITS.baseUrl || !isHttpsUrl(a.consoleUrl))) return fail('consoleUrl', 'format');
    if (a.quota) {
      if (!(a.quota.pct >= 0 && a.quota.pct <= 100)) return fail('quotaPct', 'format');
      if (!(a.quota.at > 0)) return fail('quotaAt', 'required');
      if (a.quota.resetDay !== 0 && !(Number.isInteger(a.quota.resetDay) && a.quota.resetDay >= 1 && a.quota.resetDay <= 28)) return fail('quotaReset', 'format');
    }
  }
  // An Anthropic-compatible server maps Claude's names itself: a model is optional there.
  if (!a.model && a.kind === 'openai') return fail('model', 'required');
  if (a.model && !MODEL.test(a.model)) return fail('model', 'format');
  if (a.smallModel && !MODEL.test(a.smallModel)) return fail('smallModel', 'format');
  return null;
}

/** An account by id or by name (any case), as the master or a command writes it; "default" for the usual access. */
export function findAccount(accounts: Account[], ref: string): Account | typeof DEFAULT_ACCOUNT | typeof OWN_ACCOUNT | null {
  const r = ref.trim().toLowerCase();
  if (!r) return null;
  if (r === DEFAULT_ACCOUNT) return DEFAULT_ACCOUNT;
  if (r === OWN_ACCOUNT || r === 'principal' || r === 'main') return OWN_ACCOUNT;
  return accounts.find((a) => a.id === r || a.name.toLowerCase() === r) ?? null;
}

/** The first of these accounts that still exists, else "default". */
export function firstAccount(accounts: Account[], ...refs: (string | null | undefined)[]): string {
  for (const ref of refs) if (ref && (isBuiltinAccount(ref) || accounts.some((a) => a.id === ref))) return ref;
  return DEFAULT_ACCOUNT;
}
