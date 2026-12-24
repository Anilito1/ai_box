import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { ElectronApplication, Page } from 'playwright-core';
import { privateDisplay } from '../../scripts/privateDisplay.mjs';
import { DECISION_LIMITS, optionsOf, type ClosedDecision, type DecisionCard, type GivenAnswer } from '../shared/decisions';
import type { DecisionSubmitResult } from '../shared/types';
import { DecisionStore } from '../main/decisions';

// The table of questions, in the built app, isolated as `npm run ui` is. The hub's own queue holds A, B and C; most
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
  /** How many times the window ended a speech. */
  stops: number;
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
    const fake: Fake = { queue: null, sent: [], result: { ok: true }, held: false, stops: 0 };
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
    const says = { 'dictation:support': { available: true, installed: true, streaming: true }, 'dictation:permission': { ok: true, error: '' }, 'dictation:start': { ok: true, error: '' } };
    for (const [channel, answer] of Object.entries(says)) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => answer);
    }
    ipcMain.removeAllListeners('dictation:stop');
    ipcMain.on('dictation:stop', () => fake.stops++);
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
/** Where the keys are: a question, the button that sends, or what is said when there is none. */
const here = () =>
  page.evaluate(() => {
    const text = (sel: string) => document.querySelector<HTMLElement>(sel)?.innerText;
    return text('.sr-row.on .sr-question') ?? (document.querySelector('.sr-primary.on') ? 'SEND' : (text('.sr-empty-title') ?? ''));
  });
const status = () => page.locator('.sr-count').innerText();
/** A line a row: the question, what is answered (or what became of it), the user's words. */
const table = () =>
  page.locator('.sr-row').evaluateAll((rows) =>
    rows.map((r) =>
      ['.sr-question', '.sr-tag:not(.final)', '.sr-note', '.sr-answer[aria-pressed="true"] .sr-label', '.sr-tag.final', '.sr-mine', '.sr-main .sr-kept']
        .flatMap((sel) => [...r.querySelectorAll<HTMLElement>(sel)].filter((el) => !el.closest('.sr-detail')).map((el) => el.innerText))
        .join(' | '),
    ),
  );
const shows = (text: string) => page.waitForFunction((want) => document.querySelector<HTMLElement>('.sr-body')?.innerText.includes(want), text);
const row = (c: DecisionCard) => page.locator('.sr-row', { hasText: c.title });
const pick = (c: DecisionCard, label: string) => row(c).locator('.sr-answer', { has: page.locator(`.sr-label:text-is("${label}")`) }).click();
const send = '.sr-primary';
const answers = async () => (await fake()).sent.map((s) => s.map((g) => [g.id, g.answer.kind === 'reply' ? g.answer.text : g.answer.option]));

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
const press = (key: string, leadsTo: string) => until(async () => (await here()) === leadsTo, () => page.keyboard.press(key));
const writing = () => page.evaluate(() => document.activeElement?.classList.contains('sr-reply-input') ?? false);
const openWords = () => until(writing, () => page.keyboard.press('a'));
const sending = (act: () => Promise<unknown>) => until(async () => (await fake()).sent.length > 0, act);

