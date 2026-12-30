import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import type { RemotePhones, RemoteRefusal, SessionView } from '../shared/types';
import { startApp, type TestApp } from './testApp';

// The master on ChatGPT reached from a phone, as its user meets it: the question, the code, the phones, the refusals.

let ui: TestApp;
const base = (JSON.parse(readFileSync('scripts/ui-fixtures/remote-chatgpt.json', 'utf8')) as { sessions: SessionView[] }).sessions[0];
const phones: RemotePhones = { list: [], unread: false, computer: 'Demo computer', code: '', until: 0, pairing: '' };
const show = (over: Partial<SessionView>) => ui.snapshot({ sessions: [{ ...base, ...over }] });
const on = (over: Partial<RemotePhones>) => show({ remote: { ...base.remote!, phones: { ...phones, ...over } } });
const CHIP = '#pane-master .cbtn-remote';
const PANEL = '#pane-master .remote-panel';
const text = (sel: string) => ui.page.locator(sel).innerText();
const button = (name: string) => ui.page.locator(PANEL).getByRole('button', { name, exact: true });

before(async () => {
  ui = await startApp();
  await ui.record('session:remote');
  await ui.record('session:phones');
  await ui.record('accounts:login', true);
});
after(() => ui.quit());

test('off: the question says it is a trial and what the phone will see, before anything is asked of ChatGPT', async () => {
  await show({ remote: null });
  await ui.page.click(CHIP);
  const asked = await text('#pane-master .composer');
  assert.match(asked, /À l’essai/);
  assert.match(asked, /toutes les conversations ChatGPT de l’AI Box/);
  assert.match(asked, /Tout autoriser/);
  assert.deepEqual(await ui.recorded('session:remote'), []);
  await ui.page.getByRole('button', { name: 'Activer', exact: true }).click();
  assert.deepEqual(await ui.recorded('session:remote'), [['master', true]]);
});

test('turned on: the panel opens by itself, with the code and the steps on the phone', async () => {
  await on({ code: 'ABCD-EFGH', until: Date.now() + 600_000 });
  assert.equal(await text('.remote-code'), 'ABCD-EFGH');
  assert.equal(await ui.page.locator('.remote-steps li').count(), 4);
});

test('the phone used the code: said, with the name to look for there', async () => {
  await on({ list: [{ id: 'p1', name: 'Test phone', seen: 0 }], pairing: 'paired' });
  assert.match(await text(PANEL), /Ton téléphone est connecté\. Dans l’app ChatGPT, ouvre « Demo computer »/);
  assert.equal(await ui.page.locator('.remote-code').count(), 0);
});

test('a phone is removed at the second click only', async () => {
  const focused = () => ui.page.evaluate(() => document.activeElement?.textContent);
  await button('Retirer').press('Enter');
  assert.equal(await focused(), 'Confirmer le retrait', 'the keyboard stays on the question');
  await ui.page.keyboard.press('Escape');
  assert.equal(await ui.page.locator(PANEL).isVisible(), false);
  await ui.page.click(CHIP);
  await button('Retirer').click();
  assert.equal((await ui.recorded('session:phones')).filter((c) => c[1] === 'remove').length, 0, 'opened again, it asks again');
  await button('Confirmer le retrait').click();
  assert.deepEqual((await ui.recorded('session:phones')).at(-1), ['master', 'remove', 'p1']);
});

test('the button shows and hides the panel, which reads the phones again; only Arrêter turns it off', async () => {
  await ui.page.click(CHIP);
  assert.equal(await ui.page.locator(PANEL).isVisible(), false);
  const before = (await ui.recorded('session:phones')).length;
  await ui.page.click(CHIP);
  assert.equal(await ui.page.locator(PANEL).isVisible(), true);
  assert.deepEqual((await ui.recorded('session:phones')).slice(before), [['master', 'read', '']]);
  assert.equal((await ui.recorded('session:remote')).length, 1);
  await button('Arrêter').click();
  assert.deepEqual((await ui.recorded('session:remote')).at(-1), ['master', false]);
});

