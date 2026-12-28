import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { privateDisplay } from '../../scripts/privateDisplay.mjs';
import type { DecisionCard } from '../shared/decisions';
import type { Topic } from '../shared/topics';
import type { ChatItem, HubSnapshot } from '../shared/types';

// The built app for a test, isolated as `npm run ui` is: its own data, its own screen, stand-in agents. What the hub
// says to the window can be completed (`snapshot`) or said in its place (`items`).

const root = resolve('.');
const load = createRequire(join(root, 'package.json'));

export interface TestApp {
  app: ElectronApplication;
  page: Page;
  /** Merged into every snapshot from now on, and shown. */
  snapshot(patch: Partial<HubSnapshot>): Promise<void>;
  /** What the hub sends of a conversation: `reset`, all of it. */
  items(id: string, items: ChatItem[], reset?: boolean): Promise<void>;
  /** The hub takes items out of a conversation. */
  gone(id: string, ids: string[]): Promise<void>;
  quit(): Promise<void>;
}

export const topic = (id: string, title: string, over: Partial<Topic> = {}): Topic => ({ id, title, awaiting: false, question: '', workers: [], at: 1, ...over });

export async function startApp(config: Record<string, unknown> = {}): Promise<TestApp> {
  const { _electron } = load('playwright-core') as typeof import('playwright-core');
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-test-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ onboarded: true, language: 'fr', masterRemote: false, ...config }));
  const display = await privateDisplay();
  const env = { ...process.env, AI_BOX_REBUILT: '1' } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: load('electron') as unknown as string, args: ['scripts/ui-entry.cjs', `--user-data-dir=${dataDir}`, ...(display?.args ?? [])], cwd: root, env: (display ? display.env(env) : env) as Record<string, string>, timeout: 60_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await page.waitForSelector('.composer-input', { state: 'attached', timeout: 30_000 });
  // Seen: they would cover the window.
  await page.evaluate(() => (window as unknown as { hub: { releaseNotesSeen(): void } }).hub.releaseNotesSeen());
  await page.reload();
  await page.waitForSelector('.composer-input', { state: 'attached' });
  await app.evaluate(({ BrowserWindow }) => {
    const said = { patch: {} };
    (globalThis as unknown as { said: typeof said }).said = said;
    const win = BrowserWindow.getAllWindows()[0];
    win.setPosition(-4000, -4000);
    win.setContentSize(1300, 800);
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'hub:snapshot' ? [{ ...(args[0] as object), ...said.patch }] : args));
  });
  const say = async (channel: string, ...args: unknown[]) => {
    await app.evaluate(({ BrowserWindow }, [to, a]) => BrowserWindow.getAllWindows()[0].webContents.send(to, ...a), [channel, args] as [string, unknown[]]);
    // Its messages travel in order: once this answer is back, the page has them; two frames later they are drawn.
    await page.evaluate(async () => {
      await (window as unknown as { hub: { getSettings(): Promise<unknown> } }).hub.getSettings();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
  };
  return {
    app,
    page,
    async snapshot(patch) {
      await app.evaluate((_e, p) => void Object.assign((globalThis as unknown as { said: { patch: object } }).said.patch, p), patch as Record<string, unknown>);
      await page.evaluate(
        () =>
          new Promise<void>((shown) => {
            const { hub } = window as unknown as { hub: { onSnapshot(cb: () => void): void; ready(): void } };
            hub.onSnapshot(() => requestAnimationFrame(() => shown()));
            hub.ready();
          }),
      );
    },
    items: (id, items, reset = false) => say('hub:items', id, items, reset),
    gone: (id, ids) => say('hub:items-gone', id, ids),
    async quit() {
      const child = app.process();
      await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
      child.kill('SIGKILL');
      display?.stop();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** A question that waits for the user, yes or no unless `over` says otherwise. */
export const card = (id: number, title: string, over: Partial<DecisionCard> = {}): DecisionCard => ({
  id,
  kind: 'question',
  source: 'master',
  ref: '',
  title,
  context: [],
  options: [
    { id: 'yes', label: 'Oui', role: 'yes' },
    { id: 'no', label: 'Non', role: 'no' },
  ],
  recommended: 'yes',
  reason: '',
  links: [],
  items: [],
  topic: '',
  topicTitle: '',
  repo: '',
  worker: '',
  status: 'open',
  risk: 'low',
  riskScore: 0,
  riskWhy: [],
  createdAt: id,
  decidedAt: null,
  choice: '',
  reply: '',
  note: '',
  ...over,
});