/** A fresh start on this queue: no answer kept, the mode on. */
async function start(decisions: DecisionCard[]): Promise<void> {
  await queue([]);
  await page.evaluate(() => localStorage.removeItem('speedrunDrafts'));
  await page.reload();
  await page.waitForSelector('.speedrun', { state: 'attached' });
  await queue(decisions);
  await page.waitForFunction((n) => document.querySelectorAll('.sr-row').length === n, decisions.filter((c) => c.source !== 'permission').length);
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
beforeEach(() => hold({ sent: [], result: { ok: true }, held: false, stops: 0 }));
after(async () => {
  await quit();
  display?.stop();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

test('every question is there at once with its answers; with the keys alone, nothing leaves before Send, then one message', async () => {
  await start([A, B, C]);
  assert.deepEqual(await table(), [A.title, B.title, C.title]);
  assert.deepEqual(await page.locator('.sr-row').evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('.sr-answer .sr-label')].map((l) => l.textContent))), [
    ['Oui', 'Non', 'Autre'],
    ['Oui', 'Non', 'Les deux visibles', 'Autre'],
    ['Oui', 'Non', 'Autre'],
  ]);
  assert.deepEqual(await page.locator('.sr-advice').allInnerTexts(), ['Conseillé : Oui', 'Conseillé : Toutes', 'Conseillé : Oui']);
  // Enter never says yes, and there is nothing to send yet.
  await page.keyboard.press('Enter');
  assert.deepEqual([await here(), await status()], [A.title, 'Aucune réponse pour l’instant']);
  await page.keyboard.press('o');
  assert.deepEqual([await here(), await status()], [B.title, '1 réponse sur 3']);
  await openWords();
  await page.keyboard.type('non, on attend lundi');
  await page.keyboard.press('Enter');
  assert.equal(await here(), C.title);
  await page.keyboard.press('n');
  assert.deepEqual([await here(), await status()], ['SEND', '3 réponses sur 3']);
  // Up, to change one: it shows at once.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('n');
  assert.deepEqual(await table(), [`${A.title} | Non`, `${B.title} | Autre | « non, on attend lundi »`, `${C.title} | Non`]);
  assert.deepEqual((await fake()).sent, []);
  await press('Enter', '3 réponses envoyées au maître');
  assert.deepEqual(await answers(), [[[1, 'no'], [2, 'non, on attend lundi'], [3, 'no']]]);
  // The hub says it too: nothing is asked again.
  await queue([], [A, B, C].map((c) => ({ ...expired(c.id, ''), status: 'decided' })));
  assert.equal(await page.evaluate(() => localStorage.getItem('speedrunDrafts')), '{}');
});

test('a held key answers one question; two quick ones answer two', async () => {
  await start([A, B, C]);
  for (let i = 0; i < 20; i++) await page.keyboard.down('o');
  await page.keyboard.up('o');
  assert.deepEqual([await here(), await status()], [B.title, '1 réponse sur 3']);
  await page.keyboard.press('o');
  await page.keyboard.press('n');
  assert.deepEqual(await table(), [`${A.title} | Oui`, `${B.title} | Oui`, `${C.title} | Non`]);
});

test('with the mouse: answers in any order, changed by a click; what has none stays open', async () => {
  const D = card(4, 'Une question de plus ?');
  await start([A, B, C, D]);
  await pick(C, 'Non');
  assert.equal(await here(), C.title, 'the row clicked keeps the keys');
  await pick(B, 'Les deux visibles');
  await pick(A, 'Oui');
  assert.deepEqual(await table(), [`${A.title} | Oui`, `${B.title} | Les deux visibles`, `${C.title} | Non`, D.title]);
  await pick(A, 'Non');
  await until(async () => (await table())[0] === `${A.title} | Non`, () => pick(A, 'Non'));
  assert.equal(await status(), '3 réponses sur 4');
  await sending(() => page.click(send));
  assert.deepEqual(await answers(), [[[1, 'no'], [2, 'o2'], [3, 'no']]]);
  await shows('3 réponses envoyées au maître');
  assert.deepEqual([await table(), await here()], [[D.title], D.title]);
});

test('a yes that cannot be undone is named and confirmed before anything leaves', async () => {
  await start([A, C]);
  await pick(C, 'Oui');
  await pick(A, 'Oui');
  assert.deepEqual(await table(), [`${A.title} | Oui`, `${C.title} | Oui | définitif`]);
  const asked = async () => (await page.locator('.sr-confirm-title').allInnerTexts()).join();
  // A double click asks, and does not confirm.
  await until(async () => (await asked()) !== '', () => page.locator(send).dblclick());
  assert.deepEqual([await asked(), await page.locator(send).innerText().then((x) => x.split('\n')[0]), (await fake()).sent], [C.title, 'Confirmer et envoyer', []]);
  await page.keyboard.press('Escape');
  assert.equal(await asked(), '');
  // Asked again after a change: what was to be confirmed is not what was shown.
  await until(async () => (await asked()) !== '', () => page.click(send));
  await pick(A, 'Non');
  await until(async () => (await asked()) === '', () => pick(A, 'Non'));
  assert.deepEqual((await fake()).sent, []);
  await until(async () => (await asked()) !== '', () => page.keyboard.press('Enter'));
  await sending(() => page.keyboard.press('Enter'));
  assert.deepEqual(await answers(), [[[1, 'no'], [3, 'yes']]]);
  await shows('2 réponses envoyées au maître');
});

