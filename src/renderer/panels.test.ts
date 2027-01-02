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
  await page.keyboard.press('Escape');
});

test('an idea is noted by Enter, goes into a new conversation or the forum\'s form, and leaves the list once done', async () => {
  const { page } = run;
  const rows = page.locator('.ideas-row');
  const open = () => page.getByRole('button', { name: 'Idées' }).first().click();
  await run.answer('forum', { ok: true, state: { available: true, online: true, listing: { posts: [], admin: false }, listedAt: null, signedIn: false, moderator: false, secureStorage: true } });
  const entry = { id: 'a:b', label: 'B', hint: '', target: { kind: 'model', provider: 'a', model: 'b' }, efforts: [] };
  await run.answer('conversation:choices', { groups: [{ id: 'a', label: 'A', entries: [entry] }], folders: [], cwd: repo });
  await run.answer('conversation:new', { ok: true, id: 'made', name: 'made', cwd: repo, branch: '' });
  // From the forum, without leaving it; Escape closes the field only.
  await open();
  await page.locator('[data-track="ideas.quick-add"]').click();
  await page.locator('.ideas-quick .ideas-input:focus').waitFor();
  await page.keyboard.type('Trier les captures');
  await page.keyboard.press('Enter');
  await page.getByText('Idée notée').waitFor();
  assert.equal(await page.locator('.ideas-input:focus').inputValue(), '');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ideas-quick').count(), 0);
  await page.getByRole('tab', { name: 'Mes idées' }).click();
  await page.locator('.ideas-input:focus').waitFor();
  await page.keyboard.type('Une autre idée');
  await page.keyboard.press('Enter');
  await rows.nth(1).waitFor();
  assert.equal(await page.locator('.ideas-input:focus').inputValue(), '', 'ready for the next one');
  await page.locator('[data-track="ideas.delete"]').first().click();
  await page.locator('[data-track="ideas.delete-confirm"]').click();
  await rows.nth(1).waitFor({ state: 'detached' });

  // The window closed without a conversation: the idea is not launched.
  await page.locator('[data-track="ideas.launch"]').click();
  await page.locator('#conv-message').waitFor();
  assert.equal(await page.locator('#conv-message').inputValue(), 'Trier les captures');
  await page.keyboard.press('Escape');
  await page.locator('#conv-message').waitFor({ state: 'detached' });
  assert.equal(await rows.count(), 1, 'the notebook is still open');
  assert.equal(await page.locator('.ideas-row.st-launched').count(), 0);
  await page.locator('[data-track="ideas.launch"]').click();
  await page.locator('.conv-create').click();
  await rows.first().waitFor({ state: 'detached' });
  await open();
  await page.getByRole('tab', { name: 'Mes idées' }).click();
  await page.locator('.ideas-row.st-launched').waitFor();

  await page.locator('[data-track="ideas.publish"]').click();
  assert.equal(await page.locator('.forum-text').inputValue(), 'Trier les captures');
  await page.getByRole('tab', { name: 'Mes idées' }).click();
  await page.locator('[data-track="ideas.done"]').click();
  await page.locator('[data-track="ideas.show-done"]').waitFor();
  assert.equal(await rows.count(), 0);
  await page.keyboard.press('Escape');
});

test('an idea launched but not marked keeps the notebook open to say so', async () => {
  const { page } = run;
  const ideas = [{ id: 'i', text: 'Trier les captures', createdAt: 1, state: 'todo', source: 'user' }];
  await run.answer('ideas', { ok: true, ideas });
  await page.getByRole('button', { name: 'Idées' }).first().click();
  await page.getByRole('tab', { name: 'Mes idées' }).click();
  await page.locator('[data-track="ideas.launch"]').click();
  await page.locator('#conv-message').waitFor();
  await run.answer('ideas', { ok: false, error: 'write', ideas });
  await page.locator('.conv-create').click();
  await page.locator('.ideas-error', { hasText: 'La conversation est créée' }).waitFor();
  await run.answer('ideas', { ok: true, ideas });
  await page.keyboard.press('Escape');
});

test('a message the forum answers late leaves alone the idea opened in its form meanwhile', async () => {
  const { page } = run;
  const state = { available: true, online: true, listing: { posts: [], me: null, admin: false }, listedAt: null, signedIn: true, moderator: false, secureStorage: true };
  await run.app.evaluate(({ ipcMain }, s) => {
    ipcMain.removeHandler('forum');
    ipcMain.handle('forum', (_e, a: { type: string }) =>
      a.type === 'post' ? new Promise((done) => ((globalThis as unknown as { answerPost: () => void }).answerPost = () => done({ ok: true, state: s }))) : { ok: true, state: s },
    );
  }, state);
  await page.evaluate(() => localStorage.removeItem('forumDrafts'));
  await page.getByRole('button', { name: 'Idées' }).first().click();
  await page.locator('[data-focus="nav:compose"]').click();
  await page.locator('.forum-form .caps-chip').first().click();
  await page.locator('[data-focus="form-area"]').selectOption('ui');
  await page.locator('[data-focus="title"]').fill('Un thème plus clair');
  await page.locator('.forum-text').fill('Le fond gris fatigue les yeux en plein jour.');
  await page.locator('[data-focus="send"]').click();
  await page.getByRole('tab', { name: 'Mes idées' }).click();
  await page.locator('[data-track="ideas.publish"]').click();
  await run.app.evaluate(() => (globalThis as unknown as { answerPost: () => void }).answerPost());
  await page.getByText('Message publié').waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.forum-text').inputValue(), 'Trier les captures');
  assert.equal(await page.evaluate(() => localStorage.getItem('forumDrafts')), '[]', 'the message sent is no longer a draft');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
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
