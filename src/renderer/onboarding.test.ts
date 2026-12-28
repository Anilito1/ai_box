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