test('a question that comes or goes while another is being answered moves nothing, erases nothing, keeps the keyboard there', async () => {
  const D = card(4, 'Une question de plus ?');
  await start([A, B, C]);
  await page.keyboard.press('ArrowDown');
  await openWords();
  await page.keyboard.type('attends lundi');
  await page.keyboard.press('ArrowLeft');
  const field = () =>
    page.evaluate(() => {
      const input = document.querySelector<HTMLTextAreaElement & { same?: boolean }>('.sr-reply-input')!;
      const was = input.same;
      input.same = true;
      return { same: was, focus: document.activeElement === input, value: input.value, caret: input.selectionStart, top: Math.round(input.getBoundingClientRect().top) };
    });
  // Taken out of the page and put back, the field would lose an accent being composed: it is told by its blur.
  await page.evaluate(() => document.querySelector('.sr-reply-input')!.addEventListener('blur', () => ((window as unknown as { blurred: boolean }).blurred = true)));
  const before = await field();
  await queue([A, B, C, D]);
  await shows(D.title);
  assert.deepEqual(await field(), { ...before, same: true });
  // The one above goes: its line stays and says why.
  await queue([B, C, D], [expired(1, 'Retirée par le maître : réglé.')]);
  await shows('réglé.');
  assert.deepEqual(await field(), { ...before, same: true });
  assert.deepEqual(await table(), [`${A.title} | retirée | Retirée par le maître : réglé.`, B.title, C.title, D.title]);
  // The very one being answered goes: the words stay in the field, then on its line, and are never sent.
  await queue([C, D], [expired(1, 'Retirée par le maître : réglé.'), expired(2, 'La question a changé.')]);
  await shows('La question a changé.');
  assert.deepEqual(await field(), { ...before, same: true });
  assert.equal(await page.evaluate(() => (window as unknown as { blurred?: boolean }).blurred), undefined);
  await page.keyboard.type('i');
  await page.keyboard.press('Enter');
  assert.equal((await table())[1], `${B.title} | retirée | La question a changé. | attends lundii`);
  assert.equal(await here(), C.title);
  await page.keyboard.press('n');
  await sending(() => page.click(send));
  assert.deepEqual(await answers(), [[[3, 'no']]]);
  // The words are given back until the user has read them.
  await shows('1 réponse envoyée au maître');
  assert.deepEqual(await table(), [`${B.title} | retirée | La question a changé. | attends lundii`, D.title]);
  await until(async () => (await table()).length === 1, () => row(B).locator('.sr-answer').click());
  assert.equal(await page.evaluate(() => localStorage.getItem('speedrunDrafts')), '{}');
});

test('further down a long table, what goes above leaves the row where it is', async () => {
  const many = Array.from({ length: 20 }, (_, i) => card(i + 1, `Question numéro ${i + 1} ?`, { context: ['Une ligne qui aide à répondre.'] }));
  await start(many);
  for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowDown');
  assert.equal(await here(), many[14].title);
  const place = () => page.evaluate(() => {
    const [r, s] = ['.sr-row.on', '.sr-stage'].map((sel) => document.querySelector(sel)!.getBoundingClientRect());
    return { top: Math.round(r.top), inView: r.top >= s.top && r.bottom <= s.bottom + 1 };
  });
  const before = await place();
  assert.equal(before.inView, true, 'the keys bring their row into view');
  // Away from the window, nothing is kept for a question that went: the lines above leave for good.
  await queue(many.slice(3), [1, 2, 3].map((id) => expired(id, 'Réglé.')));
  await page.waitForFunction(() => document.querySelectorAll('.sr-row.gone').length === 3);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await page.locator('.sr-row').count(), 17);
  assert.deepEqual(await place(), before);
});

test('a detail that goes with its question moves the lines below: a click already on its way answers nothing', async () => {
  await start([A, B, C]);
  await page.keyboard.press('d');
  await shows('Le détail complet.');
  // Opening it held the clicks back too: that is over.
  const opened = await page.evaluate(() => performance.now());
  await page.waitForFunction((at) => performance.now() > at + 350, opened);
  await hold({ queue: { decisions: [B, C], closedDecisions: [expired(1, 'Réglé.')] } });
  await page.evaluate(
    (title) =>
      new Promise<void>((done) => {
        new MutationObserver((_m, seen) => {
          if (!document.querySelector('.sr-row.gone')) return;
          seen.disconnect();
          [...document.querySelectorAll('.sr-row')].find((r) => r.textContent!.includes(title))!.querySelector<HTMLElement>('.sr-answer')!.click();
          done();
        }).observe(document.querySelector('.sr-rows')!, { subtree: true, childList: true, attributes: true });
        (window as unknown as { hub: { ready(): void } }).hub.ready();
      }),
    B.title,
  );
  assert.deepEqual([await page.locator('.sr-detail').count(), (await table()).slice(1)], [0, [B.title, C.title]]);
});

