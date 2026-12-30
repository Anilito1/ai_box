import type { RemotePhones } from '../shared/types';
import type { AgentPhones } from './providers/types';

/** A code is on screen: has a phone used it? Asked of the program, only as long as the code is good. */
const ASK_MS = 3_000;

/**
 * The phones of a session driven from the ChatGPT app, as the interface shows them: who is paired, and the code that
 * pairs one more. Lives with the session's Remote Control; the code is held here only, never written anywhere.
 */
export class PhonePairing {
  view: RemotePhones;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private over = false;
  /** One request of a code at a time counts: the last. */
  private round = 0;

  constructor(
    private readonly phones: AgentPhones,
    private readonly host: { changed(): void; paired(): void; failed(err: unknown): void },
    private readonly askMs = ASK_MS,
  ) {
    this.view = { list: null, unread: false, computer: phones.computer(), code: '', until: 0, pairing: '' };
  }

  private set(change: Partial<RemotePhones>): void {
    if (this.over) return;
    this.view = { ...this.view, ...change };
    this.host.changed();
  }

  /** `first`: with no phone paired yet, the user who turned it on is given a code at once. */
  async read(first = false): Promise<void> {
    try {
      const list = await this.phones.list();
      this.set({ list, unread: false, computer: this.phones.computer() });
      if (first && list.length === 0) await this.code();
    } catch (err) {
      if (this.over) return;
      this.set({ unread: true });
      this.host.failed(err);
    }
  }

  async code(): Promise<void> {
    const round = ++this.round;
    this.stopAsking();
    this.set({ pairing: 'asking', code: '', until: 0 });
    try {
      const { code, until } = await this.phones.pair();
      if (this.over || round !== this.round) return;
      this.set({ pairing: '', code, until });
      this.askLater(round);
    } catch (err) {
      if (this.over || round !== this.round) return;
      this.set({ pairing: 'failed' });
      this.host.failed(err);
    }
  }

  private askLater(round: number): void {
    this.timer = setTimeout(() => void this.look(round), this.askMs);
  }

  private async look(round: number): Promise<void> {
    const { code, until } = this.view;
    const used = await this.phones.paired(code).catch(() => false);
    if (this.over || round !== this.round) return;
    if (used) {
      this.set({ pairing: 'paired', code: '', until: 0 });
      this.host.paired();
      return this.read();
    }
    if (Date.now() >= until) return this.set({ pairing: 'expired', code: '', until: 0 });
    this.askLater(round);
  }

  async remove(id: string): Promise<void> {
    try {
      await this.phones.remove(id);
      this.set({ list: this.view.list?.filter((p) => p.id !== id) ?? null, pairing: this.view.pairing === 'paired' ? '' : this.view.pairing });
      await this.read();
    } catch (err) {
      if (!this.over) this.host.failed(err);
    }
  }

  private stopAsking(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  end(): void {
    this.over = true;
    this.stopAsking();
  }
}
