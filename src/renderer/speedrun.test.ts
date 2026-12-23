import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { privateDisplay } from '../../scripts/privateDisplay.mjs';
import { optionsOf, type ClosedDecision, type DecisionCard, type GivenAnswer } from '../shared/decisions';
import type { DecisionSubmitResult } from '../shared/types';
import { DecisionStore } from '../main/decisions';

// The questions one at a time, in the built app, isolated as `npm run ui` is. The hub's own queue holds A, B and C; most
// tests show the window another one. What "Send" gives the hub is read where it arrives: no master ever gets it.
// Waits are on facts, never on a delay.

const root = resolve('.');
const load = createRequire(join(root, 'package.json'));
const TIMEOUT_MS = 15_000;

let app: ElectronApplication;
let page: Page;
let dataDir = '';
let display: Awaited<ReturnType<typeof privateDisplay>> = null;

interface Queue {
  decisions: DecisionCard[];
  closedDecisions: ClosedDecision[];
}
interface Fake {
  /** Shown instead of the hub's own. */
  queue: Queue | null;
  sent: GivenAnswer[][];
  result: DecisionSubmitResult;
  /** An answer is held back until this is false: what a slow hub looks like. */
  held: boolean;
}

const card = (id: number, title: string, over: Partial<DecisionCard> = {}): DecisionCard => ({
  id, title, kind: 'question', source: 'master', ref: '', status: 'open', context: [], options: optionsOf([], 'Oui', 'Non'), recommended: 'yes', reason: 'Tout est vert.', links: [], items: [],
  risk: 'low', riskScore: 10, riskWhy: [], topic: '', topicTitle: '', repo: '', worker: '', createdAt: id, decidedAt: null, choice: '', reply: '', note: '', ...over,
});
const expired = (id: number, note: string): ClosedDecision => ({ id, status: 'expired', note, choice: '', reply: '' });
const A = card(1, 'Fusionner la recherche ?');
const B = card(2, 'Mettre en ligne les corrections ?', { options: optionsOf(['Toutes', 'Les deux visibles', 'Aucune'], '', ''), recommended: 'o1' });
const C = card(3, 'Effacer les anciens journaux ?', { riskWhy: ['irreversible'] });

async function launch(): Promise<void> {
  const { _electron } = load('playwright-core') as typeof import('playwright-core');
  const env = { ...process.env, AI_BOX_REBUILT: '1' } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: load('electron') as unknown as string, args: ['scripts/ui-entry.cjs', `--user-data-dir=${dataDir}`, ...(display?.args ?? [])], cwd: root, env: (display ? display.env(env) : env) as Record<string, string>, timeout: 60_000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(TIMEOUT_MS);
  await page.waitForSelector('.speedrun', { state: 'attached', timeout: 30_000 });
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const fake: Fake = { queue: null, sent: [], result: { ok: true }, held: false };
    (globalThis as unknown as { fake: Fake }).fake = fake;
    const win = BrowserWindow.getAllWindows()[0];
    win.setPosition(-4000, -4000);
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'hub:snapshot' ? [{ ...(args[0] as object), ...fake.queue }] : args));
    ipcMain.removeHandler('decisions:submit');
    ipcMain.handle('decisions:submit', async (_e, answers: GivenAnswer[]) => {
      fake.sent.push(answers);
      while (fake.held) await new Promise((r) => setTimeout(r, 10));
      return fake.result;
    });
    ipcMain.removeHandler('decisions:detail');
    ipcMain.handle('decisions:detail', () => ({ text: 'Le détail complet.', links: [] }));
  });
}

async function quit(): Promise<void> {
  const child = app?.process();
  await Promise.race([app?.close().catch(() => undefined), new Promise((r) => setTimeout(r, 5000))]);
  child?.kill('SIGKILL');
}

const fake = () => app.evaluate(() => (globalThis as unknown as { fake: Fake }).fake);
const hold = (patch: Partial<Fake>) => app.evaluate((_e, p) => void Object.assign((globalThis as unknown as { fake: Fake }).fake, p), patch);
const screen = () => page.locator('.sr-body').innerText();
const title = () => page.locator('.sr-question, .sr-title, .sr-empty-title').first().innerText();
const count = () => page.locator('.sr-count').innerText();
const lines = () => page.locator('.sr-row').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).innerText.replace(/\s*\n\s*/g, ' | ')));
const shows = (text: string) => page.waitForFunction((want) => document.querySelector<HTMLElement>('.sr-body')?.innerText.includes(want), text);

