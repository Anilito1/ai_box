// Listens to how the window is used, for the Usage section of the settings: one click listener on the document, and a
// watch of the few elements that say which section is open. The counts leave for the main process once a minute, and
// when the window goes out of focus or closes; they stay on this computer (main/uiUsage.ts, docs/usage-locale.md).

import type { HubApi } from '../shared/types';
import type { UseId } from '../shared/uiUsage';
import { onPresence, presence } from './presence';
import { clickId, isUserClick, UsageCounter } from './usageCount';

const REPORT_MS = 60_000;
/** The window in front but untouched (`presence.untouched`, a minute) for this much longer: nobody reads it any more. */
const AWAY_MS = 4 * 60_000;

const counter = new UsageCounter();
let hub: HubApi;
let on = false;
let reportTimer = 0;
let awayTimer = 0;

// Made in `initUsage`: a module that loads this one without the app's page (a test) asks nothing of it.
let pane: HTMLElement;
let workspace: HTMLElement;
let views: MutationObserver;
const now = () => performance.now();

type KeyId = Extract<UseId, `key.${string}`>;

/** A shortcut, or a message sent with Enter. */
export function noteKey(e: KeyboardEvent, id: KeyId): void {
  if (on) counter.use(id, e);
}
/** A control worked from the keyboard without a click of the browser's (a row that takes Enter, a `click()` of the code): counted as its click. */
export function notePress(e: KeyboardEvent, el: Element): void {
  const id = on && clickId(el);
  if (id) counter.use(id, e);
}
/** Any other use without a click. */
export function noteUse(id: Exclude<UseId, KeyId>): void {
  if (on) counter.use(id);
}

/** Sends what was counted until now. */
export function reportUsage(): void {
  const batch = on ? counter.take(now()) : null;
  if (batch) hub.usageAdd(batch);
}

/** A key is held down: it repeats. */
let held = false;
const onKey = (e: KeyboardEvent) => {
  held = e.type === 'keydown' && e.repeat;
};
const onClick = (e: MouseEvent) => {
  if (!isUserClick(e, held) || !(e.target instanceof Element)) return;
  const id = clickId(e.target);
  if (id) counter.use(id);
};

/** The sections open now: a panel hides the conversations under it, whose time stops meanwhile. */
function look(): void {
  const over = [...document.querySelectorAll<HTMLElement>('body > [data-view]')].filter((el) => !el.hidden && !el.classList.contains('closing')).at(-1)?.dataset.view;
  const table = pane.classList.contains('speedrun-on') && !pane.classList.contains('speedrun-peek');
  const under = [table ? 'decisions' : 'master', ...(workspace.classList.contains('expanded') ? ['worker'] : [])];
  counter.show(over ? [...under, over] : under, over ? [over] : under, now());
}

function onViews(records: MutationRecord[]): void {
  for (const r of records) for (const el of r.addedNodes) if (el instanceof HTMLElement && el.dataset.view) watchView(el);
  look();
}
const watchView = (el: HTMLElement) => views.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'data-view'] });

/** Time counts while someone is at the window. */
function attend(): void {
  if (!on) return;
  window.clearTimeout(awayTimer);
  if (presence.focused && presence.untouched) awayTimer = window.setTimeout(rest, AWAY_MS);
  else if (presence.focused) {
    counter.watch(true, now());
    reportTimer ||= window.setInterval(reportUsage, REPORT_MS);
  } else rest();
}
function rest(): void {
  counter.watch(false, now());
  reportUsage();
  window.clearInterval(reportTimer);
  reportTimer = 0;
}

function start(): void {
  on = true;
  document.addEventListener('click', onClick, { capture: true, passive: true });
  // On the window: the drawing window lets no key reach the document.
  for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, onKey, { capture: true, passive: true });
  // Only the body's own children (a panel opened) and a few elements' attributes: never the conversations being written.
  views.observe(document.body, { childList: true });
  for (const el of document.querySelectorAll<HTMLElement>('body > [data-view]')) watchView(el);
  for (const el of [pane, workspace]) views.observe(el, { attributes: true, attributeFilter: ['class'] });
  look();
  attend();
}
function stop(): void {
  document.removeEventListener('click', onClick, true);
  for (const type of ['keydown', 'keyup'] as const) window.removeEventListener(type, onKey, true);
  held = false;
  views.disconnect();
  window.clearTimeout(awayTimer);
  window.clearInterval(reportTimer);
  reportTimer = 0;
  counter.watch(false, now());
  counter.show([], [], now());
  counter.take(now());
  on = false;
}

async function follow(): Promise<void> {
  const { settings } = await hub.getSettings();
  if (settings.usageStats === on) return;
  if (settings.usageStats) start();
  else stop();
}

export function initUsage(api: HubApi): void {
  hub = api;
  pane = document.getElementById('pane-master') as HTMLElement;
  workspace = document.getElementById('workspace') as HTMLElement;
  views = new MutationObserver(onViews);
  onPresence(attend);
  window.addEventListener('pagehide', reportUsage);
  window.addEventListener('beforeunload', reportUsage);
  window.addEventListener('hub-settings', () => void follow());
  void follow();
}
