import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp, type TestApp } from './testApp';

// The first run and the hub's updates, in the built app.

let run: TestApp;

const view = (connected: boolean) => ['anthropic', 'openai', 'deepseek', 'gemini'].map((id) => ({ id, label: id, connected: connected && id === 'anthropic', method: connected && id === 'anthropic' ? 'cli' : '', methods: {}, ...(id === 'anthropic' ? { accounts: [] } : {}), cli: { found: true, version: '9.9.9', outdated: false } }));
const badge = (connected: boolean) => [{ id: 'anthropic', label: 'Anthropic', connected, accountId: connected ? 'default' : '', models: [], news: { models: [], cli: null, unseen: false }, favorites: [] }];
const foot = () => run.page.locator('.setup-foot .btn.primary');
const row = () => run.page.locator('[data-provider="anthropic"]');
const nav = (n: number) => run.page.locator('.setup-nav-item').nth(n);

before(async () => {
  // Without a version, a config is read as an early one, whose user has been through the first run.
  run = await startApp({ version: 3, onboarded: false });
  await run.answer('providers:state', view(false));
  await run.snapshot({ providers: badge(false) });
  await run.record('setup:finish');
  await run.page.waitForSelector('#setup .setup-card');
});
after(() => run?.quit());

test('three screens; a first run left at a step that is gone starts over', async () => {
  const steps = () => run.page.locator('.setup-nav-item').allInnerTexts();
  assert.deepEqual((await steps()).map((s) => s.replace(/\s+/g, ' ')), ['1 Général', '2 Fournisseurs', '3 Espace de travail']);
  await run.page.evaluate(() => {
    localStorage.setItem('setupStep', 'repos');
    sessionStorage.setItem('setupResume', JSON.stringify({ mode: 'onboarding', section: 'repos' }));
  });
  await run.page.reload();
  await run.page.waitForSelector('#setup .setup-card');
  assert.match(await run.page.locator('.setup-nav-item.active').innerText(), /Général/);
  await run.snapshot({ providers: badge(false) });
});

test('without an account, "Start" leads to the accounts with "Start anyway" at hand', async () => {
  await run.page.locator('.setup-nav-item').last().click();
  await foot().click();
  await run.page.waitForSelector('.setup-note.error');
  assert.equal(await foot().textContent(), 'Lancer quand même');
  assert.equal((await run.recorded('setup:finish')).length, 0);
  // Connected meanwhile: nothing is wrong any more.
  await run.snapshot({ providers: badge(true) });
  await run.page.waitForSelector('.setup-note.error', { state: 'detached' });
  assert.equal(await foot().textContent(), 'Lancer le maître');
  await run.snapshot({ providers: badge(false) });
});

test('a sign-in that ended on another step shows on the way back', async () => {
  await nav(0).click();
  await nav(1).click();
  await row().getByText('Non connecté').waitFor();
  await nav(0).click();
  await run.answer('providers:state', view(true));
  await nav(1).click();
  await row().getByText('Déconnecter').waitFor();
});

test('a sign-in longer than five minutes: read once more, then offered again', async () => {
  await run.answer('providers:state', view(false));
  await run.answer('providers:login', true);
  await nav(0).click();
  await nav(1).click();
  const connect = row().getByText('Se connecter');
  await connect.click();
  await row().getByText('Annuler').waitFor();
  const later = (ms: number) => run.page.evaluate((by) => {
    const real = Date.now;
    Date.now = () => real.call(Date) + by;
  }, ms);
  await later(6 * 60_000);
  await connect.waitFor();
  // Signed in at last, after the wait: the last read sees it.
  await connect.click();
  await row().getByText('Annuler').waitFor();
  await run.answer('providers:state', view(true));
  await later(6 * 60_000);
  await row().getByText('Déconnecter').waitFor();
  await later(-12 * 60_000);
});

test('the text fields of the settings are drawn by the app, not by the browser', async () => {
  const style = await run.page.evaluate(() => {
    const read = (cls: string) => {
      const el = document.body.appendChild(Object.assign(document.createElement('input'), { className: cls }));
      const { minHeight, paddingLeft, borderTopWidth } = getComputedStyle(el);
      el.remove();
      return { minHeight, paddingLeft, borderTopWidth };
    };
    return [read('setup-input'), read('setup-select'), read('setup-textarea')];
  });
  for (const s of style) assert.deepEqual({ ...s, paddingLeft: Number.parseFloat(s.paddingLeft) > 6, minHeight: Number.parseFloat(s.minHeight) >= 28 }, { minHeight: true, paddingLeft: true, borderTopWidth: '1px' });
});

const update = { kind: 'available', mode: 'ask', checking: false, checkedAt: 1, offline: false, target: 'e4f5a6b', offer: null, block: null, branch: 'main', files: [], progress: null, confirm: 2, waiting: false, countdown: null as number | null, held: '', last: null, problem: '', detail: '', atWork: 2 };

test('an update that waits for the sessions leaves the app usable, and Escape does not drop it', async () => {
  const { page } = run;
  await page.evaluate(() => ((document.querySelector('#setup') as HTMLElement).hidden = true));
  await run.record('update:install', { ...update, confirm: 0, waiting: true });
  await run.record('update:answer');
  await run.send('hub:update', update);
  await page.locator('.update-chip').click();
  await page.locator('.update-modal').getByText('Mettre à jour quand elles auront fini').click();
  await page.waitForSelector('.notes-overlay', { state: 'detached' });
  assert.ok(await page.evaluate(() => document.activeElement?.matches('#pane-master textarea')), 'back in the conversation');
  await page.locator('.update-chip').click();
  await page.locator('.update-card').getByText('dès que les sessions auront fini').waitFor();
  assert.equal(await page.locator('.notes-overlay').count(), 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.update-card', { state: 'hidden' });
  // The restart it leads to counts down on the badge too.
  await page.locator('.update-chip').click();
  await run.send('hub:update', { ...update, confirm: 0, waiting: true, countdown: Date.now() + 60_000 });
  await page.locator('.update-chip').getByText(/s$/).waitFor();
  assert.equal(await page.locator('.notes-overlay').count(), 0);
  await page.keyboard.press('Escape');
  assert.deepEqual(await run.recorded('update:install'), [['when-quiet']]);
  assert.deepEqual(await run.recorded('update:answer'), []);
  await page.locator('.update-chip').click();
  await page.locator('.update-card').getByText('Annuler').click();
  assert.deepEqual((await run.recorded('update:install')).at(-1), ['cancel']);
});

test('an unsent message holds a restart back for now, and the update says so', async () => {
  const { page } = run;
  await run.record('update:answer');
  const input = page.locator('#pane-master .composer-input');
  await input.fill('à finir');
  await run.send('hub:update', { ...update, mode: 'auto', confirm: 0, countdown: Date.now() + 300 });
  await page.waitForTimeout(700);
  assert.deepEqual(await run.recorded('update:answer'), [['draft']]);
  await run.send('hub:update', { ...update, mode: 'auto', confirm: 0, held: 'draft' });
  if (!(await page.locator('.update-modal').count())) await page.locator('.update-chip').click();
  await page.locator('.update-modal').getByText('un message n’est pas envoyé').waitFor();
  await page.keyboard.press('Escape');
  await input.fill('');
  await run.send('hub:update', { ...update, mode: 'auto', confirm: 0, countdown: Date.now() + 301 });
  await page.waitForTimeout(700);
  assert.deepEqual((await run.recorded('update:answer')).at(-1), ['go']);
});
