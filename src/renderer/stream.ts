import type { ChatRow as Row } from '../shared/chatRows';
import { h } from './dom';

/** Where one was reading: the first item in view, how far below the top of the view it starts, and what followed it. */
export interface Place {
  /** The item in view, then those after it, for when it goes. */
  ids: string[];
  offset: number;
}

/** Older rows, kept in one element the browser skips as a whole while it is off screen. */
interface Box {
  root: HTMLElement;
  rows: Row[];
  /** Its rows are in the page; before that it only holds their place. */
  drawn: boolean;
}

/** The newest rows are drawn at once and stand alone; the older ones go by boxes. */
const TAIL = 60;
const BOX = 40;
/** Boxes drawn ahead of the one being read, while the page has nothing better to do: scrolling meets them ready. */
const AHEAD = 8;
/** Height a row is given until it is laid out. */
const ROW_PX = 80;
/** One who comes down this near the end follows it again. */
const NEAR_PX = 48;
/** Less is a rounding, not a move. */
const MOVE_PX = 0.5;
/** What a gesture has to show its first move. */
const GESTURE_MS = 200;
const goesUp = (e: KeyboardEvent) => ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey);

/**
 * The scrolling column of a conversation. The browser watches each element that may be skipped off screen, at every
 * frame: a thousand messages one by one cost a third of a core at rest, so the older ones are watched by boxes of
 * `BOX`, drawn when they come near. It stays at the end as it grows when it was there, and holds its place otherwise
 * (the browser's scroll anchoring). Only a move up leaves the end, however small: being far from it says nothing, a
 * page that is slow to draw is far from it each time it grows.
 */
