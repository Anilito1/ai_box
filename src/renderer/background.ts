import { backgroundTokens, parseHex } from '../shared/background';

let applied: string[] = [];

/** Puts the tokens of a background colour on the page (a preview while the user picks it); '' restores the theme's. */
export function applyBackground(hex: string): void {
  const root = document.documentElement;
  for (const name of applied) root.style.removeProperty(name);
  applied = [];
  const bg = parseHex(hex);
  if (bg) {
    const { tone, vars } = backgroundTokens(bg);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    applied = Object.keys(vars);
    // Scroll bars, form controls and the native colour picker follow the colour's tone, not the system's.
    root.style.setProperty('color-scheme', tone);
  } else {
    root.style.removeProperty('color-scheme');
  }
  // For what paints itself with these colours instead of reading them from the CSS (the snow's canvas).
  window.dispatchEvent(new Event('hub-background'));
}

// The main process passes the saved colour in the URL: the first paint has it.
applyBackground(new URLSearchParams(location.search).get('bg') ?? '');
