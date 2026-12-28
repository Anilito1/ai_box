import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ProviderBadge } from '../shared/types';
import { startApp, type TestApp } from './testApp';

// Settings, in the built app.

let run: TestApp;

const badge = (id: string, connected: boolean) => ({ id, label: id, connected, accountId: connected ? id : '', models: [], news: { models: [], cli: null, unseen: false }, favorites: [] }) as unknown as ProviderBadge;
const section = (name: string) => run.page.locator('.setup-nav-item', { hasText: name }).click();

before(async () => {
  const post = (id: string, name: string) => ({ id, name, description: name, folders: [process.cwd()], enabled: false });
  run = await startApp({ version: 3, team: [post('r-aaaaaaaa', 'chef'), post('r-bbbbbbbb', 'vitrine')], groups: [{ id: 'g-aaaaaaaa', name: 'boutique', lead: 'r-aaaaaaaa', members: ['r-bbbbbbbb'] }] });
  await run.snapshot({ providers: [badge('anthropic', true), badge('openai', false)] });
  await run.page.getByRole('button', { name: 'Réglages' }).first().click();
  await run.page.waitForSelector('#setup .setup-card');
});
after(() => run?.quit());

test('the client data rule can always be turned off; turning it on needs OpenAI, and the page says why', async () => {
  const toggle = run.page.locator('.setup-toggle', { hasText: 'Tenir les données clients' });
  const box = toggle.locator('input');
  await section('Sessions');
  assert.ok(await box.isChecked(), 'an existing install that never chose keeps it');
  assert.match(await toggle.innerText(), /OpenAI n'est pas connecté/);
  await box.uncheck();
  await run.page.locator('.setup-toggle', { hasText: "Connecte d'abord OpenAI" }).waitFor();
  assert.ok(await box.isDisabled(), 'turning it on again needs OpenAI');

  await run.snapshot({ providers: [badge('anthropic', true), badge('openai', true)] });
  await section('Sessions');
  assert.ok(await box.isEnabled());
  assert.ok(!(await box.isChecked()), 'the choice is kept');

  await run.snapshot({ providers: [badge('anthropic', true), badge('openai', false)] });
  await section('Sessions');
  assert.ok(await box.isDisabled());
  assert.ok(!(await box.isChecked()));
  assert.match(await toggle.innerText(), /Connecte d'abord OpenAI/);
});

test('a chosen background gives its tone to the light and dark parts of the page', async () => {
  // Read from the main process: the test driver sets the page's own colour scheme.
  const tone = () => run.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const until = async (want: string) => {
    for (let i = 0; i < 40 && (await tone()) !== want; i++) await run.page.waitForTimeout(50);
    assert.equal(await tone(), want);
  };
  await section('Général');
  const hex = run.page.getByLabel('Code hexadécimal');
  await hex.fill('#fdf6e3');
  await hex.press('Enter');
  await until('light');
  await hex.fill('#101820');
  await hex.press('Enter');
  await until('dark');
  await run.page.locator('.setup-bg .btn').click();
  await until('system');
});

test('a refused value says so under its field, or where the click that left it leads', async () => {
  const { page } = run;
  await section('Sessions');
  const sleep = page.locator('#life-sleep');
  await sleep.fill('999');
  await sleep.press('Tab');
  await page.getByText('Entre 1 et 240 minutes. Valeur précédente gardée.').waitFor();
  assert.equal(await sleep.inputValue(), '5');
  await sleep.fill('7');
  await sleep.press('Tab');
  await page.locator('.setup-refused').waitFor({ state: 'detached' });
  assert.equal(await sleep.inputValue(), '7');

  // The click on another setting is what leaves the field: the section is drawn again, the words stay.
  await sleep.fill('999');
  await page.locator('#setup .setup-toggle input:enabled').first().click();
  await page.locator('.setup-note.error', { hasText: 'Entre 1 et 240 minutes' }).waitFor();

  await section('Général');
  await page.getByLabel('Code hexadécimal').fill('zzz');
  await section('Repos');
  await page.locator('.setup-note.error', { hasText: 'Couleur non reconnue' }).waitFor();
  await section('Général');
  assert.equal(await page.locator('.setup-note.error').count(), 0);

  await page.getByLabel('Code hexadécimal').fill('zzz');
  await page.locator('.setup-foot .btn.primary').click();
  await page.locator('.setup-refused').waitFor();
  assert.ok(await page.locator('#setup .setup-card').isVisible(), 'the dialog stays to show it');
  await page.getByLabel('Code hexadécimal').fill('zzz');
  await page.getByLabel('Code hexadécimal').press('Tab');
  await page.locator('.setup-refused').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#setup').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Réglages' }).first().click();
});

test('a value the hub refuses is named; only the settings that wait for the next start say so', async () => {
  const { page } = run;
  assert.equal(await page.getByText('Au prochain lancement de chaque session.').count(), 0);
  await section('Sessions');
  assert.equal(await page.locator('.setup-foot').getByText('prochain').count(), 0);
  await page.locator('.setup-field', { hasText: 'Mode de permissions' }).getByText('Au prochain lancement de chaque session.').waitFor();
  const view = await page.evaluate(() => (window as unknown as { hub: { getSettings(): Promise<object> } }).hub.getSettings());
  await run.answer('settings:save', { ...view, ok: false, error: 'autonomy.minutes' });
  await page.locator('#worker-core-files, .setup-toggle input').first().click();
  await page.locator('.setup-note.error', { hasText: 'valeur précédente gardée : Intervalle.' }).waitFor();
  // A typed value the hub takes: the message of the refused one goes.
  await run.answer('settings:save', { ...view, ok: false, error: 'github.clientId' });
  await section('GitHub');
  const type = async (value: string) => {
    await page.locator('.setup-advanced summary').click();
    const id = page.locator('.setup-advanced input');
    await id.fill(value);
    await id.press('Tab');
  };
  await type('bad id');
  await page.locator('.setup-note.error', { hasText: 'Client ID' }).waitFor();
  await run.answer('settings:save', { ...view, ok: true });
  await type('Iv1.0123456789abcdef');
  await page.locator('.setup-note.error').waitFor({ state: 'detached' });
});

test('a group goes at the second click only', async () => {
  const { page } = run;
  const groups = () => page.evaluate(async () => (await (window as unknown as { hub: { getSettings(): Promise<{ settings: { groups: { name: string }[] } }> } }).hub.getSettings()).settings.groups.map((g) => g.name));
  await section('Équipe');
  const row = page.locator('.group-row', { hasText: 'boutique' });
  await row.getByRole('button', { name: 'Supprimer' }).click();
  await row.getByText('Supprimer le groupe boutique ? Ses postes restent.').waitFor();
  await row.getByRole('button', { name: 'Annuler' }).click();
  assert.deepEqual(await groups(), ['boutique']);
  await row.getByRole('button', { name: 'Supprimer' }).click();
  await row.locator('.btn.danger').click();
  await row.waitFor({ state: 'detached' });
  assert.deepEqual(await groups(), []);
});