export class Stream {
  readonly root = h('div', 'chat');
  private readonly inner = h('div', 'chat-inner');
  private rows: Row[] = [];
  private boxes: Box[] = [];
  /** The box of a row, by its key; none: it stands alone at the end. */
  private readonly boxOf = new Map<string, Box>();
  private readonly nodes = new Map<string, HTMLElement>();
  private readonly rowOf = new Map<string, Row>();
  private wanted: Box[] = [];
  private idle = 0;
  private bringing = 0;
  /** At the end: it stays there as the stream grows (see the ResizeObserver). */
  private pinned = true;
  /** How far down it was put, or last seen, what was left below, and how tall it all was. */
  private top = 0;
  private below = 0;
  private height = 0;
  /** A gesture has just begun: the end waits (see `makeWay`). */
  private way = 0;
  /** The one its messages were last laid out at. */
  private width = 0;
  private readonly near = new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && this.reach(e.target)), { root: this.root, rootMargin: '200% 0px' });

  constructor(
    /** Always the first and the last things in it. */
    private readonly first: HTMLElement,
    private readonly last: HTMLElement,
    private readonly render: (row: Row) => HTMLElement,
    /** It came to its end, or left it. */
    private readonly moved: () => void,
  ) {
    this.inner.append(first, last);
    this.root.append(this.inner);
    this.root.addEventListener('scroll', () => (this.rewrapped() && this.pinned ? this.toEnd() : this.scrolled()), { passive: true });
    // Pinned to the end while the stream grows (a reply streaming, an image loading, messages laid out as they
    // scroll into view) or its pane shrinks, measured after layout: no script forces one.
    const resized = new ResizeObserver(() => {
      if (this.root.clientHeight === 0) return; // Out of view: its place is found again with it.
      this.rewrapped();
      if (this.pinned && !this.way) this.toEnd();
      else this.scrolled(); // The browser scrolls smoothly, and may have moved before it says so.
    });
    resized.observe(this.inner);
    resized.observe(this.root);
    const makeWay = () => this.makeWay();
    this.root.addEventListener('wheel', (e) => {
      if (e.deltaY < 0) makeWay();
      else if (e.deltaY > 0 && !e.ctrlKey && !this.pinned && this.left() <= 1) this.pin(true); // Nothing left to scroll: no scroll will say it.
    }, { passive: true });
    this.root.addEventListener('touchmove', makeWay, { passive: true });
    this.root.addEventListener('pointerdown', makeWay, { passive: true }); // Its scroll bar.
    // A step one closes brings the end to where one is, and no scroll says so. One that folds by itself under a reader
    // does too, but the reader did not ask for the end.
    this.root.addEventListener('click', () => requestAnimationFrame(() => requestAnimationFrame(() => this.root.clientHeight > 0 && this.left() <= 1 && this.pin(true))));
    // The browser scrolls what was last clicked, whatever has the focus.
    document.addEventListener('keydown', (e) => goesUp(e) && makeWay(), { passive: true });
  }

  /**
   * One may be going up: a move to the end as text comes would stop the browser's smooth scrolling before it shows.
   * Nothing moved by then (a list inside a message did, or a key typed a text): the end is followed again.
   */
  private makeWay(): void {
    if (!this.pinned) return;
    window.clearTimeout(this.way);
    const way = window.setTimeout(() => {
      // In a frame, once it has told what moved: a slow machine may not have drawn any meanwhile.
      requestAnimationFrame(() => {
        if (this.way !== way) return; // Another gesture since.
        this.way = 0;
        if (this.pinned) this.toEnd();
      });
    }, GESTURE_MS);
    this.way = way;
  }

  /** The width changed (a pane opened beside): the scroll that comes of it is not the user's. */
  private rewrapped(): boolean {
    const { width } = this;
    this.width = this.inner.clientWidth;
    return this.width !== width;
  }

  get size(): number {
    return this.rows.length;
  }

  has(id: string): boolean {
    return this.rowOf.has(id);
  }

  get following(): boolean {
    return this.pinned;
  }

  private pin(pinned: boolean): void {
    if (pinned === this.pinned) return;
    this.pinned = pinned;
    this.moved();
  }

  /** What is left below the view. */
  private left(): number {
    return this.root.scrollHeight - this.root.scrollTop - this.root.clientHeight;
  }

  /** It may not be where it was put any more: only someone who moved it leaves the end, or comes back to it. */
  private scrolled(): void {
    const by = this.root.scrollTop - this.top;
    const left = this.left();
    if (this.pinned) {
      // Not higher: its own move to the end, told late. It has grown since, and the observer takes it there again.
      // Higher in a stream that shrank: what folded above took the view up with it.
      if (left > 1 && by <= -MOVE_PX && this.root.scrollHeight >= this.height) this.pin(false);
      // Nearer the end than it was: when messages above take their real height, the browser moves the view as well.
    } else if (by >= MOVE_PX && left <= this.below - 1 && left < NEAR_PX) this.pin(true);
    this.seen();
  }

  private seen(): void {
    this.top = this.root.scrollTop;
    this.below = this.left();
    this.height = this.root.scrollHeight;
  }

  toEnd(): void {
    this.pin(true);
    this.root.scrollTop = this.root.scrollHeight;
    this.seen();
  }

  /** Where one is reading; null at the end, undefined while the conversation is not on screen. */
  place(): Place | null | undefined {
    if (this.pinned) return null;
    if (this.root.clientHeight === 0) return undefined;
    const { top } = this.root.getBoundingClientRect();
    const below = (el: Element | undefined) => !!el && el.getBoundingClientRect().bottom > top;
    const box = this.boxes.find((b) => below(b.root));
    const from = box ? this.rows.indexOf(box.rows[0]) : this.boxOf.size;
    const at = this.rows.findIndex((row, i) => i >= from && below(this.nodes.get(row.key)));
    if (at < 0) return null;
    const node = this.nodes.get(this.rows[at].key) as HTMLElement;
    return { ids: this.rows.slice(at).map((row) => row.ids[0]), offset: node.getBoundingClientRect().top - top };
  }

  /**
   * Back where one was reading; false when nothing of it is left. `fresh`: the rows were just drawn. The ones around it
   * are laid out at once, or the middle of a long message is looked for in one the browser still counts as a line.
   */
  goTo(place: Place, fresh = false): boolean {
    const id = place.ids.find((i) => this.rowOf.has(i));
    const row = id && this.rowOf.get(id);
    if (!row) return false;
    // The one read is gone: the next one is shown from its start, not as far in as the other was.
    const offset = id === place.ids[0] ? place.offset : Math.max(0, place.offset);
    const box = this.boxOf.get(row.key);
    if (box) this.draw(box);
    this.pin(false);
    if (fresh) {
      const around = box ? box.root : this.inner;
      around.classList.add('laid-out');
      requestAnimationFrame(() => requestAnimationFrame(() => around.classList.remove('laid-out')));
    }
    const node = this.nodes.get(row.key) as HTMLElement;
    const by = node.getBoundingClientRect().top - this.root.getBoundingClientRect().top - offset;
    if (by !== 0) this.root.scrollTop += by; // Set to what it is, it would still stop one who is scrolling.
    this.seen();
    if (fresh && this.left() <= 1) this.pin(true);
    return true;
  }

  /**
   * Older rows come or go: what one is reading stays where it is, also at the very top, which no anchor holds. Nothing
   * left of it, nor of what followed: the end, as when a conversation opens.
   */
  hold(change: () => void): void {
    const place = this.place();
    change();
    if (place && !this.goTo(place)) this.toEnd();
  }

  clear(): void {
    this.set([]);
  }

  /** An item changed: its row is drawn again, if it is in the page. */
  update(id: string): void {
    const row = this.rowOf.get(id);
    if (row) this.redraw(row);
  }

  /** An item's row, in the page; `again`: drawn again as it is to be now, open or not. */
  show(id: string, again: boolean): HTMLElement | null {
    const row = this.rowOf.get(id);
    if (!row) return null;
    const box = this.boxOf.get(row.key);
    if (box) this.draw(box);
    if (again) this.redraw(row, false);
    return this.nodes.get(row.key) ?? null;
  }

  /**
   * Scrolls to a place in the text, and what scrolls inside a message with it. Again at the next frames: messages that
   * come in view take their real height, and it moves.
   */
  bring(range: Range, again = 3): void {
    window.cancelAnimationFrame(this.bringing);
    if (!range.startContainer.isConnected) return;
    this.pin(false);
    for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
      if (el === this.root || /auto|scroll/.test(getComputedStyle(el).overflow)) {
        const at = range.getBoundingClientRect();
        const view = el.getBoundingClientRect();
        // The top of the column is under the search bar.
        if (at.top < view.top + (el === this.root ? 56 : 0) || at.bottom > view.bottom) el.scrollTop += at.top - view.top - el.clientHeight / 3;
        if (at.left < view.left || at.right > view.right) el.scrollLeft += at.left - view.left - el.clientWidth / 3;
      }
      if (el === this.root) break;
    }
    if (again > 0) this.bringing = window.requestAnimationFrame(() => this.bring(range, again - 1));
    else this.pin(this.left() <= 1);
  }

  private redraw(row: Row, keepOpen = true): void {
    const old = this.nodes.get(row.key);
    if (!old) return;
    const node = this.render(row);
    if (keepOpen && old instanceof HTMLDetailsElement && node instanceof HTMLDetailsElement) node.open = old.open;
    old.replaceWith(node);
    this.nodes.set(row.key, node);
  }

  /** The rows as they are now; only those that came, went or grew are touched. `arriving`: the new ones settle in. */
  set(next: Row[], arriving = false): void {
    const old = this.rows;
    const shared = Math.min(old.length, next.length);
    let start = 0;
    while (start < shared && old[start].key === next[start].key) start++;
    let end = 0;
    while (end < shared - start && old[old.length - 1 - end].key === next[next.length - 1 - end].key) end++;
    if (start + end === 0) this.way = this.top = 0; // Nothing is left of what a gesture was moving, nor of its place.
    const grown = next.filter((row, i) => {
      const was = i < start ? old[i] : i >= next.length - end ? old[old.length - next.length + i] : undefined;
      return was && (was.ids.length !== row.ids.length || was.ids.some((id, j) => id !== row.ids[j]));
    });
    for (const row of old.slice(start, old.length - end)) this.take(row);
    this.rows = next;
    this.rowOf.clear();
    for (const row of next) for (const id of row.ids) this.rowOf.set(id, row);
    for (const row of grown) this.regrow(row);
    const added = next.slice(start, next.length - end);
    const after = next[next.length - end];
    if (start === 0 && added.length > (after ? BOX : TAIL)) {
      const loose = after ? [] : added.splice(-TAIL);
      this.putFirst(added);
      for (const row of loose) this.put(row, undefined, false);
    } else for (const row of added) this.put(row, after, arriving);
    this.settle();
  }

  private regrow(row: Row): void {
    const box = this.boxOf.get(row.key);
    if (box) box.rows[box.rows.findIndex((r) => r.key === row.key)] = row;
    this.redraw(row);
  }

  /** A row goes before `after`, else at the end. */
  private put(row: Row, after: Row | undefined, arriving: boolean): void {
    const box = after && this.boxOf.get(after.key);
    if (box) {
      box.rows.splice(box.rows.findIndex((r) => r.key === after.key), 0, row);
      this.boxOf.set(row.key, box);
      if (!box.drawn) return this.sized(box);
    }
    const node = this.render(row);
    // A run is made of steps already in view.
    if (arriving && row.ids.length === 1) node.classList.add('enter');
    const before = after ? (this.nodes.get(after.key) as HTMLElement) : this.last;
    before.before(node);
    this.nodes.set(row.key, node);
  }

  /** Many rows ahead of all the others: by boxes, not drawn yet. */
  private putFirst(rows: Row[]): void {
    const boxes: Box[] = [];
    for (let to = rows.length; to > 0; to -= BOX) boxes.unshift(this.box(rows.slice(Math.max(0, to - BOX), to), false));
    this.first.after(...boxes.map((b) => b.root));
    this.boxes.unshift(...boxes);
  }

  private box(rows: Row[], drawn: boolean): Box {
    const box: Box = { root: h('div', drawn ? 'chat-older' : 'chat-older undrawn'), rows, drawn };
    for (const row of rows) this.boxOf.set(row.key, box);
    this.sized(box);
    this.near.observe(box.root);
    return box;
  }

  /** The height it holds until it has been laid out once. */
  private sized(box: Box): void {
    box.root.style.setProperty('contain-intrinsic-height', `auto ${box.rows.length * ROW_PX}px`);
  }

  private take(row: Row): void {
    this.nodes.get(row.key)?.remove();
    this.nodes.delete(row.key);
    const box = this.boxOf.get(row.key);
    if (!box) return;
    this.boxOf.delete(row.key);
    box.rows = box.rows.filter((r) => r.key !== row.key); // The same rows are new objects at each set().
    if (box.rows.length > 0) return;
    this.near.unobserve(box.root);
    box.root.remove();
    this.boxes.splice(this.boxes.indexOf(box), 1);
  }

  private draw(box: Box): void {
    if (box.drawn) return;
    box.drawn = true;
    for (const row of box.rows) {
      const node = this.render(row);
      this.nodes.set(row.key, node);
      box.root.append(node);
    }
    box.root.classList.remove('undrawn');
  }

  /** A box comes near: drawn now, and those around it soon. */
  private reach(root: Element): void {
    const at = this.boxes.findIndex((b) => b.root === root);
    if (at < 0) return;
    this.draw(this.boxes[at]);
    this.want(at);
  }

  private want(at: number): void {
    const around = this.boxes.slice(Math.max(0, at - AHEAD), at + AHEAD + 1).filter((b) => !b.drawn);
    // The nearest last: taken first.
    this.wanted = around.sort((a, b) => Math.abs(this.boxes.indexOf(b) - at) - Math.abs(this.boxes.indexOf(a) - at));
    this.drawWanted();
  }

  private drawWanted(): void {
    if (this.idle || this.wanted.length === 0) return;
    this.idle = window.requestIdleCallback(
      () => {
        this.idle = 0;
        const box = this.wanted.pop();
        // Gone meanwhile (another conversation, a topic): nothing to draw.
        if (box?.root.isConnected) this.draw(box);
        this.drawWanted();
      },
      { timeout: 1000 },
    );
  }

  /**
   * Rows that arrived one by one join a box in their turn: a conversation open all day stays as light as one just
   * opened. Only at the end of the stream, where none of those that move is in view.
   */
  private settle(): void {
    while (this.pinned && this.rows.length - this.boxOf.size > TAIL + BOX) {
      const at = this.boxOf.size;
      const box = this.box(this.rows.slice(at, at + BOX), true);
      const nodes = box.rows.map((row) => this.nodes.get(row.key) as HTMLElement);
      for (const node of nodes) node.classList.remove('enter');
      nodes[0].before(box.root);
      box.root.append(...nodes);
      this.boxes.push(box);
    }
  }
}
