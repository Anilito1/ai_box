import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { setLang } from '../main/i18n';
import { CodexStream } from '../main/providers/codex/events';
import { assistantItems } from '../main/transcript';
import { hiddenStep } from '../shared/quietView';
import type { ChatItem, SessionView } from '../shared/types';
import { card, startApp, topic, type TestApp } from './testApp';

// The conversations without the agents' steps (Settings › General), in the built app.

let ui: TestApp;
const base = (JSON.parse(readFileSync('scripts/ui-fixtures/work-turn.json', 'utf8')) as { sessions: SessionView[] }).sessions[0];
const session = (over: Partial<SessionView>): SessionView => ({ ...base, busySince: Date.now(), pulse: { signalAt: Date.now(), tokens: 0, estimated: false }, ...over });
const master = (over: Partial<SessionView> = {}) => session({ modelLabel: 'Opus 5.6', effort: 'high', ...over });
const worker = (over: Partial<SessionView> = {}) => session({ id: 'w1', role: 'worker', name: 'hub-export', mission: 'Export du catalogue', modelLabel: 'GPT-6.3', account: 'openai', ...over });

setLang('fr');
/** The steps of a turn as each program tells them, through the hub's own translation. */
const claude = assistantItems(
  [
    { type: 'thinking', thinking: 'Je cherche.' },
    { type: 'tool_use', id: 'c-cmd', name: 'Bash', input: { command: 'npm test' } },
    { type: 'tool_use', id: 'c-web', name: 'WebSearch', input: { query: 'horaires' } },
    { type: 'tool_use', id: 'c-sub', name: 'Agent', input: { description: 'Relire le code' } },
  ],
  'claude',
);
const codex = (() => {
  const stream = new CodexStream(() => 'gpt');
  const said = [
    stream.handle('item/completed', { item: { type: 'reasoning', id: 'x-r', summary: ['Je cherche.'] } }),
    stream.handle('item/started', { item: { type: 'commandExecution', id: 'x-cmd', command: 'npm test' } }),
    stream.handle('item/started', { item: { type: 'webSearch', id: 'x-web', query: 'horaires' } }),
  ].flat();
  return said.flatMap((ev) => (ev.type === 'assistant' ? assistantItems(ev.blocks, ev.id ?? 'x') : []));
})();

const user = (id: string, over: object = {}): ChatItem => ({ kind: 'user', id, text: `Question ${id}`, images: [], ...over }) as ChatItem;
const said = (id: string, over: object = {}): ChatItem => ({ kind: 'assistant', id, text: `Réponse ${id}. ${'Le catalogue est à jour. '.repeat(12)}`, live: false, ...over }) as ChatItem;
const tool = (id: string, over: object = {}): ChatItem => ({ kind: 'tool', id, name: 'Commande', summary: `npm run ${id}`, detail: `npm run ${id}`, diff: false, result: 'ok', isError: false, ...over }) as ChatItem;

const MASTER = '#pane-master .chat';
const WORKER = '#pane-worker .chat';
const LINE = '#master-slot .card-sub';
const HEAD = '#pane-worker .ph-step';
const steps = (pane: string) => ui.page.locator(`${pane} :is(.step, .msg-peer)`).count();
const text = (sel: string) => ui.page.evaluate((s) => document.querySelector(s)?.textContent ?? '', sel);
const says = (sel: string, want: string) => ui.page.waitForFunction(([s, w]) => document.querySelector(s)?.textContent === w, [sel, want] as const);
/** The conversation has its final height and place: the same over ten frames, on a slow machine too. */
const settled = () => ui.page.evaluate(async (s) => {
  const c = document.querySelector(s) as HTMLElement;
  for (let same = 0, was = ''; same < 10; ) {
    await new Promise((done) => requestAnimationFrame(done));
    const now = `${c.scrollTop} ${c.scrollHeight}`;
    same = now === was ? same + 1 : 0;
    was = now;
  }
}, MASTER);
/** By the setting itself, as a user does it. */
async function show(on: boolean): Promise<void> {
  await ui.page.getByRole('button', { name: 'Réglages' }).first().click();
  const box = ui.page.locator('.setup-toggle', { hasText: 'Afficher les étapes dans la conversation' }).locator('input');
  await box.setChecked(on);
  await ui.page.waitForFunction((quiet) => document.querySelector('.card.master')?.classList.contains('quiet') === quiet, !on);
  await ui.page.keyboard.press('Escape');
  await ui.page.waitForSelector('#setup', { state: 'hidden' });
}

before(async () => {
  ui = await startApp();
  await ui.snapshot({ sessions: [master(), worker()], topics: [] });
});
after(() => ui?.quit());

test('both programs tell steps the option hides', () => {
  assert.deepEqual([claude.length, codex.length], [4, 3]);
  for (const item of [...claude, ...codex]) assert.ok(hiddenStep(item, 'worker'), item.id);
});