/** The hub's state changes: the window gets it as it would. */
async function queue(decisions: DecisionCard[], closedDecisions: ClosedDecision[] = []): Promise<void> {
  await hold({ queue: { decisions, closedDecisions } });
  await page.evaluate(() => (window as unknown as { hub: { ready(): void } }).hub.ready());
  const n = decisions.filter((c) => c.source !== 'permission').length;
  await page.waitForFunction((want) => (document.querySelector('.ph-count')?.textContent ?? '') === want, String(n));
}

/** Does it again until it took effect: right after the place changed, a key or a click is not an answer yet. */
async function until(done: () => Promise<boolean>, act: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!(await done())) {
    assert.ok(Date.now() < deadline, `no effect on: ${await screen()}`);
    await act();
  }
}
const press = (key: string, leadsTo: string) => until(async () => (await title()) === leadsTo, () => page.keyboard.press(key));
const openWords = () => until(() => page.evaluate(() => document.activeElement?.classList.contains('sr-reply-input') ?? false), () => page.keyboard.press('a'));
const sending = (act: () => Promise<unknown>) => until(async () => (await fake()).sent.length > 0, act);

/** A fresh start on this queue: no answer kept, the mode on. */
async function start(decisions: DecisionCard[]): Promise<void> {
  await queue([]);
  await page.evaluate(() => localStorage.removeItem('speedrunDrafts'));
  await page.reload();
  await page.waitForSelector('.speedrun', { state: 'attached' });
  await queue(decisions);
  await page.waitForSelector('.sr-question');
}

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'hub-test-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ onboarded: true, language: 'fr', masterRemote: false, speedrun: true }));
  const store = new DecisionStore(join(dataDir, 'context-memory.sqlite'));
  for (const { id, ...rest } of [A, B, C]) store.insert({ ...rest, detail: '', dedupe: `card-${id}` });
  store.close();
  display = await privateDisplay();
  await launch();
});
beforeEach(() => hold({ sent: [], result: { ok: true }, held: false }));
after(async () => {
  await quit();
  display?.stop();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

test('with the keys alone: one question at a time, nothing leaves before the recap, then one message', async () => {
  await start([A, B, C]);
  assert.deepEqual([await count(), await title()], ['1/3', A.title]);
  // Nothing else than the question and its three answers: neither the advice, nor the worker, nor the number.
  assert.doesNotMatch(await screen(), /vert|#1|Conseillé/);
  // Enter never says yes.
  await page.keyboard.press('Enter');
  assert.equal(await title(), A.title);
  await press('o', B.title);
  await openWords();
  await page.keyboard.type('non, on attend lundi');
  assert.equal(await title(), B.title, 'letters are typed, not answers');
  await press('Enter', C.title);
  await press('o', '3 réponses sur 3');
  assert.deepEqual((await fake()).sent, []);
  assert.deepEqual(await lines(), [`${A.title} | Oui`, `${B.title} | Autre | « non, on attend lundi »`, `${C.title} | définitif | Oui`]);
  await press('Enter', '3 réponses envoyées au maître');
  const { sent } = await fake();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].map((g) => [g.id, g.answer]), [[1, { kind: 'choose', option: 'yes' }], [2, { kind: 'reply', text: 'non, on attend lundi' }], [3, { kind: 'choose', option: 'yes' }]]);
  // The hub says it too: nothing is asked again.
  await queue([], [A, B, C].map((c) => ({ ...expired(c.id, ''), status: 'decided' })));
  assert.equal(await page.evaluate(() => localStorage.getItem('speedrunDrafts')), '{}');
});

test('a held key answers one question, not the whole queue', async () => {
  await start([A, B, C]);
  await press('ArrowRight', B.title);
  await press('ArrowLeft', A.title);
  await until(async () => (await title()) !== A.title, async () => {
    await page.keyboard.up('o');
    await page.keyboard.down('o');
  });
  for (let i = 0; i < 20; i++) await page.keyboard.down('o');
  await page.keyboard.up('o');
  assert.equal(await title(), B.title);
});

test('an answer is changed on the way back or in the recap, a question passed over stays out of the message', async () => {
  await start([A, B, C]);
  await press('n', B.title);
  await press('ArrowRight', C.title);
  await press('n', '2 réponses sur 3');
  assert.deepEqual(await lines(), [`${A.title} | Non`, `${B.title} | sans réponse`, `${C.title} | Non`]);
  // In place, with the mouse: the line opens, the third choice is one click away under "Autre".
  await page.click('.sr-row:nth-child(2) .sr-line');
  await until(async () => (await page.locator('.sr-rest').count()) > 0, () => page.click('.sr-row.on .sr-answer.other'));
  await page.click('.sr-rest button');
  await page.waitForFunction(() => document.querySelector('.sr-title')?.textContent === '3 réponses sur 3');
  // With the keys: up to the first line, yes.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('o');
  // "irreversible" is said only of an answer that goes ahead.
  assert.deepEqual((await lines()).map((l) => l.split(' | ')[1]), ['Oui', 'Autre', 'Non']);
  await press('ArrowLeft', C.title);
  await press('ArrowRight', '3 réponses sur 3');
  await queue([A, B, C, card(4, 'Une question de plus ?')]);
  assert.equal(await title(), '3 réponses sur 4', 'a new one goes last and moves nothing');
  await press('Enter', '3 réponses envoyées au maître');
  assert.deepEqual((await fake()).sent.map((s) => s.map((g) => g.id)), [[1, 2, 3]]);
  await press('Enter', 'Une question de plus ?');
});

test('a double click on Send sends once', async () => {
  await start([A]);
  await press('o', '1 réponse sur 1');
  await hold({ held: true });
  await sending(() => page.locator('.sr-primary').dblclick({ force: true }));
  await page.locator('.sr-primary').click({ force: true });
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.sr-primary').isDisabled(), true);
  await hold({ held: false });
  await shows('1 réponse envoyée au maître');
  assert.equal((await fake()).sent.length, 1);
});

test('what could not be sent is kept, and says so', async () => {
  await start([A, B]);
  await press('o', B.title);
  await press('n', '2 réponses sur 2');
  await hold({ result: { ok: false, error: 'failed', detail: 'Le maître ne tourne pas.' } });
  await sending(() => page.keyboard.press('Enter'));
  await shows('Rien n’est parti, tes réponses sont gardées. Le maître ne tourne pas.');
  assert.deepEqual(await lines(), [`${A.title} | Oui`, `${B.title} | Non | Aucune`]);
  await hold({ result: { ok: true }, sent: [] });
  await press('Enter', '2 réponses envoyées au maître');
  assert.equal((await fake()).sent.length, 1);
});

test('a question withdrawn under the eyes says so; its answer is shown in the recap, never sent', async () => {
  await start([A, B, C]);
  await press('o', B.title);
  await queue([A, C], [expired(2, 'Retirée par le maître : réglé.')]);
  await shows('Retirée par le maître : réglé.');
  assert.equal(await title(), B.title, 'no other question takes its place unasked');
  assert.equal(await page.locator('.sr-answer').count(), 0);
  await page.keyboard.press('o');
  await press('Enter', C.title);
  await press('o', '2 réponses sur 2');
  // The first one is asked again, otherwise: the answer given to the old words does not go to the new ones.
  const again = card(5, 'Fusionner la recherche demain ?');
  await queue([C, again], [expired(1, 'La question a changé.')]);
  assert.deepEqual(await lines(), [`${C.title} | définitif | Oui`, `${again.title} | sans réponse`, `${A.title} | retirée | La question a changé.`]);
  await press('Enter', '1 réponse envoyée au maître');
  assert.deepEqual((await fake()).sent.map((s) => s.map((g) => g.id)), [[3]]);
});

test('in the recap, the words typed over an answer replace it, and words taken out leave with it', async () => {
  await start([A, C]);
  await press('n', C.title);
  await press('o', '2 réponses sur 2');
  await page.keyboard.press('ArrowUp');
  await openWords();
  await page.keyboard.type('attends demain');
  // Not confirmed: "Send" shows them in the recap first, and nothing leaves on a line nobody read.
  await until(async () => (await screen()).includes('Rien n’est encore parti'), () => page.locator('.sr-primary').dblclick());
  assert.deepEqual([(await fake()).sent, await lines()], [[], [`${A.title} | Non`, `${C.title} | Autre | « attends demain »`]]);
  await sending(() => page.locator('.sr-primary').click());
  assert.deepEqual((await fake()).sent[0].map((g) => [g.id, g.answer]), [[1, { kind: 'choose', option: 'no' }], [3, { kind: 'reply', text: 'attends demain' }]]);

  // Words given up on, seen again by opening the field, do not replace the yes given since.
  await hold({ sent: [] });
  await start([C]);
  await openWords();
  await page.keyboard.type('attends lundi');
  await page.keyboard.press('Escape');
  await press('o', '1 réponse sur 1');
  await page.keyboard.press('ArrowUp');
  await openWords();
  assert.equal(await page.locator('.sr-reply-input').inputValue(), 'attends lundi');
  await sending(() => page.locator('.sr-primary').click());
  assert.deepEqual((await fake()).sent[0].map((g) => g.answer), [{ kind: 'choose', option: 'yes' }]);

  await hold({ sent: [] });
  await start([A, B]);
  await openWords();
  await page.keyboard.type('lundi');
  await press('Enter', B.title);
  await press('ArrowLeft', A.title);
  await openWords();
  await page.fill('.sr-reply-input', '');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await press('ArrowRight', 'Aucune réponse pour l’instant');
});

test('words being typed for a question that goes are given back, not lost', async () => {
  await start([A, B]);
  await openWords();
  await page.keyboard.type('une longue réponse');
  await queue([B], [expired(1, 'La question a changé.')]);
  await shows('une longue réponse');
  assert.equal(await title(), A.title);
  await press('ArrowRight', B.title);
  await press('o', '1 réponse sur 1');
  assert.deepEqual(await lines(), [`${B.title} | Oui | Toutes`, `${A.title} | retirée | La question a changé. | une longue réponse`]);
});

test('a question that comes by itself does not take the keyboard from someone writing', async () => {
  const open = card(8, 'Quel nom pour la page ?', { source: 'topic', recommended: '', reason: '' });
  await start([A]);
  await queue([]);
  await press('Enter', 'Rien à trancher');
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    field.id = 'beside';
    document.body.append(field);
    field.focus();
  });
  await queue([open]);
  await page.waitForSelector('.sr-reply-input');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'beside');
  await page.evaluate(() => document.getElementById('beside')?.remove());
  // Nobody writes: the field is there for the words.
  await start([open]);
  await page.waitForFunction(() => document.activeElement?.classList.contains('sr-reply-input'));
});

