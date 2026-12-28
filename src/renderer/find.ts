import { Finder, foldText } from '../shared/find';
import type { ChatItem } from '../shared/types';
import { h, icon, ICONS, setText } from './dom';
import { t } from './i18n';

/** The conversation the words are looked for in. */
export interface FindHost {
  /** What it shows, the oldest first. */
  items: () => ChatItem[];
  /** Reads what comes before them; `all`: there is nothing more. */
  older: () => Promise<'more' | 'all' | 'failed'>;
  /** An item, drawn and open. */
  reveal: (id: string) => HTMLElement | null;
  bring: (range: Range) => void;
  /** The keyboard goes back to where one writes. */
  leave: () => void;
}

/** Typing goes on: older messages are not read for half a word. */
const PAUSE_MS = 250;

/** Every place of an element that reads as the words, whatever the tags between them. */
function rangesIn(root: HTMLElement, query: string): Range[] {
  const wanted = foldText(query.trim());
  const nodes: { node: Text; at: number }[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('button')) continue;
    nodes.push({ node, at: text.length });
    text += foldText(node.data);
  }
  const ranges: Range[] = [];
  let n = 0;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const range = document.createRange();
    const point = (place: number) => {
      while (n + 1 < nodes.length && nodes[n + 1].at <= place) n++;
      return [nodes[n].node, place - nodes[n].at] as const;
    };
    range.setStart(...point(at));
    const [last, before] = point(at + wanted.length - 1);
    range.setEnd(last, before + 1);
    ranges.push(range);
  }
  return ranges;
}

/**
 * The search bar of a conversation. It starts from the newest message that holds the words and goes up from there, on
 * to the older ones on the disk once those at hand are done.
 */
export class FindBar {
  /** Takes no room: the bar floats over the top of the conversation. */
  readonly root = h('div', 'find');
  private readonly input = h('input', 'find-input');
  private readonly count = h('span', 'find-count');
  private readonly finder = new Finder();
  /** The items that hold the words, the oldest first. */
  private hits: string[] = [];
  private at: { id: string; ranges: Range[]; n: number } | null = null;
  /** All the older messages were read. */
  private over = false;
  /** One search at a time: a newer one ends it. */
  private run = 0;
  private timer = 0;

