import type { RemotePhone, RemoteRefusal } from '../../../shared/types';
import { RemoteRefused } from '../refused';
import type { AgentEvent, AgentPhones } from '../types';
import { RpcError } from './client';

// Codex's remote control: `codex app-server` itself holds one outgoing connection to ChatGPT, over which the phones
// paired with this computer reach it as one more client of the same process. No port is open here, and the hub never
// sees a token. These commands are experimental in Codex: whatever they answer, only Remote Control fails.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const textOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export type Ask = (method: string, params: Json, options?: { timeoutMs?: number }) => Promise<unknown>;

/** How long ChatGPT has to let this computer in. */
const CONNECT_MS = 30_000;
/** Between two questions about a connection that keeps failing. */
const WHY_MS = 60_000;
const PHONES_MAX = 100;

/** The first that matches says why, from Codex's own wording and ChatGPT's (the body of its refusal). */
const REASONS: [RegExp, RemoteRefusal][] = [
  [/experimentalapi|unknown variant|method not found|not supported by this version/i, 'version'],
  [/multi-?factor|two-?factor|\bmfa\b/i, 'mfa'],
  [/already online|\b409\b/i, 'elsewhere'],
  [/requires chatgpt auth|api key auth|not logged in|\b401\b|unauthorized|token (?:has )?(?:expired|been invalidated)|sign(?:ed)? ?in again/i, 'signIn'],
  [/allow_remote_control|managed (?:config|requirement)|security requirement|administrator|\badmin\b|workspace|organi[sz]ation/i, 'workspace'],
  [/\b402\b|subscription|not eligible|upgrade your|\bplan\b/i, 'plan'],
  [/timed out|timeout|error sending request|dns|connection (?:refused|reset|closed)|\b5\d\d\b/i, 'network'],
];
/** `text` without the addresses in it: a word or a number of a URL is no reason. */
export function refusalOf(text: string): RemoteRefusal {
  const said = text.replace(/https?:\/\/[^\s`)]+/g, '');
  return REASONS.find(([re]) => re.test(said))?.[1] ?? 'other';
}
/** The refusals that nothing but the user (or their admin) lifts: asking again on its own is no use. */
const LASTING = new Set<RemoteRefusal>(['mfa', 'signIn', 'workspace', 'plan']);

export class CodexRemote implements AgentPhones {
  /** Asked of Codex and not ended: the phones may start a turn of their own. */
  on = false;
  private state = '';
  private name = '';
  private environment = '';
  private waiter: (() => void) | null = null;
  private abandon: (() => void) | null = null;
  private refused = false;
  private asking = false;
  private leaving = false;
  private askedWhy = 0;

  constructor(
    private readonly ask: Ask,
    private readonly emit: (event: AgentEvent) => void,
    private readonly timing: { connectMs?: number; whyMs?: number } = {},
  ) {}

  computer = (): string => this.name;

  /** `remoteControl/status/changed`, or the same fields in an answer. */
  status(p: Json): void {
    const state = str(p.status);
    this.name = str(p.serverName) || this.name;
    this.environment = str(p.environmentId) || this.environment;
    if (!state || state === this.state) return;
    this.state = state;
    if (this.waiter) return this.waiter();
    if (!this.on || this.leaving) return;
    if (state === 'connected') this.emit({ type: 'remote', state: 'ready', detail: '' });
    else if (state === 'disabled') this.ended('', undefined);
    else {
      // Codex tries again on its own, for as long as it takes.
      this.emit({ type: 'remote', state: 'reconnecting', detail: '' });
      if (state === 'errored') void this.lookWhy();
    }
  }

  /** Lost while it was on: a refusal that lasts ends it, a network that comes and goes does not. */
  private async lookWhy(): Promise<void> {
    if (this.asking || Date.now() - this.askedWhy < (this.timing.whyMs ?? WHY_MS)) return;
    this.asking = true;
    this.askedWhy = Date.now();
    const err = await this.why();
    this.asking = false;
    if (!err || !this.on || this.state === 'connected' || !LASTING.has(err.why)) return;
    this.ended(err.message, err.why);
    await this.off();
  }

  private ended(detail: string, why: RemoteRefusal | undefined): void {
    this.on = false;
    this.refused = why !== undefined;
    this.emit({ type: 'remote', state: 'failed', detail, ...(why ? { why } : {}) });
  }

  /** Codex's status only says "errored": the reason comes with the refusal of a code. Null when it gets one. */
  private async why(): Promise<RemoteRefused | null> {
    try {
      await this.ask('remoteControl/pairing/start', { manualCode: true });
      return null;
    } catch (err) {
      return refusedBy(err);
    }
  }

  /**
   * Turned on for this process only (`ephemeral`): kept by Codex, it would come on in every other program the hub
   * starts on the same account. The pairing of the phones is kept by ChatGPT, and holds from one start to the next.
   */
  async turnOn(): Promise<void> {
    if (this.on) return;
    // Refused before: the user may have signed in again since. Codex then reads its sign-in anew.
    if (this.refused && !this.leaving) await this.ask('account/read', { refreshToken: true }, { timeoutMs: 15_000 }).catch(() => undefined);
    if (this.leaving) throw new RemoteRefused('other', 'turned off');
    this.on = true;
    try {
      await this.connect();
      this.refused = false;
    } catch (err) {
      this.on = false;
      this.refused = true;
      await this.off();
      throw err;
    }
  }

  private async connect(): Promise<void> {
    let over = false;
    let wake: () => void = () => undefined;
    this.state = '';
    this.waiter = () => wake();
    const givenUp = new Promise<never>((_, reject) => {
      this.abandon = () => reject(new RemoteRefused('other', 'turned off'));
    });
    const nextState = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    try {
      await Promise.race([this.letIn(() => over, nextState), givenUp]);
    } finally {
      over = true;
      wake();
      this.waiter = null;
      this.abandon = null;
    }
  }

  /** Asks to be let in, then follows Codex's status until ChatGPT has answered. */
  private async letIn(over: () => boolean, nextState: (ms: number) => Promise<void>): Promise<void> {
    const until = Date.now() + (this.timing.connectMs ?? CONNECT_MS);
    const answer = obj(await this.ask('remoteControl/enable', { ephemeral: true }).catch((err: unknown) => Promise.reject(refusedBy(err))));
    // What Codex says next may be read before its answer, and is the newer of the two; it is not said again. A
    // "disabled" is the end of the time before.
    if (!this.state || this.state === 'disabled') this.status(answer);
    while (!over() && this.state !== 'connected') {
      if (this.state === 'errored') {
        const err = await this.why();
        if (err) throw err;
        // Let in after all: Codex connects at its next try.
        if (this.state === 'errored') this.state = 'connecting';
        continue;
      }
      if (this.state === 'disabled') throw new RemoteRefused('other', 'remote control is disabled');
      const left = until - Date.now();
      if (left <= 0) throw new RemoteRefused('network', 'ChatGPT did not answer in time');
      await nextState(left);
    }
  }

  private async off(): Promise<void> {
    await this.ask('remoteControl/disable', { ephemeral: true }).catch(() => undefined);
  }

  /** About to be turned off (turnOff): a connection still being made is given up now, whatever ChatGPT is taking. */
  giveUp(): void {
    this.leaving = true;
    this.abandon?.();
  }

  /** Ends the connection at once, with every phone on it. */
  async turnOff(): Promise<void> {
    this.leaving = true;
    try {
      await this.ask('remoteControl/disable', { ephemeral: true });
      this.on = false;
    } finally {
      this.leaving = false;
    }
  }

  async list(): Promise<RemotePhone[]> {
    const res = obj(await this.ask('remoteControl/client/list', { environmentId: this.environment, limit: PHONES_MAX }));
    return (Array.isArray(res.data) ? res.data.map(obj) : [])
      .filter((c) => str(c.clientId))
      .map((c) => ({ id: str(c.clientId), name: str(c.displayName) || str(c.deviceModel) || str(c.platform), seen: num(c.lastSeenAt) * 1000 }));
  }

  async pair(): Promise<{ code: string; until: number }> {
    const res = obj(await this.ask('remoteControl/pairing/start', { manualCode: true }).catch((err: unknown) => Promise.reject(refusedBy(err))));
    this.environment = str(res.environmentId) || this.environment;
    const code = str(res.manualPairingCode);
    if (!code) throw new RemoteRefused('version', 'no pairing code to type was returned');
    return { code, until: num(res.expiresAt) * 1000 };
  }

  async paired(code: string): Promise<boolean> {
    return obj(await this.ask('remoteControl/pairing/status', { manualPairingCode: code })).claimed === true;
  }

  /** ChatGPT forgets the phone, and it alone keeps it out from then on. */
  async remove(id: string): Promise<void> {
    await this.ask('remoteControl/client/revoke', { environmentId: this.environment, clientId: id });
  }
}

function refusedBy(err: unknown): RemoteRefused {
  if (err instanceof RemoteRefused) return err;
  const text = textOf(err);
  // An answer that says a method is unknown, whatever its words.
  return new RemoteRefused(err instanceof RpcError && err.code === -32601 ? 'version' : refusalOf(text), text);
}
