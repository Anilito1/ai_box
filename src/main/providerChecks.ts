import type { AccountStatus } from '../shared/types';

/** How long the last proof of a connection holds while the checks learn nothing: past the quick checks that follow. */
export const PROOF_MS = 20 * 60_000;

/** The server was out of reach, throttled or failing: such a check says nothing about the account. */
export const inconclusive = (error: string): boolean => error === 'network' || error === 'rate-limited' || /^http-5\d\d$/.test(error);

export interface Settled {
  status: AccountStatus;
  /** The check learned nothing: to be made again soon. */
  unsure: boolean;
  /** Something was learned about this account since the app started. */
  known: boolean;
}

/**
 * What a check says of an account, given what is already known of it. Only a refusal disconnects an account: a check
 * that learned nothing keeps it connected on its last proof, a check that went through or a reply a session got.
 */
export class ProviderChecks {
  private readonly proven = new Map<string, { at: number; status: AccountStatus }>();
  /** When a check was last refused, for the accounts whose last word is a refusal. */
  private readonly refused = new Map<string, number>();
  private readonly changed = new Map<string, number>();

  constructor(
    /** When a session last got a reply on an account; 0 for never. */
    private readonly answeredAt: (id: string) => number,
    private readonly now: () => number = Date.now,
  ) {}

  settle(id: string, status: AccountStatus): Settled {
    if (status.ready) {
      this.refused.delete(id);
      this.proven.set(id, { at: this.now(), status });
      return { status, unsure: false, known: true };
    }
    if (!inconclusive(status.error)) {
      this.refused.set(id, this.now());
      this.proven.delete(id);
      return { status, unsure: false, known: true };
    }
    const last = this.proven.get(id);
    if (this.answering(id) || (last && this.now() - last.at < PROOF_MS)) {
      return { status: { ...(last?.status ?? status), ready: true, error: '' }, unsure: true, known: true };
    }
    return { status, unsure: true, known: !!last || this.refused.has(id) };
  }

  /** Sessions get replies on this account, with the key it has now, and have since any refusal. */
  answering(id: string): boolean {
    const at = this.answeredAt(id);
    return at > Math.max(this.changed.get(id) ?? 0, this.refused.get(id) ?? 0) && this.now() - at < PROOF_MS;
  }

  /** The account's key or address changed: what was known of it no longer counts. */
  forget(id: string): void {
    this.proven.delete(id);
    this.refused.delete(id);
    this.changed.set(id, this.now());
  }
}
