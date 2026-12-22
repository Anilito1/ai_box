import { nextQuotaReset, type AccountSpend } from './costs';
import { monthWindow, type TokenPlanReading, type TokenPlanView } from './tokenPlan';
import type { UsageRecord } from './usage';

// The plan quotas the hub writes for a desktop widget (quotas.json): a fixed contract, read by another program.
// No Node and no DOM.

/** A reading older than this is not a figure the widget may show: the plan may have moved a good deal since. */
export const QUOTA_STALE_MS = 30 * 60_000;

type Off = { ok: false; reason: string };
export type ClaudeQuota = { pct: number; window: '7d'; resets_at: string; ok: true } | Off;
export type DeepseekQuota = { pct: number; window: 'month'; resets_at: string; plan_ends_at?: string; estimated: boolean; ok: true } | Off;
export type OpenaiQuota = { pct_5h: number; resets_5h_at: string; pct_7d: number; resets_7d_at: string; ok: true } | Off;

/** The file's figures; `updated_at` is added when written, so that comparing two of these says whether a value changed. */
export interface QuotaFigures {
  claude: ClaudeQuota;
  deepseek: DeepseekQuota;
  openai: OpenaiQuota;
}

export interface QuotaInputs {
  /** The last reading of the Claude plan account, none when there is no such account or it was never read. */
  claude?: UsageRecord;
  openai?: UsageRecord;
  /** The Alibaba Token Plan account's spend with the console reading the user pasted; null without that account. */
  deepseek?: AccountSpend | null;
  /** That account's turns since its last reset, weighed as the plan bills them (quotaWeight); 0 when unknown. */
  deepseekSinceReset?: number;
  /** The plan's own figures, read by Model Studio's CLI: when fresh, they replace the estimate. */
  tokenPlan?: Pick<TokenPlanView, 'state' | 'reading'> | null;
}

const off = (reason: string): Off => ({ ok: false, reason });
const iso = (epochSec: number) => new Date(epochSec * 1000).toISOString();
const round = (pct: number) => Math.round(Math.min(100, Math.max(0, pct)));

/** Why a reading cannot be claimed now, or null when it can. */
function unusable(rec: UsageRecord | undefined, now: number): string | null {
  if (!rec) return 'not read yet';
  if (!rec.applicable) return 'no plan limits';
  if (!rec.limits || rec.measuredAt === null) return rec.failed ? 'read failed' : 'not read yet';
  if (now - rec.measuredAt > QUOTA_STALE_MS) return 'stale';
  return null;
}

/** A window's figure: null when missing or when the window it measured has ended since (the next one starts afresh). */
function windowOf(pct: number | null, resetsAt: number | null, now: number): { pct: number; resets: string } | null {
  if (pct === null || resetsAt === null || resetsAt * 1000 <= now) return null;
  return { pct: round(pct), resets: iso(resetsAt) };
}

function claudeQuota(rec: UsageRecord | undefined, now: number): ClaudeQuota {
  const why = unusable(rec, now);
  if (why) return off(why);
  const w = windowOf(rec!.limits!.sevenDayPct, rec!.limits!.sevenDayResetsAt, now);
  return w ? { pct: w.pct, window: '7d', resets_at: w.resets, ok: true } : off('no weekly figure');
}

function openaiQuota(rec: UsageRecord | undefined, now: number): OpenaiQuota {
  const why = unusable(rec, now);
  if (why) return off(why);
  const l = rec!.limits!;
  const h5 = windowOf(l.fiveHourPct, l.fiveHourResetsAt, now);
  const d7 = windowOf(l.sevenDayPct, l.sevenDayResetsAt, now);
  return h5 && d7 ? { pct_5h: h5.pct, resets_5h_at: h5.resets, pct_7d: d7.pct, resets_7d_at: d7.resets, ok: true } : off('no window figure');
}

/**
 * The Token Plan's month: the plan's own figure when Model Studio's CLI read it within the half hour. Else estimated: the percent the user pasted from the console, plus the turns spent since (weighed
 * as the plan bills them) times the rate calibrated from two readings (none yet: the pasted percent as is). Past the reading's reset, only a
 * calibrated rate can tell the new cycle (tokens since the reset); without one, nothing is claimed.
 */
