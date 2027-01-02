import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, desktopCapturer, globalShortcut, nativeImage, screen, systemPreferences, type DesktopCapturerSource, type Display, type NativeImage } from 'electron';
import { captureSizes, isBlank, isBox, sourceOf, toPixels, type Box, type Size } from '../shared/captureGeometry';
import type { CaptureResult, CaptureState } from '../shared/types';
import { t } from './i18n';
import { captureArea, screenCapture } from './sketchClip';
import { temporary } from './testInstance';

// A picture of the screen, on the user's gesture only: the app's button or palette, or the shortcut that works in every
// application. Nothing else calls this file: no tool of the hub, no agent.
//
// Every screen is pictured first, at its real size, then shown frozen in a window that covers it: the zone is dragged on
// that picture and cut out of it. So what is picked is what was there, this app's own window included, nothing moves
// meanwhile, and the screen's scale changes neither the sharpness nor the place. The pictures stay in memory: nothing
// reaches the disk until the message that carries one is sent, by the way every pasted image takes.
//
// A Wayland desktop keeps its screen for its own tools: there, grim and slurp (sketchClip.ts), or no capture at all.

const here = dirname(fileURLToPath(import.meta.url));
/** The selection windows that do not show by then: given up, rather than a shortcut that seems dead. */
const SHOW_MS = 8_000;
/** The focus may pass from one selection window to another; longer, the user is elsewhere. */
const BLUR_MS = 150;

/**
 * What a temporary instance (`npm run ui`, the tests, a named one opened beside the user's own) gives in the screen's
 * place: it never looks at the user's real screen, nor takes a key from their own AI Box.
 */
const TEST_PICTURE = join(here, '..', 'scripts', 'ui-fixtures', 'capture.png');

interface Shot {
  display: Display;
  image: NativeImage;
  pixels: Buffer;
  /** Nothing on it: a game in exclusive full screen gives no picture. */
  blank: boolean;
}

/** What was picked: a zone of a screen's picture, all of it (null), or nothing. */
type Choice = { shot: Shot; area: Box | null } | 'cancelled' | 'failed';

export interface CaptureHost {
  window(): BrowserWindow | null;
  /** What the shortcut gave: a picture, or why there is none (a capture the user cancelled says nothing). */
  taken(result: CaptureResult): void;
}

const refused = (error: Extract<CaptureResult, { ok: false }>['error']): CaptureResult => ({ ok: false, error });
const asPicture = (image: NativeImage): CaptureResult => ({ ok: true, picture: { bytes: new Uint8Array(image.toPNG()), type: 'image/png', hash: '' } });

export class ScreenCapture {
  private shortcut = '';
  private registered = false;
  /** The settings are reading new keys: the current ones must reach them instead of starting a capture. */
  private reading = false;
  private picking = false;
  private cancel: (() => void) | null = null;

  constructor(private readonly host: CaptureHost) {}

  private method(): 'test' | 'screens' | 'wayland' | null {
    if (temporary) return 'test';
    if (process.platform !== 'linux') return 'screens';
    if (process.env.WAYLAND_DISPLAY) return screenCapture() ? 'wayland' : null;
    return process.env.DISPLAY ? 'screens' : null;
  }

  /** The keys may have been freed since: asked about, they are tried again. */
  state(): CaptureState {
    this.register();
    return { supported: this.method() !== null, shortcut: this.shortcut, registered: this.registered };
  }

  /** '' for none. Never throws: keys another program holds are said in the settings, and the app goes on without. */
  setShortcut(shortcut: string): void {
    if (shortcut === this.shortcut) return;
    this.release();
    this.shortcut = shortcut;
    this.register();
  }

  setReading(on: boolean): void {
    this.reading = on;
    if (on) this.release();
    else this.register();
  }

  private register(): void {
    if (this.registered || this.reading || !this.shortcut || !this.method()) return;
    if (temporary) return void (this.registered = true); // Said as it would be, without taking the user's keys.
    try {
      this.registered = globalShortcut.register(this.shortcut, () => void this.fromShortcut());
    } catch {
      this.registered = false;
    }
  }

  private release(): void {
    if (this.registered && !temporary) globalShortcut.unregister(this.shortcut);
    this.registered = false;
  }

  private async fromShortcut(): Promise<void> {
    if (!this.host.window()) return;
    const result = await this.pick();
    if (result.ok) return this.host.taken(result);
    if (result.error === 'cancelled' || result.error === 'busy') return;
    this.front();
    this.host.taken(result);
  }

  /** The app's window comes forward, with the capture in it. */
  private front(): void {
    const win = this.host.window();
    if (!win || win.isDestroyed() || temporary) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  /** The user picks a zone or a whole screen. One at a time. */
  async pick(): Promise<CaptureResult> {
    if (this.picking) return refused('busy');
    this.picking = true;
    try {
      const method = this.method();
      if (method === 'test') {
        const image = existsSync(TEST_PICTURE) ? nativeImage.createFromBuffer(readFileSync(TEST_PICTURE)) : null;
        return image && !image.isEmpty() ? asPicture(image) : refused('failed');
      }
      if (method === 'wayland') {
        const picture = await captureArea();
        if (picture) this.front();
        return picture ? { ok: true, picture } : refused('cancelled');
      }
      return method === 'screens' ? await this.pickOnScreens() : refused('failed');
    } catch (err) {
      console.error('Screen capture failed:', err);
      return refused('failed');
    } finally {
      this.picking = false;
    }
  }

  private async pickOnScreens(): Promise<CaptureResult> {
    if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      // Asking puts the app in the system's list, where the user allows it.
      await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      return refused('permission');
    }
    const win = this.host.window();
    const own = !!win && !win.isDestroyed() && win.isFocused();
    const shots = await shoot();
    if (shots.length === 0) return refused('failed');
    if (shots.every((s) => s.blank)) return refused('blank');
    const choice = await this.select(shots, own);
    if (typeof choice === 'string') return refused(choice);
    if (choice.shot.blank) return refused('blank');
    const { image } = choice.shot;
    return asPicture(choice.area ? image.crop(choice.area) : image);
  }

