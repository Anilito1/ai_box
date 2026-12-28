import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp, type TestApp } from './testApp';

// The ephemeral files window in the built app, isolated, with scans answered on demand.

let run: TestApp;

before(async () => {
  run = await startApp({ version: 3 });
});
after(() => run?.quit());

const report = (root: string, files: number) => ({
  root, name: root, scanId: root, scannedAt: Date.now(), durationMs: 1, files, bytes: 1000, entries: [], partial: '',
  totals: Object.fromEntries(['safe', 'likely', 'check', 'protected'].map((c) => [c, { count: 0, bytes: 0 }])),
  sources: { claude: 0, codex: 0, gemini: 0, activity: 0 },
});

test('another project picked during a scan can be scanned, and the first one is not left waiting', async () => {
  const { page, app } = run;
  await run.answer('purge:projects', ['/p/a', '/p/b'].map((root) => ({ root, name: root, source: 'repo' })));
  await run.answer('purge:suggest', []);
  await run.answer('purge:space', { skipped: 3 * 1024 ** 3, free: 9 * 1024 ** 3 });
  await app.evaluate(({ ipcMain }, reports) => {
    const g = globalThis as unknown as { release: Record<string, () => void> };
    g.release = {};
    ipcMain.removeHandler('purge:scan');
    ipcMain.handle('purge:scan', (_e, root: string) => new Promise((r) => (g.release[root] = () => r(reports[root]))));
  }, { '/p/a': report('/p/a', 111), '/p/b': report('/p/b', 222) } as Record<string, unknown>);
  const release = (root: string) => app.evaluate((_e, r) => (globalThis as unknown as { release: Record<string, () => void> }).release[r](), root);
  const pick = (root: string) => page.locator('#purge .setup-nav-item', { hasText: root }).click();
  const scan = page.locator('#purge .caps-head .btn.small');

  await page.locator('.ph-purge').click();
  await pick('/p/a');
  await scan.click();
  assert.ok(await scan.isDisabled());
  await pick('/p/b');
  assert.ok(await scan.isEnabled(), 'the other project has no scan running');
  assert.equal(await page.locator('#purge .caps-loading').count(), 0);
  await scan.click();
  await release('/p/a');
  await release('/p/b');
  await page.locator('#purge .purge-facts', { hasText: '222' }).waitFor();
  // What the scan left out, and the disk nearly full.
  await page.locator('#purge .purge-space.warn', { hasText: '9,0 Go' }).waitFor();
  assert.match(await page.locator('#purge .purge-space').first().innerText(), /3,0 Go/);
  await pick('/p/a');
  assert.ok(await scan.isEnabled(), 'its scan ended while it was off screen');
});
