import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { SpaceNotice } from '../shared/space';
import { startApp, type TestApp } from './testApp';

// The panels around the conversations (git, forum), in the built app.

let run: TestApp;
let repo = '';

before(async () => {
  repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'hub-panel-')));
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

test('the small buttons are clicked larger than drawn, and never in place of a neighbour', async () => {
  const wrong = await run.page.evaluate(() => {
    const said: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.scm-head .icon-btn, .scm-sync')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const at = (dx: number, dy: number) => el.contains(document.elementFromPoint(x + dx, y + dy));
      if (!at(0, -11) || !at(0, 11) || !at(r.width / 2 - 1, 0) || !at(1 - r.width / 2, 0)) said.push(`${el.className} ${el.title}`);
    }
    return said;
  });
  assert.deepEqual(wrong, []);
  assert.ok((await run.page.locator('.scm-head .icon-btn').count()) > 3);
});

test('the hub opens only files inside a checkout it watches', async () => {
  // The channel itself, without the window that names the file.
  const ask = (path: string, file: string) =>
    run.page.evaluate(([p, f]) => (window as unknown as { hub: { repoOpenFile(p: string, f: string, a: string): Promise<unknown> } }).hub.repoOpenFile(p, f, 'reveal').catch(() => 'refused'), [path, file]);
  await run.quit();
  run = await startApp({ version: 3, mainRepos: [repo] });
  // Refused until the hub has found the checkouts of its folders, which takes longer on a loaded machine.
  let answer = await ask(repo, '../../etc/hosts');
  for (const until = Date.now() + 15_000; answer === 'refused' && Date.now() < until; answer = await ask(repo, '../../etc/hosts')) await run.page.waitForTimeout(100);
  assert.deepEqual(answer, { ok: false, error: 'outside' });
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

test('a disk that is full takes the place of the card that said it was nearly full', async () => {
  const cards = async (notice: SpaceNotice) => {
    await run.send('hub:space', notice);
    await run.page.waitForTimeout(100);
    return run.page.locator('.space-toast').count();
  };
  const low: SpaceNotice = { kind: 'low', free: 2e9 };
  assert.equal(await cards(low), 1);
  assert.equal(await cards({ kind: 'unsaved', full: true }), 1);
  assert.equal(await cards(low), 1);
  assert.equal(await cards({ kind: 'unsaved', full: false }), 1, 'a folder that refuses is other news');
  assert.equal(await cards(low), 2);
  assert.equal(await cards({ kind: 'saved' }), 1);
});
