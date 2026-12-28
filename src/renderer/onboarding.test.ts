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
  run = await startApp({ onboarded: false });
  await run.answer('providers:state', view(false));
  await run.snapshot({ providers: badge(false) });
  await run.record('setup:finish');
  await run.page.waitForSelector('.setup-card');
});
after(() => run?.quit());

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