test('Enter on something else than the table is not the table’s', async () => {
  await start([A]);
  await page.keyboard.press('o');
  await page.keyboard.press('ArrowUp');
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.id = 'beside';
    link.href = '#';
    link.addEventListener('click', (e) => e.preventDefault());
    document.body.append(link);
    link.focus();
  });
  await page.keyboard.press('Enter');
  assert.equal(await here(), A.title);
  await page.evaluate(() => document.getElementById('beside')?.remove());
});

test('an answer to a question that went, or was asked otherwise, is shown and never sent', async () => {
  await start([A, B, C]);
  await page.keyboard.press('o');
  await page.keyboard.press('o');
  const again = card(5, 'Fusionner la recherche demain ?');
  await queue([C, again], [expired(1, 'La question a changé.'), { ...expired(2, 'Répondue depuis le téléphone.'), status: 'decided', choice: 'o3' }]);
  await shows(again.title);
  assert.deepEqual(await table(), [`${A.title} | retirée | La question a changé.`, `${B.title} | déjà répondue | Répondue depuis le téléphone.`, C.title, again.title]);
  assert.equal(await status(), 'Aucune réponse pour l’instant');
  await page.keyboard.press('n');
  await sending(() => page.click(send));
  assert.deepEqual(await answers(), [[[3, 'no']]]);
  await shows('1 réponse envoyée au maître');
  assert.deepEqual(await table(), [again.title]);
});

test('a double click on Send sends once', async () => {
  await start([A]);
  await page.keyboard.press('o');
  await hold({ held: true });
  await sending(() => page.locator(send).dblclick({ force: true }));
  await page.locator(send).click({ force: true });
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(send).isDisabled(), true);
  await hold({ held: false });
  await shows('1 réponse envoyée au maître');
  assert.equal((await fake()).sent.length, 1);
});

test('what could not be sent is kept, and says so', async () => {
  await start([A, B]);
  await page.keyboard.press('o');
  await page.keyboard.press('n');
  await hold({ result: { ok: false, error: 'failed', detail: 'Le maître ne tourne pas.' } });
  await sending(() => page.keyboard.press('Enter'));
  await shows('Rien n’est parti, tes réponses sont gardées. Le maître ne tourne pas.');
  assert.deepEqual(await table(), [`${A.title} | Oui`, `${B.title} | Non`]);
  await hold({ result: { ok: true }, sent: [] });
  await press('Enter', '2 réponses envoyées au maître');
  assert.equal((await fake()).sent.length, 1);
});

test('words: kept when the user goes on elsewhere, shown before they leave, given up with Escape, taken out with the answer', async () => {
  await start([A, B, C]);
  await openWords();
  await page.keyboard.type('demain');
  // On to another row with the mouse: what was written is the answer, in sight.
  await until(async () => (await table())[1].endsWith('Non'), () => pick(B, 'Non'));
  assert.deepEqual(await table(), [`${A.title} | Autre | « demain »`, `${B.title} | Non`, C.title]);
  // Not confirmed: "Send" shows them in their row first, and nothing leaves that nobody read.
  await page.keyboard.press('ArrowDown');
  await openWords();
  await page.keyboard.type('attends');
  await until(async () => (await screen()).includes('Rien n’est encore parti'), () => page.locator(send).dblclick());
  assert.deepEqual([(await fake()).sent, (await table())[2]], [[], `${C.title} | Autre | « attends »`]);
  // Given up on, then seen again by opening the field, words do not replace the answer given since.
  await until(async () => (await here()) === A.title, () => page.keyboard.press('ArrowUp'));
  await openWords();
  await page.fill('.sr-reply-input', 'autre chose');
  await page.keyboard.press('Escape');
  assert.equal((await table())[0], `${A.title} | Autre | « demain »`);
  await page.keyboard.press('o');
  await page.keyboard.press('ArrowUp');
  await until(async () => (await here()) === A.title, () => page.keyboard.press('ArrowUp'));
  await openWords();
  assert.equal(await page.locator('.sr-reply-input').inputValue(), 'autre chose');
  await page.keyboard.press('Escape');
  assert.equal((await table())[0], `${A.title} | Oui`);
  // Nor when the field only says it changed, as a dictation without a word does.
  await openWords();
  await page.evaluate(() => document.querySelector('.sr-reply-input')!.dispatchEvent(new Event('input')));
  await pick(B, 'Non');
  await until(async () => !(await page.locator('.sr-reply-input').count()), () => pick(B, 'Non'));
  assert.equal((await table())[0], `${A.title} | Oui`);
  // Emptied, the field takes its answer away.
  await until(async () => (await here()) === C.title, () => page.keyboard.press('ArrowDown'));
  await openWords();
  await page.fill('.sr-reply-input', '');
  await page.keyboard.press('Escape');
  assert.deepEqual([(await table())[2], await status()], [C.title, '2 réponses sur 3']);
});