  constructor(private readonly host: FindHost) {
    this.root.hidden = true;
    const bar = h('div', 'find-bar');
    bar.setAttribute('role', 'search');
    this.input.type = 'text';
    this.input.placeholder = t('find.placeholder');
    this.input.setAttribute('aria-label', t('find.placeholder'));
    this.input.spellcheck = false;
    this.count.setAttribute('role', 'status');
    const button = (cls: string, key: 'find.up' | 'find.down' | 'find.close', path: string, run: () => void) => {
      const b = h('button', `icon-btn ${cls}`);
      b.type = 'button';
      b.title = t(key);
      b.setAttribute('aria-label', b.title);
      b.append(icon(path));
      // The field keeps the keyboard.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', run);
      return b;
    };
    bar.append(
      this.input,
      this.count,
      button('find-up', 'find.up', ICONS.chevron, () => void this.step(-1)),
      button('find-down', 'find.down', ICONS.chevron, () => void this.step(1)),
      button('find-close', 'find.close', ICONS.remove, () => this.leave()),
    );
    this.root.append(bar);
    this.input.addEventListener('input', () => this.typed());
    bar.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const up = e.key === 'ArrowUp' || (e.key === 'Enter' && !e.shiftKey);
      if (e.key === 'Escape') this.leave();
      else if (e.target === this.input && (up || e.key === 'ArrowDown' || e.key === 'Enter')) void this.step(up ? -1 : 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  open(): void {
    this.root.hidden = false;
    this.input.focus();
    this.input.select();
    if (this.input.value && !this.at) this.typed();
  }

  /** The keyboard stays where it is: another conversation came in view. */
  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.run++;
    window.clearTimeout(this.timer);
    this.mark(null);
    this.hits = [];
  }

  private leave(): void {
    this.close();
    this.host.leave();
  }

  private typed(): void {
    this.run++;
    window.clearTimeout(this.timer);
    this.mark(null);
    this.over = false;
    this.look();
    if (this.hits.length > 0) return this.go(this.hits.length - 1, -1);
    this.say();
    if (this.input.value.trim()) this.timer = window.setTimeout(() => void this.further(), PAUSE_MS);
  }

  private look(): void {
    this.hits = this.finder.among(this.host.items(), this.input.value);
  }

  /** To the next place that holds the words: -1 up, 1 down. */
  private async step(by: 1 | -1): Promise<void> {
    window.clearTimeout(this.timer);
    this.run++;
    const at = this.at;
    const next = at?.ranges[at.n + by];
    if (at && next?.startContainer.isConnected) return this.land(at.id, at.ranges, at.n + by);
    this.look();
    const from = at ? this.hits.indexOf(at.id) : this.hits.length;
    const to = from + by;
    if (from >= 0 && to >= 0 && to < this.hits.length) return this.go(to, by);
    if (by < 0 && !this.over && this.input.value.trim()) return this.further();
    // Around: past the oldest, the newest again.
    if (this.hits.length > 0) this.go(by < 0 ? this.hits.length - 1 : 0, by);
    else this.say();
  }

  /** On to the older messages, page by page, until one holds the words. */
  private async further(): Promise<void> {
    const run = ++this.run;
    const known = this.hits.length;
    while (this.hits.length === known) {
      this.say('find.reading');
      const more = await this.host.older();
      if (run !== this.run) return;
      this.over = more === 'all';
      this.look();
      if (more === 'failed') return this.say('find.failed');
      if (more === 'all') break;
    }
    const found = this.hits.length - known;
    if (found > 0) this.go(found - 1, -1);
    else if (known > 0) this.go(known - 1, -1);
    else this.say();
  }

  /** Coming from below, the last place of a message is met first. */
  private go(hit: number, by: 1 | -1): void {
    const id = this.hits[hit];
    const el = this.host.reveal(id);
    if (!el) return this.say();
    const ranges = rangesIn(el, this.input.value);
    if (ranges.length === 0) {
      // Found in what the page does not write the same way: the message itself.
      const whole = document.createRange();
      whole.selectNodeContents(el);
      ranges.push(whole);
    }
    this.land(id, ranges, by < 0 ? ranges.length - 1 : 0);
  }

  private land(id: string, ranges: Range[], n: number): void {
    // An error's "Details" and the like.
    for (let el = ranges[n].startContainer.parentElement?.closest('details'); el; el = el.parentElement?.closest('details')) if (!ranges[n].startContainer.parentElement?.closest('summary')) el.open = true;
    this.mark({ id, ranges, n });
    this.host.bring(ranges[n]);
    this.say();
  }

  private mark(at: { id: string; ranges: Range[]; n: number } | null): void {
    this.at = at;
    if (!at) {
      CSS.highlights.delete('find');
      CSS.highlights.delete('find-at');
      return;
    }
    CSS.highlights.set('find', new Highlight(...at.ranges));
    const here = new Highlight(at.ranges[at.n]);
    here.priority = 1;
    CSS.highlights.set('find-at', here);
  }

  /** The messages that hold the words, counted from the newest; "+" while older ones were not all looked at. */
  private say(state?: 'find.reading' | 'find.failed'): void {
    const at = this.at ? this.hits.indexOf(this.at.id) : -1;
    const all = `${this.hits.length}${this.over ? '' : '+'}`;
    const text = !this.input.value.trim() ? '' : state ? t(state) : at >= 0 ? t('find.count', { n: this.hits.length - at, all }) : this.hits.length === 0 && this.over ? t('find.none') : '';
    setText(this.count, text);
  }
}