test('on by default; off, only messages and answers are left at once, and the steps come back where they were', async () => {
  const items = [user('u1'), ...claude, { kind: 'peer', id: 'p1', from: 'hub-export', text: 'Export fini.' } as ChatItem, said('a1'), user('u2'), tool('fini'), said('a2')];
  await ui.items('master', items, true);
  const rows = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s}-inner > :is(.msg, .step)`)].map((el) => el.textContent), MASTER);
  const before = await rows();
  assert.ok((await steps(MASTER)) > 0);
  await show(false);
  assert.equal(await steps(MASTER), 0);
  const kinds = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s}-inner > *`)].filter((el) => (el as HTMLElement).offsetHeight > 0 && !el.matches('.working-stack')).map((el) => el.className.split(' ')[1]), MASTER);
  assert.deepEqual(await kinds(), ['msg-user', 'msg-assistant', 'msg-user', 'msg-assistant']);
  // As if there had never been a step: no hole, no blank line.
  const places = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s}-inner > .msg`)].map((el) => Math.round(el.getBoundingClientRect().top - (el.parentElement as HTMLElement).getBoundingClientRect().top)), MASTER);
  const without = await places();
  await ui.items('master', items.filter((item) => item.kind === 'user' || item.kind === 'assistant'), true);
  assert.deepEqual(without, await places());
  await ui.items('master', items, true);
  await show(true);
  assert.deepEqual(await rows(), before);
  await show(false);
});

test('the choice outlives a reload', async () => {
  await ui.page.reload();
  await ui.page.waitForSelector('.composer-input', { state: 'attached' });
  await ui.snapshot({ sessions: [master(), worker()], topics: [] });
  await ui.items('master', [user('u1'), ...claude, said('a1')], true);
  assert.equal(await steps(MASTER), 0);
});

for (const [name, given] of [['Claude', claude], ['Codex', codex]] as const) {
  test(`${name}: the master's card and a worker's header say the step under way, and nothing once it is over`, async () => {
    await ui.snapshot({ sessions: [master(), worker()] });
    if (await ui.page.locator('#workspace:not(.expanded)').count()) await ui.page.locator('.card', { hasText: 'export' }).first().click();
    const command = given.find((item) => item.kind === 'tool') as ChatItem;
    const height = () => ui.page.evaluate(() => ['.card.master', '#pane-worker .pane-head'].map((s) => (document.querySelector(s) as HTMLElement).offsetHeight));
    for (const id of ['master', 'w1']) await ui.items(id, [user('u1'), command], true);
    for (const sel of [LINE, HEAD]) await says(sel, '▸ Commande : npm test');
    for (const pane of [MASTER, WORKER]) assert.equal(await steps(pane), 0);
    // The conversation still says that work goes on, not which.
    assert.match(await text(`${MASTER} .working`), /…/);
    assert.doesNotMatch(await text(`${MASTER} .working`), /npm test/);
    const during = await height();
    const rest = { status: 'idle', busySince: null, lastMessage: 'Tout est en ordre. '.repeat(20) } as Partial<SessionView>;
    await ui.items('w1', [{ ...command, result: 'ok' } as ChatItem, said('a1')]);
    await ui.snapshot({ sessions: [master(rest), worker(rest)] });
    await says(HEAD, '');
    assert.doesNotMatch(await text(LINE), /npm test/);
    assert.deepEqual(await height(), during);
  });
}

test('fast steps are not all shown: each one stays long enough to be read, the last one wins', async () => {
  await ui.snapshot({ sessions: [master(), worker()] });
  await ui.items('master', [user('u1')], true);
  await ui.page.evaluate((sel) => {
    const seen: [string, number][] = [];
    (window as unknown as { seen: typeof seen }).seen = seen;
    new MutationObserver(() => seen.push([document.querySelector(sel)?.textContent ?? '', performance.now()])).observe(document.querySelector(sel) as Element, { childList: true, characterData: true, subtree: true });
  }, LINE);
  for (let i = 0; i < 12; i++) {
    await ui.items('master', [tool(`s${i}`, { result: null })]);
    await ui.items('master', [tool(`s${i}`)]);
  }
  await ui.items('master', [tool('dernier', { result: null })]);
  await says(LINE, '▸ Commande : npm run dernier');
  const seen = await ui.page.evaluate(() => (window as unknown as { seen: [string, number][] }).seen);
  const named = seen.filter(([line]) => line.includes('npm run'));
  for (let i = 1; i < named.length; i++) assert.ok(named[i][1] - named[i - 1][1] > 850, `${named[i][0]} came ${Math.round(named[i][1] - named[i - 1][1])} ms after`);
  assert.equal(await ui.page.evaluate((s) => document.querySelector(s)?.closest('[aria-live], [role="status"], [role="log"]') ?? null, LINE), null);
});

test('steps that come move nothing in view, at the end or higher up', async () => {
  await ui.items('master', Array.from({ length: 80 }, (_, i) => (i % 2 ? said(`a${i}`) : user(`u${i}`))), true);
  const at = () => ui.page.evaluate((s) => { const c = document.querySelector(s) as HTMLElement; return [c.scrollTop, c.scrollHeight]; }, MASTER);
  for (const top of [null, 900]) {
    if (top !== null) await ui.page.evaluate(([s, y]) => void ((document.querySelector(s as string) as HTMLElement).scrollTop = y as number), [MASTER, top] as const);
    await settled();
    const before = await at();
    for (let i = 0; i < 5; i++) await ui.items('master', [tool(`z${top}-${i}`)]);
    assert.deepEqual(await at(), before);
    assert.ok(await ui.page.locator('#pane-master .chat-jump.unread').isHidden());
  }
});

test('switched while one reads higher up, in the middle of the work: the message in view stays in view', async () => {
  const long = Array.from({ length: 400 }, (_, i) => (i % 4 === 0 ? said(`m${i}`) : tool(`t${i}`)));
  await show(true);
  await ui.items('master', long, true);
  const locate = (id: string) => ui.page.evaluate(([s, want]) => {
    const el = [...document.querySelectorAll(`${s} .msg-assistant`)].find((m) => m.textContent?.includes(`${want}.`));
    return el ? el.getBoundingClientRect().top - (document.querySelector(s) as HTMLElement).getBoundingClientRect().top : NaN;
  }, [MASTER, id] as const);
  await ui.page.evaluate((s) => void ((document.querySelector(s) as HTMLElement).scrollTop = 0), MASTER);
  await settled();
  const id = await ui.page.evaluate((s) => {
    const c = document.querySelector(s) as HTMLElement;
    c.scrollTop = c.scrollHeight / 2;
    const top = c.getBoundingClientRect().top;
    const el = [...c.querySelectorAll('.msg-assistant')].find((m) => m.getBoundingClientRect().top > top) as HTMLElement;
    c.scrollTop += el.getBoundingClientRect().top - top; // The first in view.
    return /Réponse (m\d+)/.exec(el.textContent ?? '')?.[1] ?? '';
  }, MASTER);
  await settled();
  const before = await locate(id);
  for (const on of [false, true]) {
    await show(on);
    await settled();
    assert.ok(Math.abs((await locate(id)) - before) < 3, `${id}: ${before} then ${await locate(id)}, steps ${on}`);
  }
  await show(false);
});

test('switched in the middle of a long open step: the next message starts at the top, nothing is skipped', async () => {
  await show(true);
  const long = [...Array.from({ length: 20 }, (_, i) => said(`b${i}`)), tool('long', { result: 'ligne\n'.repeat(400), isError: true }), ...Array.from({ length: 20 }, (_, i) => said(`c${i}`))];
  await ui.items('master', long, true);
  await ui.page.locator(`${MASTER} .step[data-key="long"] summary`).click();
  await settled();
  await ui.page.evaluate((s) => {
    const c = document.querySelector(s) as HTMLElement;
    const step = c.querySelector('.step[data-key="long"]') as HTMLElement;
    c.scrollTop += step.getBoundingClientRect().top - c.getBoundingClientRect().top + step.offsetHeight / 2;
  }, MASTER);
  await settled();
  const top = () => ui.page.evaluate((s) => {
    const c = document.querySelector(s) as HTMLElement;
    const at = c.getBoundingClientRect().top;
    const el = [...c.querySelectorAll('.msg, .step')].find((m) => m.getBoundingClientRect().bottom > at + 1) as HTMLElement;
    return [el.dataset.key ?? /Réponse (\w+)/.exec(el.textContent ?? '')?.[1], Math.round(el.getBoundingClientRect().top - at)] as const;
  }, MASTER);
  const [key, offset] = await top();
  assert.ok(key === 'long' && offset < -100, `${key} ${offset}`);
  await show(false);
  await settled();
  const [next, start] = await top();
  assert.ok(next === 'c0' && Math.abs(start) < 3, `${next} ${start}`);
});

test('what asks for the user stays: a question, an approval, an error, a cut, a quota, a file made', async () => {
  const items = [
    user('u1'),
    tool('question', { apart: true, name: 'Question' }),
    { kind: 'permission', id: 'k1', tool: 'Commande', summary: 'rm -r build', detail: '', diff: false, reason: '', canAlways: false, state: 'pending' } as ChatItem,
    { kind: 'notice', id: 'n1', tone: 'error', text: 'Connexion refusée', action: 'accounts-settings' } as ChatItem,
    { kind: 'notice', id: 'n2', tone: 'info', text: 'Interrompu', card: 7 } as ChatItem,
    { kind: 'notice', id: 'n3', tone: 'info', text: 'Quota atteint, reprise à 18 h' } as ChatItem,
    tool('film', { name: 'hub · generate_video', result: 'Prête : [demo.mp4](</tmp/demo/demo.mp4>)' }),
    { kind: 'peer', id: 'h1', from: 'hub', text: 'hub-export s’est arrêté' } as ChatItem,
    { kind: 'peer', id: 'h2', from: 'hub-export', text: 'Export fini.' } as ChatItem,
    tool('rate', { isError: true, result: 'non' }),
  ];
  await ui.snapshot({ sessions: [master({ status: 'attention' }), worker()], decisions: [card(7, 'On publie ?')] });
  await ui.items('master', items, true);
  for (const sel of ['.step[data-key="question"]', '.perm .btn.primary', '.notice.error .notice-action', '.step-media']) assert.ok(await ui.page.locator(`${MASTER} ${sel}`).first().isVisible(), sel);
  assert.equal(await ui.page.locator(`${MASTER} .notice`).count(), 3);
  assert.equal(await ui.page.locator(`${MASTER} .notice .notice-action`, { hasText: 'Répondre' }).count(), 1);
  // Beside the question, the hub's warning; not the worker's report.
  assert.equal(await steps(MASTER), 2);
  assert.match(await text(`${MASTER} .msg-peer`), /s’est arrêté/);
  assert.match(await text(LINE), /attend|valid|accord/i);
  await ui.snapshot({ sessions: [master(), worker()], decisions: [] });
});

test('subagents: no rows of steps in the conversation, which still says they run; they stay on the card', async () => {
  const live = (JSON.parse(readFileSync('scripts/ui-fixtures/work-subagents-live.json', 'utf8')) as { sessions: SessionView[] }).sessions[1];
  await ui.snapshot({ sessions: [master(), { ...live, id: 'w1' }] });
  await ui.items('w1', [user('u1'), said('a1')], true);
  assert.ok(await ui.page.locator(`${WORKER} .sub-section`).isHidden());
  assert.match(await text(`${WORKER} .working-tasks`), /Maquette storefront V2/);
  assert.ok((await ui.page.locator('.card .sub-row').count()) > 0);
  await ui.snapshot({ sessions: [master(), worker()] });
});

test('a topic and the Speedrun mode follow the option too', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export')] });
  await ui.items('master', [user('u1', { topic: 'export' }), tool('dans', { topic: 'export' }), said('a1', { topic: 'export' }), user('u2')], true);
  await ui.page.click('.topic[data-topic="export"]');
  assert.deepEqual([await steps(MASTER), await ui.page.locator(`${MASTER} .msg`).count()], [0, 2]);
  await ui.page.click('.topic[data-nav="all"]');
  const speedrun = ui.page.locator('.workspace > .pane-head .ph-speedrun');
  await speedrun.click();
  await ui.items('master', [tool('pendant', { result: null })]);
  await says(LINE, '▸ Commande : npm run pendant');
  await speedrun.click();
  assert.deepEqual([await steps(MASTER), await ui.page.locator(`${MASTER} .msg`).count()], [0, 3]);
});

test('steps that left the conversation while hidden, or are read from the disk, come back with the option', async () => {
  await ui.app.evaluate(({ ipcMain }, items) => {
    ipcMain.removeHandler('hub:older');
    ipcMain.handle('hub:older', () => ({ items, next: null }));
  }, [said('vieux'), tool('ancien')]);
  await ui.items('master', [tool('t0'), ...Array.from({ length: 40 }, (_, i) => said(`n${i}`))], true);
  await ui.page.evaluate((s) => void ((document.querySelector(s) as HTMLElement).scrollTop = 0), MASTER);
  await ui.page.waitForFunction((s) => document.querySelector(s)?.textContent?.includes('Réponse vieux'), MASTER);
  await ui.page.waitForTimeout(100);
  await ui.gone('master', ['t0']);
  assert.equal(await steps(MASTER), 0);
  await show(true);
  await ui.page.waitForSelector(`${MASTER} .step[data-key="t0"]`, { state: 'attached' });
  assert.equal(await ui.page.locator(`${MASTER} .step[data-key="ancien"]`).count(), 1);
});

test('Ctrl+F looks in what is shown', async () => {
  await show(false);
  await ui.items('master', [user('u1'), tool('introuvable'), said('a1')], true);
  await ui.page.focus('#pane-master .composer-input');
  await ui.page.keyboard.press('ControlOrMeta+f');
  await ui.page.fill('#pane-master .find-input', 'introuvable');
  await ui.page.waitForFunction(() => /aucun/i.test(document.querySelector('#pane-master .find-count')?.textContent ?? ''));
  await ui.page.keyboard.press('Escape');
});
