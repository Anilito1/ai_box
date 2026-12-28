import type { ChatItem, HubApi, OlderFrom } from '../shared/types';
import { h, setHidden } from './dom';
import { t } from './i18n';

/** What was read above one conversation, or one of its topics. */
interface Part {
  /** The oldest first. */
  items: ChatItem[];
  /** Where to go on, null for the start: what comes before the items the conversation holds. */
  next: OlderFrom | null;
  state: 'more' | 'reading' | 'failed' | 'all';
  /** The page being read. */
  reading: Promise<void> | null;
}

/** Items kept above a conversation one is no longer reading there. */
const KEPT = 600;
/** Below this, reading is not worth a word. */
const SAID_AFTER_MS = 300;

/**
 * The messages older than those a conversation holds (a restart keeps the last ones, a long day drops the first): read
 * from the disk as one comes near them, and kept by the window alone.
 */
export class Older {
  /** At the top of the stream: its coming near asks for more; it says when that takes time or fails. */
  readonly root = h('div', 'chat-more');
  private readonly parts = new Map<string, Part>();
  private near: IntersectionObserver | null = null;
  private said = 0;

  constructor(
    private readonly hub: HubApi,
    /** The conversation and the topic in view. */
    private readonly shown: () => { id: string; topic: string | null } | null,
    /** Items came before those in view, or there are none left. */
    private readonly changed: () => void,
  ) {}

  /** The column it is at the top of. */
  within(scroller: HTMLElement): void {
    this.near = new IntersectionObserver((entries) => entries.at(-1)?.isIntersecting && void this.read(), { root: scroller, rootMargin: '150% 0px 0px' });
  }

  private key(): string | null {
    const at = this.shown();
    return at && `${at.id}\n${at.topic ?? ''}`;
  }

  private part(): Part | undefined {
    return this.parts.get(this.key() ?? '');
  }

  /** Those of the conversation in view, before the ones it holds. */
  get items(): ChatItem[] {
    return this.part()?.items ?? [];
  }

  /** Nothing more to read above. */
  get over(): boolean {
    return this.part()?.state === 'all';
  }

  /** Reads one more page of the conversation in view; `all`: there is none left. */
  async more(): Promise<'more' | 'all' | 'failed'> {
    const part = this.part();
    if (part?.state === 'all') return 'all';
    await (part?.reading ?? this.read(true));
    const state = this.part()?.state;
    return state === 'all' || state === 'failed' ? state : 'more';
  }

  /** Another conversation in view, or its stream changed: looks again whether more is needed. */
  watch(): void {
    window.clearTimeout(this.said);
    const state = this.part()?.state;
    this.root.replaceChildren();
    if (state === 'reading') this.said = window.setTimeout(() => this.root.replaceChildren(t('chat.olderReading')), SAID_AFTER_MS);
    if (state === 'failed') {
      const again = h('button', 'btn small', t('chat.olderAgain'));
      again.type = 'button';
      again.addEventListener('click', () => void this.read(true));
      this.root.append(h('span', '', t('chat.olderFailed')), again);
    }
    setHidden(this.root, state === 'all' || !this.shown());
    this.near?.disconnect();
    if (state !== 'reading' && state !== 'failed' && !this.root.hidden) this.near?.observe(this.root);
  }

  private read(again = false): Promise<void> {
    const at = this.shown();
    const key = this.key();
    if (!at || key === null) return Promise.resolve();
    const part: Part = this.parts.get(key) ?? { items: [], next: null, state: 'more', reading: null };
    if (part.state !== 'more' && !(again && part.state === 'failed')) return Promise.resolve();
    part.state = 'reading';
    this.parts.set(key, part);
    this.watch();
    return (part.reading = this.page(part, key, at));
  }

  private async page(part: Part, key: string, at: { id: string; topic: string | null }): Promise<void> {
    const page = await this.hub.older(at.id, at.topic, part.next).catch(() => null);
    part.reading = null;
    if (this.parts.get(key) !== part) return; // Let go meanwhile.
    if (page) {
      const known = new Set(part.items.map((item) => item.id));
      part.items = [...page.items.filter((item) => !known.has(item.id)), ...part.items];
      part.next = page.next;
    }
    part.state = !page ? 'failed' : page.next === null ? 'all' : 'more';
    if (this.key() !== key) return;
    if (page) this.changed();
    this.watch();
  }

  /**
   * The oldest items a conversation held left it. Read above them, they go on being shown there; else what was read is
   * let go, to be read again up to where the conversation starts now.
   */
  left(id: string, items: ChatItem[], reading: boolean): void {
    const part = this.part();
    const key = this.key();
    this.forget(id, reading && part && part.items.length > 0 ? key : null);
    if (part && key !== null && this.parts.get(key) === part) part.items = [...part.items, ...items];
  }

  /** The conversation in view is left at its end: many items read above it are let go. */
  letGo(): void {
    if (this.items.length > KEPT) this.parts.delete(this.key() ?? '');
  }

  /** The conversation starts over, or is gone. */
  forget(id: string, but: string | null = null): void {
    for (const key of this.parts.keys()) if (key !== but && key.startsWith(`${id}\n`)) this.parts.delete(key);
  }
}
