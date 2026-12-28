import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { privateDisplay } from '../../scripts/privateDisplay.mjs';

// For the tests of the built app: an isolated instance as `npm run ui` starts one, with chosen answers to the window.

export interface TestApp {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  /** Answers an invoke channel with this value from now on. */
  answer(channel: string, value: unknown): Promise<void>;
  /** Keeps what the window sends or asks on these channels; an invoke gets `reply` back. */
  record(channel: string, reply?: unknown): Promise<void>;
  recorded(channel: string): Promise<unknown[][]>;
  /** Sends the window an event, as the hub does. */
  send(channel: string, ...args: unknown[]): Promise<void>;
  /** These keys replace the hub's own in every snapshot from now on, and one is sent. */
  snapshot(patch: Record<string, unknown>): Promise<void>;
  stop(): Promise<void>;
}

interface Global {
  calls: Record<string, unknown[][]>;
  patch: Record<string, unknown>;
}

/** `state`: the hub's own files, as `state.json`, written before the start. */
export async function startApp(config: Record<string, unknown> = {}, files: Record<string, string> = {}): Promise<TestApp> {
  const root = resolve('.');
  const load = createRequire(join(root, 'package.json'));
  const { _electron } = load('playwright-core') as typeof import('playwright-core');
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-test-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 3, onboarded: true, language: 'fr', masterRemote: false, ...config }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dataDir, name), text);
  const env = { ...process.env, AI_BOX_REBUILT: '1' } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const display = await privateDisplay();
  const app = await _electron.launch({ executablePath: load('electron') as unknown as string, args: ['scripts/ui-entry.cjs', `--user-data-dir=${dataDir}`, ...(display?.args ?? [])], cwd: root, env: (display ? display.env(env) : env) as Record<string, string>, timeout: 60_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await page.waitForSelector('.composer-input', { state: 'attached', timeout: 30_000 });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setPosition(-4000, -4000);
    const g = globalThis as unknown as Global;
    g.calls = {};
    g.patch = {};
    const contents = win.webContents;
    const send = contents.send.bind(contents);
    contents.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'hub:snapshot' ? [{ ...(args[0] as object), ...g.patch }] : args));
  });
  return {
    app,
    page,
    dataDir,
    answer: (channel, value) =>
      app.evaluate(({ ipcMain }, [name, v]) => {
        ipcMain.removeHandler(name as string);
        ipcMain.handle(name as string, () => v);
      }, [channel, value] as const),
    record: (channel, reply) =>
      app.evaluate(({ ipcMain }, [name, v]) => {
        const calls = ((globalThis as unknown as Global).calls[name as string] = [] as unknown[][]);
        ipcMain.removeHandler(name as string);
        ipcMain.removeAllListeners(name as string);
        ipcMain.handle(name as string, (_e, ...args) => {
          calls.push(args);
          return v;
        });
        ipcMain.on(name as string, (_e, ...args) => void calls.push(args));
      }, [channel, reply] as const),
    recorded: (channel) => app.evaluate((_e, name) => (globalThis as unknown as Global).calls[name] ?? [], channel),
    send: (channel, ...args) => app.evaluate(({ BrowserWindow }, [name, values]) => BrowserWindow.getAllWindows()[0].webContents.send(name as string, ...(values as unknown[])), [channel, args] as const),
    snapshot: async (patch) => {
      await app.evaluate((_e, p) => void Object.assign((globalThis as unknown as Global).patch, p), patch);
      await page.evaluate(() => (window as unknown as { hub: { ready(): void } }).hub.ready());
    },
    stop: async () => {
      const child = app.process();
      await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
      child?.kill('SIGKILL');
      display?.stop();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    },
  };
}