test('a question that comes by itself does not take the keyboard from someone writing', async () => {
  await start([A]);
  await queue([]);
  await page.waitForFunction(() => document.querySelectorAll('.sr-row.gone').length === 1);
  await press('Enter', 'Rien à trancher');
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    field.id = 'beside';
    document.body.append(field);
    field.focus();
  });
  await queue([card(8, 'Quel nom pour la page ?', { source: 'topic', recommended: '', reason: '' })]);
  await page.waitForSelector('.sr-row');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'beside');
  await page.evaluate(() => document.getElementById('beside')?.remove());
});

test('a permission request is never one of the questions', async () => {
  const permission = card(9, 'hub-x demande : Bash', { kind: 'permission', source: 'permission', worker: 'hub-x' });
  await start([A, permission]);
  assert.deepEqual(await table(), [A.title]);
  await shows('hub-x attend une autorisation');
  await page.keyboard.press('o');
  await press('Enter', '1 réponse envoyée au maître');
  assert.deepEqual(await answers(), [[[1, 'yes']]]);
});

test('details open under their own row, the other questions still there; each kind of question has its answers', async () => {
  const todo = card(7, 'Envoyer le message au transporteur', { source: 'topic', recommended: '', reason: '' });
  const open = card(8, 'Quel nom pour la page ?', { source: 'topic', recommended: '', reason: '' });
  const choices = card(10, 'Quel format pour l’export ?', { options: optionsOf(['CSV', 'PDF', 'Les deux formats', 'Attendre la prochaine version'], '', '') });
  await start([A, todo, open, choices]);
  await page.keyboard.press('d');
  await until(async () => (await page.locator('.sr-detail').count()) === 2, () => row(choices).locator('.sr-link').click());
  await shows('Le détail complet.');
  assert.deepEqual(await page.locator('.sr-row').evaluateAll((rows) => rows.map((r) => !!r.querySelector('.sr-detail'))), [true, false, false, true]);
  assert.equal(await page.locator('.sr-question').count(), 4);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.sr-detail').count(), 1);
  const labels = (c: DecisionCard) => row(c).locator('.sr-label').allInnerTexts();
  assert.deepEqual([await labels(todo), await labels(open)], [['Détail', 'C’est fait', 'Autre'], ['Détail', 'Écrire une réponse']]);
  await page.keyboard.press('4');
  assert.equal((await table())[3], `${choices.title} | Attendre la prochaine version`);
  // In a narrow pane nothing sticks out.
  await app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows();
    win.setMinimumSize(1, 1);
    win.setContentSize(640, 760);
    // Off every screen, as here, Windows gives the page 16 px more than asked: that much less is asked.
    const over = win.getContentSize()[0] - 640;
    if (over > 0) win.setContentSize(640 - over, 760);
  });
  await page.waitForFunction(() => window.innerWidth <= 640);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.sr-stage, .sr-send, .sr-answer')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)), []);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
});

test('the app closed half way: the answers, and the words being typed, are there at the next start', async () => {
  await start([A, B, C]);
  await page.keyboard.press('o');
  await openWords();
  await page.keyboard.type('à moitié');
  // The view closes and opens again: same question, same answers, same words.
  await page.click('.ph-speedrun');
  await page.waitForSelector('.composer-input:visible');
  await page.click('.ph-speedrun');
  assert.equal(await here(), B.title);
  assert.equal(await page.locator('.sr-reply-input').inputValue(), 'à moitié');
  await quit();
  await launch();
  await page.waitForSelector('.sr-question');
  assert.deepEqual([await table(), await here()], [[`${A.title} | Oui`, B.title, C.title], B.title]);
  await openWords();
  assert.equal(await page.locator('.sr-reply-input').inputValue(), 'à moitié');
});

