// Whether anyone watches the hub, and whether they are at it. Out of focus (another app, another workspace, a locked
// screen), what only moves to look alive holds still until the focus comes back: the mascots, the spinner, the SVG
// mascots' CSS loops (`html.away`).
// Linux compositors tell a window nothing about being hidden, so the focus is the only signal every system gives. It
// comes from main: a page shown without ever being activated (started on another workspace) believes it has it.
// In focus but untouched for a minute, or on battery, only the decoration rests (`html.calm`: the snow, the blinks and
// fidgets of mascots with nothing to do); what tells of work under way goes on.

interface Battery extends EventTarget {
  readonly charging: boolean;
}

type Listener = () => void;
const listeners = new Set<Listener>();

export const presence = { focused: document.hasFocus(), onBattery: false, untouched: false };

/** Someone is at the window, on mains power: decoration may move. */
export const lively = (): boolean => presence.focused && !presence.untouched && !presence.onBattery;

function mark(): void {
  document.documentElement.classList.toggle('away', !presence.focused);
  document.documentElement.classList.toggle('calm', !lively());
}

function changed(): void {
  mark();
  for (const listener of listeners) listener();
}

export function onPresence(listener: Listener): void {
  listeners.add(listener);
}

const UNTOUCHED_MS = 60_000;
let touchedAt = performance.now();
let actedAt = -Infinity;

/** Milliseconds since the last click or key: moving the pointer or scrolling changes nothing the hub must answer. */
export const sinceActed = (): number => performance.now() - actedAt;

/** One timer a minute, not one per event: it looks at the last touch and comes back when that one gets old. */
function watchTouch(): void {
  const left = UNTOUCHED_MS - (performance.now() - touchedAt);
  if (left > 0) return void window.setTimeout(watchTouch, left);
  presence.untouched = true;
  changed();
}

function touched(): void {
  touchedAt = performance.now();
  if (!presence.untouched) return;
  presence.untouched = false;
  watchTouch();
  changed();
}
function acted(): void {
  actedAt = performance.now();
  touched();
}
for (const type of ['pointermove', 'wheel']) window.addEventListener(type, touched, { capture: true, passive: true });
for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, acted, { capture: true, passive: true });
watchTouch();

window.hub.onFocus((focused) => {
  presence.focused = focused;
  if (focused) touched();
  changed();
});
mark();

const battery = (navigator as Navigator & { getBattery?: () => Promise<Battery> }).getBattery?.();
battery?.then(
  (b) => {
    const read = () => {
      if (presence.onBattery === !b.charging) return;
      presence.onBattery = !b.charging;
      changed();
    };
    b.addEventListener('chargingchange', read);
    read();
  },
  () => undefined,
);