  /** One window over each screen, its picture in it. Resolves once they are all out of sight. */
  private select(shots: Shot[], own: boolean): Promise<Choice> {
    return new Promise((resolve) => {
      const covers = new Map<number, BrowserWindow>();
      const alive = () => [...covers.values()].filter((w) => !w.isDestroyed());
      let over = false;
      let escape = false;
      const end = (choice: Choice) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        this.cancel = null;
        if (escape) globalShortcut.unregister('Escape');
        screen.off('display-metrics-changed', refit);
        screen.off('display-removed', unplugged);
        const wins = alive();
        // Before the others go, so that the application behind does not flash in between.
        if (typeof choice !== 'string') this.front();
        // The one in use last: the system then gives the focus back to the window that had it before.
        for (const w of wins.sort((a, b) => Number(a.isFocused()) - Number(b.isFocused()))) w.hide();
        if (typeof choice === 'string' && own) this.front();
        setTimeout(() => wins.forEach((w) => !w.isDestroyed() && w.destroy()), 200);
        resolve(choice);
      };
      const cancelled = () => end('cancelled');
      this.cancel = cancelled;
      const timer = setTimeout(() => alive().some((w) => w.isVisible()) || end('failed'), SHOW_MS);
      // A full-screen game that steps back gives the screen its usual size: the window follows, the picture with it.
      const refit = (_e: unknown, display: Display) => {
        const w = covers.get(display.id);
        if (w && !w.isDestroyed()) w.setBounds(display.bounds);
      };
      const unplugged = (_e: unknown, display: Display) => covers.has(display.id) && cancelled();
      screen.on('display-metrics-changed', refit);
      screen.on('display-removed', unplugged);
      // The keys go to the focused window only, and Windows may refuse the focus: Escape then still cancels.
      try {
        escape = globalShortcut.register('Escape', cancelled);
      } catch {
        // Held by another program: the selection window reads it.
      }
      const under = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
      const first = shots.find((s) => s.display.id === under) ?? shots[0];
      const away = () => !over && !alive().some((w) => w.isFocused());
      try {
        for (const shot of shots) covers.set(shot.display.id, this.cover(shot, shot === first, end, away, () => over));
      } catch (err) {
        // One screen without its window: the others go, with the key they hold.
        console.error('Screen capture: no window over a screen:', err);
        end('failed');
      }
    });
  }

  private cover(shot: Shot, focused: boolean, end: (choice: Choice) => void, away: () => boolean, over: () => boolean): BrowserWindow {
    const w = new BrowserWindow({
      ...shot.display.bounds,
      show: false,
      frame: false,
      thickFrame: false,
      roundedCorners: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      backgroundColor: '#000000',
      // A panel takes the keys without bringing the whole app forward: the application behind keeps its place.
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: { preload: join(here, 'capture-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    w.removeMenu();
    w.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    w.on('blur', () => setTimeout(() => away() && end('cancelled'), BLUR_MS));
    w.on('closed', () => end('cancelled'));
    const page = w.webContents;
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.on('will-navigate', (e) => e.preventDefault());
    page.on('render-process-gone', () => end('failed'));
    // Heard from this window's own page only.
    const size = shot.image.getSize();
    page.ipc.on('capture:ready', () => page.send('capture:picture', { pixels: shot.pixels, ...size, hint: t(shot.blank ? 'capture.blank' : 'capture.hint') }));
    page.ipc.on('capture:drawn', () => {
      // Picked or given up on another screen before this one was painted: it stays out of sight.
      if (over()) return;
      // Once more: made on a screen of another scale, the window took its size from the main one's.
      w.setBounds((screen.getAllDisplays().find((d) => d.id === shot.display.id) ?? shot.display).bounds);
      if (!focused) return w.showInactive();
      w.show();
      w.focus();
    });
    page.ipc.on('capture:cancel', () => end('cancelled'));
    page.ipc.on('capture:screen', () => end({ shot, area: null }));
    page.ipc.on('capture:zone', (_e, zone: unknown, view: unknown) => {
      const shown = { x: 0, y: 0, ...(view as Size | null) };
      const area = isBox(zone) && isBox(shown) ? toPixels(zone, shown, size) : null;
      end(area ? { shot, area } : 'cancelled');
    });
    void w.loadFile(join(here, 'renderer', 'capture.html')).catch(() => end('failed'));
    return w;
  }

  stop(): void {
    this.cancel?.();
    this.release();
  }
}

/** Every screen's picture, at its real size. */
async function shoot(): Promise<Shot[]> {
  const displays = screen.getAllDisplays();
  const pictures = new Map<string, DesktopCapturerSource[]>();
  const key = (s: Size) => `${s.width}x${s.height}`;
  for (const size of captureSizes(displays)) pictures.set(key(size), await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size }));
  return displays.flatMap((display) => {
    const source = sourceOf(display, displays, pictures.get(key(captureSizes([display])[0])) ?? []);
    if (!source || source.thumbnail.isEmpty()) return [];
    const pixels = source.thumbnail.toBitmap();
    return [{ display, image: source.thumbnail, pixels, blank: isBlank(pixels) }];
  });
}
