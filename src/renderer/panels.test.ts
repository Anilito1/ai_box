import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startApp, type TestApp } from './testApp';

// The panels around the conversations (git, forum), in the built app.

let run: TestApp;
let repo = '';

before(async () => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'hub-panel-')));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'ignore' });
  git('init', '-b', 'main');
  for (const name of ['notes.md', 'gone.txt']) writeFileSync(join(repo, name), 'a\n');
  git('add', '-A');
  git('commit', '-m', 'first');
  writeFileSync(join(repo, 'notes.md'), 'b\n');
  writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\necho hello\n');
  rmSync(join(repo, 'gone.txt'));
  run = await startApp({ version: 3, mainRepos: [repo] });
  await run.app.evaluate(({ shell }) => {
    const calls: string[][] = [];
    (globalThis as unknown as { opened: string[][] }).opened = calls;
    shell.openPath = async (path) => (calls.push(['open', path]), '');
    shell.showItemInFolder = (path) => void calls.push(['reveal', path]);
  });
});
after(async () => {
  await run?.quit();
  rmSync(repo, { recursive: true, force: true });
});

test('a changed file opens from the git panel, by the keyboard too; a script says what it is first', async () => {
  const { page } = run;
  const opened = () => run.app.evaluate(() => (globalThis as unknown as { opened: string[][] }).opened);
  await page.evaluate(() => localStorage.setItem('scmCollapsed', '0'));
  await page.reload();
  const file = (name: string) => page.locator('.scm-file', { hasText: name }).locator('.scm-file-label');
  await file('notes.md').click();
  await file('notes.md').click({ modifiers: ['Alt'] });
  await file('notes.md').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert.deepEqual(await opened(), [['open', join(repo, 'notes.md')], ['reveal', join(repo, 'notes.md')], ['open', join(repo, 'notes.md')]]);
  assert.equal(await file('gone.txt').evaluate((el) => el.tagName), 'SPAN', 'a deleted file has nothing to open');

  await file('run.sh').click();
  await page.locator('.file-card .file-preview', { hasText: 'echo hello' }).waitFor();
  assert.equal((await opened()).length, 3);
  await page.keyboard.press('Escape');

  // Gone since the list was read: said in the panel.
  await run.answer('repo:open-file', { ok: false, error: 'missing' });
  await file('notes.md').click();
  await page.locator('.scm-alert-box', { hasText: 'n’existe plus' }).waitFor();
});

test('one row of the git menu leads to the branches: change, or create one by its name', async () => {
  const { page } = run;
  await page.getByRole('button', { name: /^(More actions|Plus d.actions)/ }).first().click();
  const rows = page.locator('.menu-row', { hasText: /branch/i }).filter({ hasNotText: /publi/i });
  assert.equal(await rows.count(), 1);
  await rows.click();
  await page.locator('.scm-branch-input').fill('essai');
  await page.locator('.scm-branch-list button', { hasText: 'essai' }).waitFor();
  await page.keyboard.press('Escape');
});

test('the hub opens only files inside a checkout it watches', async () => {
  // The channel itself, without the window that names the file.
  const ask = (path: string, file: string) =>
    run.page.evaluate(([p, f]) => (window as unknown as { hub: { repoOpenFile(p: string, f: string, a: string): Promise<unknown> } }).hub.repoOpenFile(p, f, 'reveal').catch(() => 'refused'), [path, file]);
  await run.quit();
  run = await startApp({ version: 3, mainRepos: [repo] });
  await run.page.waitForTimeout(1500);
  assert.deepEqual(await ask(repo, '../../etc/hosts'), { ok: false, error: 'outside' });
  assert.equal(await ask('/etc', 'hosts'), 'refused');
});

test('a forum that answers with an error says so, with a way to try again', async () => {
  const { page } = run;
  const state = { available: true, online: true, listing: null, listedAt: null, signedIn: false, moderator: false, secureStorage: true };
  await run.answer('forum', { ok: false, error: 'unavailable', state });
  await page.getByRole('button', { name: 'Idées' }).first().click();
  await page.getByText('Le forum est indisponible pour l’instant.').waitFor();
  assert.equal(await page.locator('.caps-loading').count(), 0);
  await run.answer('forum', { ok: true, state: { ...state, listing: { posts: [], admin: false } } });
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await page.locator('.forum-list .caps-empty').waitFor();
});