test('two-step sign-in missing: why, the steps, and the buttons that do them', async () => {
  await show({ remote: null, remoteRefused: { why: 'mfa', detail: 'HTTP 403 Forbidden' } });
  assert.match(await text(PANEL), /ChatGPT demande la double authentification/);
  assert.equal(await ui.page.locator(`${PANEL} pre`).isVisible(), false, 'the technical words are folded');
  await button('Se reconnecter').click();
  assert.deepEqual(await ui.recorded('accounts:login'), [[base.account]]);
  await button('Réessayer').click();
  assert.deepEqual((await ui.recorded('session:remote')).at(-1), ['master', true]);
});

test('every refusal has its sentence and its steps', async () => {
  const all: RemoteRefusal[] = ['mfa', 'signIn', 'workspace', 'plan', 'elsewhere', 'version', 'network', 'other'];
  const seen = new Set<string>();
  for (const why of all) {
    await show({ remote: null, remoteRefused: { why, detail: '' } });
    const said = await text(`${PANEL} .remote-lead`);
    assert.doesNotMatch(said, /remote\.refused/, why);
    seen.add(said);
    assert.ok((await ui.page.locator('.remote-steps li').count()) >= 2, why);
    await button('Réessayer').waitFor();
  }
  assert.equal(seen.size, all.length);
});

test('a message written on the phone says where it comes from', async () => {
  await on({});
  await ui.items('master', [{ kind: 'user', id: 'remote-u1', text: 'Où en est l’équipe ?', images: [], remote: true, at: 1 } as never], true);
  assert.match(await text('#pane-master .msg-user'), /Depuis l’app ChatGPT/);
});

test('kept reachable: the question comes into sight before anything is saved, and the choice stays in sight after it', async () => {
  const view = await ui.page.evaluate(() => (window as unknown as { hub: { getSettings(): Promise<{ settings: object }> } }).hub.getSettings());
  const account = { id: 'a-cdx00001', kind: 'codex', name: 'ChatGPT', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: true };
  const kept = (on: boolean) => ({ ...view, ok: true, settings: { ...view.settings, accounts: [account], masterAccount: account.id, masterRemote: on, masterRemoteChatgpt: on } });
  await ui.answer('settings:get', kept(false));
  await ui.record('settings:save', kept(true));
  await ui.page.evaluate(() => window.dispatchEvent(new CustomEvent('hub:open-settings', { detail: 'general' })));
  await ui.page.locator('.setup-nav').getByText('Sessions', { exact: true }).click();
  const toggle = ui.page.locator('.setup-toggle', { hasText: 'joignable' });
  const inSight = (sel: string) => ui.page.evaluate((s) => {
    const [box, view] = [document.querySelector(s)!, document.querySelector('.setup-content')!].map((el) => el.getBoundingClientRect());
    return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
  }, sel);
  await toggle.locator('input').click();
  await ui.page.locator('.setup-confirm').waitFor();
  assert.equal(await inSight('.setup-confirm'), true);
  assert.equal(await ui.page.evaluate(() => document.activeElement?.textContent), 'Annuler');
  assert.deepEqual(await ui.recorded('settings:save'), []);
  await ui.page.locator('.setup-confirm').getByRole('button', { name: 'J’ai compris, activer', exact: true }).click();
  await ui.page.locator('.setup-confirm').waitFor({ state: 'detached' });
  assert.deepEqual(await ui.recorded('settings:save'), [[{ masterRemote: true, masterRemoteChatgpt: true }]]);
  assert.equal(await toggle.locator('input').isChecked(), true);
  assert.equal(await toggle.evaluate((el) => el.getBoundingClientRect().bottom <= document.querySelector('.setup-content')!.getBoundingClientRect().bottom), true);
});