function deepseekQuota(spend: AccountSpend | null | undefined, sinceReset: number, live: TokenPlanReading | null | undefined, now: number): DeepseekQuota {
  if (!spend) return off('no account');
  const month = live && now - live.at <= QUOTA_STALE_MS ? monthWindow(live.windows) : undefined;
  if (month && month.resetsAt !== null && month.resetsAt > now) {
    const end = spend.anchor?.planEnd ? { plan_ends_at: new Date(spend.anchor.planEnd).toISOString() } : {};
    return { pct: round(month.pct), window: 'month', resets_at: new Date(month.resetsAt).toISOString(), ...end, estimated: false, ok: true };
  }
  const anchor = spend.anchor;
  if (!anchor) return off('no console reading');
  if (anchor.resetDay <= 0) return off('no reset day');
  if (anchor.planEnd && now >= anchor.planEnd) return off('plan ended');
  const end = anchor.planEnd ? { plan_ends_at: new Date(anchor.planEnd).toISOString() } : {};
  const rate = anchor.weightedRate ?? 0;
  const resetAt = nextQuotaReset(anchor.resetDay, anchor.at);
  if (now < resetAt) {
    const since = spend.sinceWeight ?? 0;
    const pct = anchor.pct + (since * rate) / 1e6;
    return { pct: round(pct), window: 'month', resets_at: new Date(resetAt).toISOString(), ...end, estimated: since > 0, ok: true };
  }
  if (!rate) return off('new cycle, no reading');
  const resets = new Date(nextQuotaReset(anchor.resetDay, now)).toISOString();
  return { pct: round((sinceReset * rate) / 1e6), window: 'month', resets_at: resets, ...end, estimated: true, ok: true };
}

/** Internal timestamp, excluded from the widget payload. A cached figure after a failure
 * is still displayable but cannot extend the lifetime of the file. */
export interface QuotaSnapshot extends QuotaFigures {
  measuredAt: number | null;
}

export function quotaFigures(inputs: QuotaInputs, now: number): QuotaSnapshot {
  const { claude, openai, tokenPlan } = inputs;
  const live = tokenPlan?.reading;
  const figures = {
    claude: claudeQuota(claude, now),
    deepseek: deepseekQuota(inputs.deepseek, inputs.deepseekSinceReset ?? 0, live, now),
    openai: openaiQuota(openai, now),
  };
  if (inputs.deepseek && !figures.deepseek.ok && tokenPlan) {
    const reasons = {
      missing: 'bl command missing', signin: 'console sign-in required', failed: 'temporary read failure',
      unchecked: 'not read yet', nodata: 'no quota data', ok: live && now - live.at > QUOTA_STALE_MS ? 'stale' : 'no monthly figure',
    };
    figures.deepseek = off(reasons[tokenPlan.state]);
  }
  // Only live measurements count. An estimate can change when a turn is logged.
  const reset = live && monthWindow(live.windows)?.resetsAt;
  const times = [
    figures.claude.ok && !claude?.failed && claude?.measuredAt,
    figures.openai.ok && !openai?.failed && openai?.measuredAt,
    figures.deepseek.ok && tokenPlan?.state === 'ok' && reset && reset > now && live?.at,
  ].filter((at): at is number => typeof at === 'number' && now - at <= QUOTA_STALE_MS);
  return { ...figures, measuredAt: times.length ? Math.max(...times) : null };
}

/** The last reset of a plan at or before `now`, counted from its reading's own (which `now` has passed). */
export function lastQuotaReset(resetDay: number, readAt: number, now: number): number {
  let reset = nextQuotaReset(resetDay, readAt);
  for (let next = nextQuotaReset(resetDay, reset); next <= now; next = nextQuotaReset(resetDay, next)) reset = next;
  return reset;
}

/** The hub is closing: no figure of the file is followed any longer. */
export const closedFigures = (): QuotaFigures => ({ claude: off('ai box closed'), deepseek: off('ai box closed'), openai: off('ai box closed') });

/**
 * The calibrated rate (percent per million weighed tokens, quotaWeight) when the user pastes a new console reading:
 * from the previous one of the same cycle, the percent it rose over the turns spent between them; else the rate
 * already known (it holds from one cycle to the next). Undefined when nothing can tell it yet.
 */
export function calibratedRate(prev: { pct: number; at: number; resetDay: number; weightedRate?: number } | undefined, next: { pct: number; at: number }, weightBetween: number): number | undefined {
  if (!prev) return undefined;
  const sameCycle = prev.resetDay > 0 && next.at > prev.at && next.at < nextQuotaReset(prev.resetDay, prev.at);
  // The console gives two decimals: a rise of a quarter point is read within a few percent, a smaller one is noise.
  if (sameCycle && Math.round((next.pct - prev.pct) * 100) >= 25 && weightBetween >= 1e6) return ((next.pct - prev.pct) / weightBetween) * 1e6;
  return prev.weightedRate;
}
