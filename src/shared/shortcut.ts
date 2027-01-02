// A shortcut that works in every application: how it is written down (Electron's accelerators: "Control+Shift+F9"), read
// from the keys pressed in the settings, checked and shown. It takes its keys away from the others, games included, so
// the ones people type with need two modifiers.

import type { Lang } from './i18n';

const MODIFIERS = ['Control', 'Alt', 'Shift', 'Command'] as const;
type Modifier = (typeof MODIFIERS)[number];

/** Keys by the name the system gives them; letters, digits and F1 to F24 are read on their own. */
const KEYS: Record<string, string> = {
  PrintScreen: 'PrintScreen',
  Space: 'Space',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};
const NAMED = new Set(Object.values(KEYS));
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;

/** Ctrl+Shift+Print Screen: no game nor Windows itself uses it, and it types nothing on any layout. A Mac has no such key. */
export const captureShortcutDefault = (platform: string): string => (platform === 'darwin' ? 'Control+Alt+Command+C' : 'Control+Shift+PrintScreen');

function allowed(modifiers: Modifier[], key: string): boolean {
  const f = FUNCTION_KEY.exec(key);
  // Keys nothing else uses: the capture key itself, and the extra ones of a gaming mouse or keyboard.
  if (key === 'PrintScreen' || (f && Number(f[1]) > 12)) return true;
  if (f) return modifiers.length > 0 && !(key === 'F4' && modifiers.join() === 'Alt');
  return modifiers.length >= 2;
}

function parse(text: string): { modifiers: Modifier[]; key: string } | null {
  const parts = text.split('+');
  const key = parts.pop() ?? '';
  if (!/^[A-Z0-9]$/.test(key) && !FUNCTION_KEY.test(key) && !NAMED.has(key)) return null;
  const modifiers = MODIFIERS.filter((m) => parts.includes(m));
  // One way only to write each: known modifiers, in order, none twice.
  return modifiers.join('+') === parts.join('+') ? { modifiers, key } : null;
}

/** A shortcut the settings may hold; '' is none. */
export function isShortcut(v: unknown): v is string {
  if (v === '') return true;
  if (typeof v !== 'string' || v.length > 60) return false;
  const p = parse(v);
  return !!p && allowed(p.modifiers, p.key);
}

export type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

function keyOf(e: KeyPress, mac: boolean): string | null {
  const digit = /^Digit(\d)$/.exec(e.code);
  if (digit) return digit[1]; // By its place: an AZERTY keyboard types & there.
  if (FUNCTION_KEY.test(e.code)) return e.code;
  const named = KEYS[e.code] ?? KEYS[e.key];
  if (named) return named;
  // By its letter: A and Q change places on an AZERTY keyboard. Option writes another character on a Mac.
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  return mac ? (/^Key([A-Z])$/.exec(e.code)?.[1] ?? null) : null;
}

/** The shortcut being pressed: null while only modifiers are held, '' for keys that cannot be one. */
export function pressedShortcut(e: KeyPress, platform: string): string | null {
  const mac = platform === 'darwin';
  if (['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS'].includes(e.key)) return null;
  // The Windows key belongs to the system.
  if (e.metaKey && !mac) return '';
  const key = keyOf(e, mac);
  if (!key) return '';
  const held: Record<Modifier, boolean> = { Control: e.ctrlKey, Alt: e.altKey, Shift: e.shiftKey, Command: e.metaKey };
  const text = [...MODIFIERS.filter((m) => held[m]), key].join('+');
  return isShortcut(text) ? text : '';
}

const MAC_SIGNS: Record<Modifier, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' };
const KEY_NAMES: Record<Lang, Record<string, string>> = {
  en: { Shift: 'Shift', PrintScreen: 'PrtScn', Space: 'Space', PageUp: 'PgUp', PageDown: 'PgDn', Up: '↑', Down: '↓', Left: '←', Right: '→' },
  fr: { Shift: 'Maj', PrintScreen: 'Impr. écran', Space: 'Espace', Insert: 'Inser', Home: 'Début', End: 'Fin', PageUp: 'Page préc.', PageDown: 'Page suiv.', Up: '↑', Down: '↓', Left: '←', Right: '→' },
};

/** As the keyboard says it: "Ctrl+Maj+Impr. écran", "⌃⌥⌘C"; '' for none. */
export function shortcutLabel(shortcut: string, platform: string, lang: Lang): string {
  const p = shortcut ? parse(shortcut) : null;
  if (!p) return '';
  const names = KEY_NAMES[lang];
  const key = names[p.key] ?? p.key;
  if (platform === 'darwin') return p.modifiers.map((m) => MAC_SIGNS[m]).join('') + key;
  return [...p.modifiers.map((m) => (m === 'Control' ? 'Ctrl' : (names[m] ?? m))), key].join('+');
}
