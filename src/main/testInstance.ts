// A second instance run beside the user's own, to try a branch (docs/test-instance.md): named in its title, its taskbar
// button and inside the window, so it is never taken for the real AI Box; opened without taking the focus, on a second
// screen when asked.
import { join } from 'node:path';
import { app, screen, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';
import { APP_ID, APP_NAME } from '../shared/brand';

/** A switch only (--aibox-label=TEST): an environment variable would reach the real instance started from that shell. */
const setting = (name: string) => app.commandLine.getSwitchValue(`aibox-${name}`);

/** The instance's name ("TEST"), shown everywhere; empty for the user's own instance. */
export const instanceLabel = setting('label').replace(/[^\w .-]/g, '').trim().slice(0, 24);

// Its agents are stand-ins, unless it was opened to try the real ones (--aibox-real-agents).
if (instanceLabel && !app.commandLine.hasSwitch('aibox-real-agents')) process.env.AI_BOX_STAND_IN = join(app.getAppPath(), 'scripts', 'stand-in-claude.mjs');

/** Opened to try something (here, or by `npm run ui`), its folder dropped afterwards: nothing it started outlives it. */
export const temporary = !!instanceLabel || !!process.env.AI_BOX_STAND_IN || process.env.AI_BOX_REAL_AGENTS === '1';

export const windowTitle = () => (instanceLabel ? `${APP_NAME} · ${instanceLabel}` : APP_NAME);

/** Its own taskbar button, not grouped under the real instance's. */
export const appUserModelId = () => (instanceLabel ? `${APP_ID}.${instanceLabel.replace(/\W/g, '').toLowerCase() || 'test'}` : APP_ID);

/**
 * screen=secondary: centred on the first screen that is not the main one (on the main one when there is none). A named
 * instance starts hidden: markWindow shows it without taking the focus from what the user is doing.
 */
export function windowOptions(width: number, height: number): BrowserWindowConstructorOptions {
  const opts: BrowserWindowConstructorOptions = instanceLabel ? { show: false } : {};
  if (setting('screen') !== 'secondary') return opts;
  const main = screen.getPrimaryDisplay();
  const area = (screen.getAllDisplays().find((d) => d.id !== main.id) ?? main).workArea;
  const w = Math.min(width, area.width);
  const h = Math.min(height, area.height);
  return { ...opts, x: area.x + Math.round((area.width - w) / 2), y: area.y + Math.round((area.height - h) / 2), width: w, height: h };
}

/** An orange frame round the window and the name beside "AI Box" at the top of the sidebar, set again at each load. */
export function markWindow(win: BrowserWindow): void {
  if (!instanceLabel) return;
  const show = () => !win.isDestroyed() && !win.isVisible() && win.showInactive();
  win.once('ready-to-show', show);
  // A page that never paints still gets its window.
  setTimeout(show, 15_000);
  // The page sets its own title: the window keeps the one with the name.
  win.on('page-title-updated', (e) => e.preventDefault());
  const css =
    'html::before{content:"";position:fixed;inset:0;border:3px solid #e8590c;pointer-events:none;z-index:2147483646}' +
    `html::after{content:"${instanceLabel}";position:fixed;top:9px;left:96px;padding:1px 8px;border-radius:999px;background:#e8590c;` +
    'color:#fff;font:700 11px/16px system-ui,sans-serif;letter-spacing:.06em;pointer-events:none;z-index:2147483647}';
  win.webContents.on('did-finish-load', () => void win.webContents.insertCSS(css));
}