test('a permission request is never one of the questions', async () => {
  const permission = card(9, 'hub-x demande : Bash', { kind: 'permission', source: 'permission', worker: 'hub-x' });
  await start([A, permission]);
  assert.equal(await count(), '1/1');
  await shows('hub-x attend une autorisation');
  await press('o', '1 réponse sur 1');
  await press('Enter', '1 réponse envoyée au maître');
  assert.deepEqual((await fake()).sent.map((s) => s.map((g) => g.id)), [[1]]);
});

test('the detail opens on demand and closes; something to do is not asked as yes or no', async () => {
  const todo = card(7, 'Envoyer le message au transporteur', { source: 'topic', recommended: '', reason: '' });
  await start([A, todo]);
  assert.equal(await page.locator('.sr-detail').count(), 0);
  await page.keyboard.press('d');
  await shows('Le détail complet.');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.sr-detail').count(), 0);
  await press('o', todo.title);
  assert.deepEqual(await page.locator('.sr-answer .sr-label').allInnerTexts(), ['C’est fait', 'Autre']);
});

test('the app closed half way: the answers, and the words being typed, are there at the next start', async () => {
  await start([A, B, C]);
  await press('o', B.title);
  await openWords();
  await page.keyboard.type('à moitié');
  // The view closes and opens again: same question, same answers.
  await page.click('.ph-speedrun');
  await page.waitForSelector('.composer-input:visible');
  await page.click('.ph-speedrun');
  assert.equal(await title(), B.title);
  await quit();
  await launch();
  await page.waitForSelector('.sr-question');
  assert.deepEqual([await count(), await title()], ['2/3', B.title]);
  await page.keyboard.press('ArrowRight');
  await press('ArrowRight', '1 réponse sur 3');
  await press('ArrowLeft', C.title);
  await press('ArrowLeft', B.title);
  await openWords();
  assert.equal(await page.locator('.sr-reply-input').inputValue(), 'à moitié');
});