test('a question that comes higher up is offered before Send, and the keys leave a line that was withdrawn both ways', async () => {
  const of = (id: number, title: string, topic: string) => card(id, title, { topic, topicTitle: topic });
  const [a, b, c, late] = [of(1, 'Premier accueil ?', 'Accueil'), of(2, 'Première boutique ?', 'Boutique'), of(3, 'Seconde boutique ?', 'Boutique'), of(4, 'Second accueil ?', 'Accueil')];
  await start([a, b, c]);
  await page.keyboard.press('ArrowDown');
  await queue([a, b, c, late]);
  await shows(late.title);
  assert.deepEqual([await here(), await table()], [b.title, [a, late, b, c].map((x) => x.title)]);
  await page.keyboard.press('o');
  await page.keyboard.press('o');
  // The first one was passed over; this one was never seen.
  assert.equal(await here(), late.title);
  await page.keyboard.press('o');
  assert.equal(await here(), 'SEND');
  await press('ArrowUp', c.title);
  await queue([a, b, late], [expired(3, 'Réglé.')]);
  await page.waitForSelector('.sr-row.gone');
  await press('ArrowUp', b.title);
});

test('a hundred questions: by topic, the title and Send always in view, answered in two sendings around a withdrawal and a restart', async () => {
  const topics = ['Accueil', 'Boutique', 'Clients', 'Livraisons'];
  const many = Array.from({ length: 100 }, (_, i) => card(i + 1, `Question numéro ${i + 1} ?`, { topic: `t${i % 4}`, topicTitle: topics[i % 4], context: ['Une ligne qui aide à répondre.'] }));
  const byTopic = [0, 1, 2, 3].flatMap((t) => many.filter((_, i) => i % 4 === t));
  // Filed one after the other, the table open: each goes last of its topic.
  await start(many.slice(0, 50));
  await queue(many);
  await page.waitForFunction(() => document.querySelectorAll('.sr-row').length === 100);
  assert.deepEqual(await table(), byTopic.map((c) => c.title));
  assert.deepEqual(await page.locator('.sr-row.first .sr-topic').allInnerTexts(), topics);
  const inView = () =>
    page.evaluate(() => ['.sr-title', '.sr-cols', '.sr-primary'].map((sel) => {
      const r = document.querySelector(sel)!.getBoundingClientRect();
      return r.height > 0 && document.querySelector(sel)!.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }));
  for (const at of [0, 0.5, 1]) {
    await page.evaluate((part) => { const s = document.querySelector('.sr-stage')!; s.scrollTop = part * s.scrollHeight; }, at);
    assert.deepEqual(await inView(), [true, true, true], `scrolled to ${at}`);
  }
  // The keys follow the lines: thirty answers go through the first topic, then into the second.
  for (let i = 0; i < 30; i++) await page.keyboard.press(i % 2 ? 'n' : 'o');
  assert.deepEqual([await here(), await status()], [byTopic[30].title, '30 réponses sur 100']);
  // Withdrawn while the user writes there: nothing moves, the words stay.
  await openWords();
  await page.keyboard.type('attends lundi');
  const top = () => page.evaluate(() => Math.round(document.querySelector('.sr-reply-input')!.getBoundingClientRect().top));
  const before = await top();
  const rest = many.filter((c) => c !== byTopic[2] && c !== byTopic[40]);
  await queue(rest, [byTopic[2], byTopic[40]].map((c) => expired(c.id, 'Réglé.')));
  await page.waitForFunction(() => document.querySelectorAll('.sr-row.gone').length === 2);
  assert.deepEqual([await top(), await words(), await writing(), await status()], [before, 'attends lundi', true, '29 réponses sur 98']);
  await page.keyboard.press('Enter');
  // The first sending takes what is answered, in the order of the table.
  await sending(() => page.click(send));
  const first = byTopic.slice(0, 31).filter((c) => c !== byTopic[2]);
  assert.deepEqual((await answers())[0].map(([id]) => id), first.map((c) => c.id));
  assert.equal((await answers())[0].at(-1)![1], 'attends lundi');
  const left = rest.filter((c) => !first.includes(c));
  await queue(left, first.map((c) => ({ id: c.id, status: 'decided', note: '', choice: 'yes', reply: '' })));
  assert.equal(await here(), byTopic[31].title);
  for (let i = 0; i < 20; i++) await page.keyboard.press('o');
  assert.equal(await status(), '20 réponses sur 68');
  await quit();
  await launch();
  await queue(left);
  // The hub's own three questions were there first: the page starts again with these alone.
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.sr-row').length === 68);
  assert.equal(await status(), '20 réponses sur 68');
  while ((await here()) !== 'SEND') await page.keyboard.press('o');
  assert.equal(await status(), '68 réponses sur 68');
  await sending(() => page.click(send));
  assert.deepEqual((await answers())[0].length, 68);
});

