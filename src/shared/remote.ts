import type { AccountKind, Provider, RemoteApp, RemoteView } from './types';

// Remote Control: a Claude Code session driven from claude.ai/code or the Claude app as well, or the master on Codex
// from the ChatGPT app. The program keeps the connection; the hub only turns it on or off when the user asks, and shows
// what the program says of it.

/**
 * Remote Control needs Claude Code signed in to claude.ai: a Claude account, or the user's own sign-in unless the
 * settings give the sessions an API key. A key, a compatible server or another provider cannot have it.
 */
export const remoteCapable = (kind: AccountKind | 'default', provider: Provider) => kind === 'claude' || (kind === 'default' && provider !== 'api-key');

/**
 * The app a session can be driven from, null when none can. ChatGPT's reaches the whole folder of its account, so it is
 * offered for the master alone, and only on a ChatGPT sign-in (an OpenAI key has no phone app).
 */
export const remoteAppOf = (kind: AccountKind | 'default', provider: Provider, master: boolean): RemoteApp | null =>
  remoteCapable(kind, provider) ? 'claude' : kind === 'codex' && master ? 'chatgpt' : null;

/** The master is to be kept reachable, by the app it can be driven from. */
export const remoteKept = (cfg: { masterRemote: boolean; masterRemoteChatgpt: boolean }, app: RemoteApp | null) =>
  app !== null && cfg.masterRemote && (app === 'claude' || cfg.masterRemoteChatgpt);

/** The session's page as Claude Code gives it, kept only when it is claude.ai's: anything else is neither shown nor opened. */
export function remoteLink(url: unknown): string {
  if (typeof url !== 'string' || url.length > 500) return '';
  try {
    const u = new URL(url);
    const host = u.hostname === 'claude.ai' || u.hostname.endsWith('.claude.ai');
    return u.protocol === 'https:' && host && !u.username && !u.password && !u.port ? u.href : '';
  } catch {
    return '';
  }
}

/** A state after which Claude Code's connection to claude.ai is gone for good: it is never retried on its own. */
export const remoteEnds = (state: string) => state === 'failed' || state === 'policy_disabled';

/**
 * Remote Control after a state Claude Code reports (`bridge_state`: ready, connected, reconnecting, failed,
 * policy_disabled): null once it has ended. While it is being turned on or off, the answer to that request says how it
 * ended: a state only moves the connection.
 */
export function remoteAfter(view: RemoteView, state: string): RemoteView | null {
  const connected = state === 'connected' ? true : state === 'ready' || state === 'reconnecting' || remoteEnds(state) ? false : view.connected;
  if (view.state === 'starting' || view.state === 'stopping') return { ...view, connected };
  if (remoteEnds(state)) return null;
  const next = state === 'reconnecting' ? 'reconnecting' : state === 'connected' || state === 'ready' ? 'on' : view.state;
  return { ...view, connected, state: next };
}

/**
 * The composer's Remote Control button: hidden where the session cannot have it, else what Claude Code last said of it
 * (off while nothing was asked). Blue only once it is on, never while it is asked.
 */
export type RemoteChip = 'hidden' | 'off' | RemoteView['state'];
export const remoteChip = (capable: boolean, r: RemoteView | null): RemoteChip => (r ? r.state : capable ? 'off' : 'hidden');

// The master kept reachable from the phone (Settings › Sessions, off by default): its Remote Control is asked for again
// each time its process can take it, and a master process that ends on its own is started again, within a budget.

/** What the hub knows of the master when it decides to ask for its Remote Control. */
export interface KeepRemote {
  /** The setting is on. */
  wanted: boolean;
  /** Its account can have Remote Control (remoteCapable). */
  capable: boolean;
  /** Its process is up and takes requests. */
  ready: boolean;
  /** On, being turned on or off: nothing to ask. */
  active: boolean;
  /** The user turned it off by hand, or the organisation's policy forbids it: left off until the app starts again. */
  declined: boolean;
  /** Requests refused (or connections lost) in a row, and when the last was asked. */
  failures: number;
  lastTry: number;
}

/** After 1, 2, 3, 4+ failures in a row: the next request waits this long. */
export const KEEP_RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];

export function keepRemoteDue(k: KeepRemote, now: number): boolean {
  if (!k.wanted || !k.capable || !k.ready || k.active || k.declined) return false;
  if (k.failures === 0) return true;
  return now - k.lastTry >= KEEP_RETRY_MS[Math.min(k.failures, KEEP_RETRY_MS.length) - 1];
}

/** At most this many restarts of a master process that ended on its own, within this window. */
export const MASTER_RESTARTS = { max: 3, windowMs: 10 * 60_000 };
/** Wait before the 1st, 2nd, 3rd restart of the window: a cause that lasts a little (network, sign-in) may pass. */
export const MASTER_RESTART_DELAY_MS = [5_000, 30_000, 120_000];

/** The restarts still in the window, the new one added; null when the budget is spent (no restart). */
export function masterRestart(history: readonly number[], now: number): number[] | null {
  const recent = history.filter((at) => now - at < MASTER_RESTARTS.windowMs);
  return recent.length >= MASTER_RESTARTS.max ? null : [...recent, now];
}
