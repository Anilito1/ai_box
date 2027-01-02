import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { ScreenCapture } from './capture';

// What a capture does to the system, on a made-up Electron: its keys, its windows over the screens and its pictures are
// only counted here. No window opens, no key is taken and no screen is read.

const SHORTCUT = 'Control+Shift+PrintScreen';
const WIDTH = 8;
const HEIGHT = 4;

class FakeWindow extends EventEmitter {
  shown = 0;
  visible = false;
  gone = false;
  readonly webContents = Object.assign(new EventEmitter(), { ipc: new EventEmitter(), send: () => undefined, setWindowOpenHandler: () => undefined });
  removeMenu(): void {}
  setAlwaysOnTop(): void {}
  setVisibleOnAllWorkspaces(): void {}
  setBounds(): void {}
  loadFile = async () => undefined;
  isDestroyed = () => this.gone;
  isVisible = () => this.visible;
  isFocused = () => this.visible;
  isMinimized = () => false;
  focus(): void {}
  show(): void {
    this.shown++;
    this.visible = true;
  }
  showInactive = () => this.show();
  hide(): void {
    this.visible = false;
  }
  destroy(): void {
    this.gone = true;
    this.visible = false;
  }
}

/** A system with two screens. `label`: the name of a test instance, '' for the user's own app. */
function system(label = '') {
  const keys = new Map<string, () => void>();
  const windows: FakeWindow[] = [];
  const seen = { taken: [] as string[], screens: 0, refuseWindow: 0 };
  const image = (name: string) => ({ isEmpty: () => false, toBitmap: () => Buffer.alloc(WIDTH * HEIGHT * 4, 200), toPNG: () => Buffer.from(name), getSize: () => ({ width: WIDTH, height: HEIGHT }), crop: () => image(name) });
  const displays = [1, 2].map((id) => ({ id, scaleFactor: 1, rotation: 0, size: { width: WIDTH, height: HEIGHT }, bounds: { x: (id - 1) * WIDTH, y: 0, width: WIDTH, height: HEIGHT } }));
  const electron = {
    app: { commandLine: { getSwitchValue: (name: string) => (name === 'aibox-label' ? label : ''), hasSwitch: () => false }, getAppPath: () => resolve('.') },
    BrowserWindow: class extends FakeWindow {
      constructor() {
        super();
        if (windows.length + 1 === seen.refuseWindow) throw new Error('no window');
        windows.push(this);
      }
    },
    globalShortcut: {
      register: (key: string, run: () => void) => (seen.taken.push(key), keys.set(key, run), true),
      unregister: (key: string) => void keys.delete(key),
    },
    desktopCapturer: {
      getSources: async () => {
        seen.screens++;
        return displays.map((d) => ({ id: `screen:${d.id}:0`, name: '', display_id: String(d.id), thumbnail: image(`screen ${d.id}`) }));
      },
    },
    nativeImage: { createFromBuffer: () => image('made-up') },
    screen: Object.assign(new EventEmitter(), { getAllDisplays: () => displays, getDisplayNearestPoint: () => displays[0], getCursorScreenPoint: () => ({ x: 0, y: 0 }) }),
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
  };
  return { electron, keys, windows, seen };
}

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ...process.env };
  for (const name of ['AI_BOX_STAND_IN', 'AI_BOX_REAL_AGENTS', 'WAYLAND_DISPLAY']) delete process.env[name];
  process.env.DISPLAY = ':0';
  // As in the project: the built files in dist/, the made-up picture beside it.
  dir = mkdtempSync(join(tmpdir(), 'hub-capture-'));
  mkdirSync(join(dir, 'scripts', 'ui-fixtures'), { recursive: true });
  cpSync('scripts/ui-fixtures/capture.png', join(dir, 'scripts', 'ui-fixtures', 'capture.png'));
});
afterEach(() => {
  process.env = env;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** capture.ts as that system runs it, with the app's window and what the shortcut gave it. */
async function started(sys: ReturnType<typeof system>) {
  const { build } = createRequire(resolve('package.json'))('esbuild') as typeof import('esbuild');
  const file = join(dir, 'dist', 'main.mjs');
  await build({
    entryPoints: ['src/main/capture.ts'],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'error',
    plugins: [
      {
        name: 'electron',
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'made-up' }));
          b.onLoad({ filter: /.*/, namespace: 'made-up' }, () => ({ contents: 'module.exports = globalThis.madeUpElectron;', loader: 'js' }));
        },
      },
    ],
  });
  (globalThis as unknown as { madeUpElectron: unknown }).madeUpElectron = sys.electron;
  const { ScreenCapture: Made } = (await import(pathToFileURL(file).href)) as { ScreenCapture: typeof ScreenCapture };
  const app = new FakeWindow();
  const given: unknown[] = [];
  return { app, given, capture: new Made({ window: () => app as never, taken: (r) => void given.push(r) }) };
}
const until = async (what: () => boolean) => {
  for (const end = Date.now() + 5_000; !what(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error('timed out');
};

test("the user's app takes the shortcut, and pictures the screens when it is pressed", async () => {
  const sys = system();
  const { capture, given } = await started(sys);
  capture.setShortcut(SHORTCUT);
  assert.deepEqual([...sys.keys.keys()], [SHORTCUT]);
  sys.keys.get(SHORTCUT)?.();
  await until(() => sys.windows.length === 2);
  sys.windows[0].webContents.ipc.emit('capture:screen');
  await until(() => given.length === 1);
  assert.equal(Buffer.from((given[0] as { picture: { bytes: Uint8Array } }).picture.bytes).toString(), 'screen 1');
  assert.equal(sys.keys.has('Escape'), false);
  capture.stop();
  assert.equal(sys.keys.size, 0);
});

test('a named test instance takes no key and reads no screen: the made-up picture, without coming forward', async () => {
  const sys = system('TEST');
  const { capture, app } = await started(sys);
  capture.setShortcut(SHORTCUT);
  assert.deepEqual(sys.seen.taken, []);
  assert.deepEqual(capture.state(), { supported: true, shortcut: SHORTCUT, registered: true });
  const result = await capture.pick();
  assert.equal(result.ok && Buffer.from(result.picture.bytes).toString(), 'made-up');
  assert.deepEqual([sys.seen.screens, sys.windows.length, app.shown], [0, 0, 0]);
});

test('a window that cannot open over the second screen ends the selection, the first one and its key with it', async () => {
  const sys = system();
  const { capture } = await started(sys);
  sys.seen.refuseWindow = 2;
  assert.deepEqual(await capture.pick(), { ok: false, error: 'failed' });
  assert.equal(sys.keys.has('Escape'), false);
  await until(() => sys.windows[0].gone);
  sys.seen.refuseWindow = 0;
  const again = capture.pick();
  await until(() => sys.windows.length === 3);
  sys.windows[2].webContents.ipc.emit('capture:cancel');
  assert.deepEqual(await again, { ok: false, error: 'cancelled' });
});

test('a screen painted once the selection is over does not show', async () => {
  const sys = system();
  const { capture } = await started(sys);
  const picked = capture.pick();
  await until(() => sys.windows.length === 2);
  const [first, second] = sys.windows;
  first.webContents.ipc.emit('capture:drawn');
  assert.equal(first.shown, 1);
  first.webContents.ipc.emit('capture:cancel');
  second.webContents.ipc.emit('capture:drawn');
  assert.deepEqual(await picked, { ok: false, error: 'cancelled' });
  assert.deepEqual([second.shown, second.visible], [0, false]);
});
