// What the page counts for the Usage section, apart from the page itself: which id a click has, which sections are in
// view and for how long. Pure (an element is only read through the few members below), so it is tested without a
// window; track.ts plugs it into the document.

import { CLASS, isUse, isView, ROLES, ZONES, type UsageBatch, type ViewId } from '../shared/uiUsage';

/** What is read of an element: never its text, its title, its link nor its value. */
export interface ElementNames {
  readonly tagName: string;
  readonly id: string;
  readonly parentElement: ElementNames | null;
  getAttribute(name: 'data-track' | 'data-view' | 'class' | 'role' | 'type'): string | null;
}

/** The parts of the window that are not a section of their own, by id or class of their element. */
const ZONE_BY_ID = new Map(Object.entries({ menu: 'menu', repos: 'git', setup: 'settings', caps: 'mcp', forum: 'ideas', 'pane-master': 'chat', 'pane-worker': 'chat' }));
const ZONE_BY_CLASS = new Map(
  Object.entries({ composer: 'composer', topics: 'topics', speedrun: 'decisions', 'pane-head': 'nav', sidebar: 'side', statusbar: 'status' }),
);
/** Classes that say how a control looks, not which one it is. */
const LOOKS = new Set(['btn', 'icon-btn', 'small', 'ghost', 'primary', 'strong', 'danger', 'active', 'on', 'ico']);

/** What kind of control an element is; '' when it is none. A text field is not one: a click there only puts the caret in it. */
function roleOf(el: ElementNames): string {
  const role = el.getAttribute('role') ?? '';
  switch (el.tagName.toLowerCase()) {
    case 'button':
      return ROLES.has(role) ? role : 'button';
    case 'a':
      return 'link';
    case 'summary':
      return 'summary';
    case 'select':
      return 'select';
    case 'input': {
      const type = el.getAttribute('type') ?? 'text';
      return type === 'checkbox' || type === 'radio' ? type : type === 'color' || type === 'range' ? 'input' : '';
    }
    default:
      return ROLES.has(role) ? role : '';
  }
}

/** Around the text of a message. What is inside is an agent's, its `id` attributes included: it says nothing of the zone. */
const MESSAGE = 'md';

const classes = (el: ElementNames) => (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => CLASS.test(c));

/** The nearest zone around an element, out of any message it is in. */
function zoneOf(el: ElementNames | null): string {
  let zone = '';
  for (let at = el; at; at = at.parentElement) {
    const own = classes(at);
    if (own.includes(MESSAGE)) zone = '';
    if (zone) continue;
    const view = at.getAttribute('data-view')?.split('.')[0] ?? '';
    zone = ZONES.has(view) ? view : (ZONE_BY_ID.get(at.id) ?? own.flatMap((c) => ZONE_BY_CLASS.get(c) ?? [])[0] ?? '');
  }
  return zone || 'app';
}

/**
 * The id a click on `target` counts under: the name its control was given (`data-track`), else the zone it is in, what
 * it is and its class in the code. Null when it is on no control.
 */
export function clickId(target: ElementNames | null): string | null {
  for (let el = target; el; el = el.parentElement) {
    const named = el.getAttribute('data-track');
    if (named && isUse(named)) return named;
    const role = roleOf(el);
    if (!role) continue;
    const cls = classes(el).find((c) => !LOOKS.has(c));
    return [zoneOf(el), role, ...(cls ? [cls] : [])].join(':');
  }
  return null;
}

/**
 * Whether a click is one more use. Not one the code makes itself, nor those a button takes from Enter held down on it
 * (`held`): the browser makes one each time the key repeats, without a pointer's `detail`.
 */
export const isUserClick = (e: { readonly isTrusted: boolean; readonly detail: number }, held: boolean): boolean => e.isTrusted && !(held && e.detail === 0);

/** Time is counted at least once a minute (track.ts): a longer gap is the computer asleep, which the clock of Windows counts. */
const GAP_MAX_MS = 2 * 60_000;

/** Clicks, sections opened and time in view since the last `take`. */
export class UsageCounter {
  private batch: UsageBatch = { uses: {}, views: {} };
  private open: ReadonlySet<ViewId> = new Set();
  private front: ViewId[] = [];
  /** When the time in view was last counted; null while nobody watches. */
  private since: number | null = null;

  /** `press`: the key that did it. Held, it repeats, and it is one use all the same. */
  use(id: string, press?: { readonly repeat: boolean }): void {
    if (press?.repeat) return;
    this.batch.uses[id] = (this.batch.uses[id] ?? 0) + 1;
  }

  /** `open`: all that is open; `front`: the part of it the user sees, whose time counts. Back in front is not opened again. */
  show(open: string[], front: string[], now: number): void {
    this.tick(now);
    const next = new Set(open.filter(isView));
    for (const id of next) if (!this.open.has(id)) this.view(id).opens++;
    this.open = next;
    this.front = [...new Set(front.filter(isView))];
  }

  /** Someone looks at the window, or no longer does. */
  watch(on: boolean, now: number): void {
    this.tick(now);
    this.since = on ? now : null;
  }

  /** What was counted since the last time; null when nothing was. */
  take(now: number): UsageBatch | null {
    this.tick(now);
    const { batch } = this;
    this.batch = { uses: {}, views: {} };
    return Object.keys(batch.uses).length + Object.keys(batch.views).length ? batch : null;
  }

  private view(id: ViewId) {
    return (this.batch.views[id] ??= { opens: 0, ms: 0 });
  }

  private tick(now: number): void {
    if (this.since === null) return;
    const ms = Math.round(now - this.since);
    if (ms <= 0) return;
    this.since = now;
    if (ms > GAP_MAX_MS) return;
    for (const id of this.front) this.view(id).ms += ms;
  }
}
