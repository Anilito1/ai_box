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

test('the agent\'s word is shown as plain text, and "delete all" asks first, then sends its own group only', async () => {
  const { page } = run;
  const entry = (id: number, rel: string, category: string) => ({ id, rel, size: 1024, mtime: Date.now(), category, signals: ['media'], block: null, sessions: [] });
  const entries = [entry(1, 'qc/capture.png', 'safe'), entry(11, 'out/a.bin', 'likely'), entry(12, 'out/b.bin', 'likely')];
  const mark = (verdict: string, reason: string) => ({ verdict, said: verdict, reason, caps: [], stale: false });
  const markup = '<img src=x onerror="document.title=\'run\'"> trials';
  const at = Date.now();
  await run.answer('purge:scan', { ...report('/p/b', 3), scanId: 'scan-1', entries });
  await run.answer('triage:view', {
    run: { state: 'done', worker: 'hub-tri-b', startedAt: at, endedAt: at, total: 2, judged: 2, skipped: 0, error: '' },
    marks: [mark('keep', 'the approved one'), mark('deletable', markup)],
    of: { 1: 0, 11: 1, 12: 1 },
  });
  await run.record('triage:trash', { trashed: 2, quarantined: 0, bytes: 2048, skipped: [], logId: '' });
  await run.record('purge:trash');
  await page.locator('#purge .setup-nav-item', { hasText: '/p/b' }).click();
  await page.locator('#purge .caps-head .btn.small:not(.purge-sort)').click();

  const folder = page.locator('#purge .purge-row.folder', { hasText: 'out/' });
  await folder.locator('.purge-verdict.deletable').waitFor();
  assert.equal(await folder.locator('.trees-why').innerText(), markup);
  assert.equal(await page.locator('#purge .purge-list img').count(), 0);
  assert.equal(await page.locator('#purge .purge-all').count(), 2, 'the group and its folder, not what is to keep');

  // From the keyboard, the button acts and the row under it stays as it is.
  await folder.locator('.purge-all').press('Enter');
  const foot = page.locator('#purge .setup-foot');
  assert.match(await foot.innerText(), /2 fichiers \(2,0 Ko\)/);
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await foot.locator('.btn.ghost').click();
  assert.match(await foot.innerText(), /1 fichier sélectionné/, 'what was ticked is as before');
  assert.deepEqual(await run.recorded('triage:trash'), []);

  await page.locator('#purge .purge-group .purge-all').click();
  await foot.locator('.btn.danger').click();
  await page.locator('#purge .btn.danger').waitFor({ state: 'detached' });
  assert.deepEqual(await run.recorded('triage:trash'), [['/p/b', 'scan-1', [11, 12]]]);
  assert.deepEqual(await run.recorded('purge:trash'), []);
});

test('a new scan takes back "delete all" and what it asked about: the same ids name other files in its report', async () => {
  const { page, app } = run;
  const entry = (id: number, rel: string) => ({ id, rel, size: 1024, mtime: Date.now(), category: 'likely', signals: ['media'], block: null, sessions: [] });
  const next = { ...report('/p/b', 1), scanId: 'scan-2', entries: [entry(11, 'kept/approved.bin')] };
  const all = page.locator('#purge .purge-all');
  const foot = page.locator('#purge .setup-foot');
  await all.first().click();
  await foot.locator('.btn.danger').waitFor();
  await app.evaluate(({ ipcMain }, r) => {
    ipcMain.removeHandler('purge:scan');
    ipcMain.handle('purge:scan', () => new Promise((done) => ((globalThis as unknown as { finish: () => void }).finish = () => done(r))));
  }, next as unknown);
  await page.locator('#purge .caps-head .btn.small:not(.purge-sort)').click();
  assert.deepEqual([await all.count(), await foot.locator('.btn.danger').count()], [0, 0], 'nothing to confirm while the files are listed again');
  await app.evaluate(() => (globalThis as unknown as { finish: () => void }).finish());
  await page.locator('#purge .purge-row.folder', { hasText: 'kept/' }).waitFor();
  assert.equal(await foot.locator('.btn.danger').count(), 0);
  assert.match(await foot.innerText(), /Rien de sélectionné/);
});

test('without Claude Code on the workers\' account, the buttons are greyed out and one line says why', async () => {
  const { page, app } = run;
  await run.answer('triage:view', { run: null, marks: [], of: {}, off: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('hub:triage', null)));
  await page.locator('#purge .purge-triage', { hasText: 'Claude Code' }).waitFor();
  assert.equal(await page.locator('#purge .purge-triage').count(), 1);
  const starts = page.locator('#purge [data-track^="purge.agent-start"]');
  assert.ok((await starts.count()) >= 3, 'the list, the group and the folder');
  assert.equal(await page.locator('#purge [data-track^="purge.agent-start"]:not([disabled])').count(), 0);
});