const fromEngine = (type: 'partial' | 'final', text: string) => app.evaluate(({ BrowserWindow }, e) => BrowserWindow.getAllWindows()[0].webContents.send('dictation:event', e), { type, text });
const words = () => page.locator('.sr-reply-input').inputValue();
const speechEnds = () => until(async () => (await fake()).stops === 1, () => new Promise((r) => setTimeout(r, 10)));

/** V on the first question, and a speech that has said `partial`. */
async function speaking(partial: string): Promise<void> {
  await page.evaluate(() => void (navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream));
  await page.keyboard.press('v');
  await page.waitForSelector('.sr-mic.recording');
  await fromEngine('partial', partial);
  await page.waitForFunction((want) => document.querySelector<HTMLTextAreaElement>('.sr-reply-input')?.value === want, partial);
}

test('a dictated answer leaves whole, however long; one too long stays in its field and says so', async () => {
  await start([A, B]);
  await speaking('Oui');
  await page.keyboard.press('Enter');
  await speechEnds();
  const long = 'Oui, mais garde aussi l’ancienne version. '.repeat(200).trim();
  await fromEngine('final', long);
  await page.waitForFunction((n) => document.querySelector<HTMLTextAreaElement>('.sr-reply-input')?.value.length === n, long.length);
  await press('Enter', B.title);
  await openWords();
  await page.locator('.sr-reply-input').fill('a'.repeat(DECISION_LIMITS.reply + 1));
  await page.keyboard.press('Enter');
  await shows('Trop long');
  await page.click(send);
  assert.deepEqual([await here(), (await words()).length, (await fake()).sent], [B.title, DECISION_LIMITS.reply + 1, []]);
  // Nor do they go with a shorter answer given over them: Send comes back to them.
  await page.keyboard.press('Escape');
  await until(async () => (await table())[1] === `${B.title} | Les deux visibles`, () => pick(B, 'Les deux visibles'));
  await until(writing, () => page.click(send));
  await shows('Trop long');
  assert.deepEqual([await here(), (await words()).length, (await fake()).sent], [B.title, DECISION_LIMITS.reply + 1, []]);
  await page.locator('.sr-reply-input').fill('Non');
  await page.keyboard.press('Enter');
  await sending(() => page.click(send));
  assert.deepEqual(await answers(), [[[1, long], [2, 'Non']]]);
});

test('the microphone never outlives its question: the view closed, or a withdrawn question closed, ends the speech', async () => {
  await start([A, B]);
  await speaking('Oui mais');
  await page.click('.ph-speedrun');
  await speechEnds();
  await fromEngine('final', 'Oui, mais demain.');
  await page.waitForFunction(() => !document.querySelector('.sr-mic.recording, .sr-mic.transcribing'));
  await page.click('.ph-speedrun');
  await page.waitForSelector('.sr-reply-input:visible');
  assert.equal(await words(), 'Oui, mais demain.');

  await start([A, B]);
  await hold({ stops: 0 });
  await speaking('Oui mais');
  await queue([B], [expired(1, 'Réglé.')]);
  await shows('Réglé.');
  // Its line stays while the user speaks; closing it ends the speech first, and its words settle before it goes.
  assert.equal(await page.locator('.sr-mic.recording').count(), 1);
  const close = () => row(A).locator('.sr-answer', { hasText: 'Compris' }).click();
  await until(async () => (await fake()).stops === 1, close);
  assert.equal(await row(A).count(), 1);
  await fromEngine('final', 'Oui, mais demain.');
  await page.waitForFunction(() => !document.querySelector('.sr-mic.recording, .sr-mic.transcribing'));
  await until(async () => (await row(A).count()) === 0, close);
  assert.deepEqual([await here(), (await fake()).stops], [B.title, 1]);
});
