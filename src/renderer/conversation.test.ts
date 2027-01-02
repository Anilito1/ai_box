import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChatItem, HubSnapshot } from '../shared/types';
import { card, startApp, topic, type TestApp } from './testApp';

// The conversation's window in the built app: where one is in it, and where the keyboard goes.

let ui: TestApp;
before(async () => void (ui = await startApp()));
after(() => ui?.quit());

const focused = () => ui.page.evaluate(() => document.activeElement?.className ?? '');

test('a click on a topic puts the cursor in the message field; from the keyboard the focus stays in the list', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export'), topic('entretien', 'Entretien')] });
  await ui.page.click('.topic[data-topic="export"]');
  assert.match(await focused(), /composer-input/);
  await ui.page.focus('.topic[data-topic="export"]');
  await ui.page.keyboard.press('ArrowDown');
  await ui.page.keyboard.press('Enter');
  assert.equal(await ui.page.getAttribute('.topic[aria-current="true"]', 'data-topic'), 'entretien');
  assert.match(await focused(), /^topic/);
});

test('the split between the panes is a width of the worker pane alone, kept for the next start', async () => {
  await ui.page.evaluate(() => {
    (document.getElementById('workspace') as HTMLElement).classList.add('expanded');
    const splitter = document.getElementById('splitter') as HTMLElement;
    splitter.setPointerCapture = () => undefined;
    const at = (type: string, x: number) => splitter.dispatchEvent(new PointerEvent(type, { clientX: x, pointerId: 1 }));
    const box = (document.getElementById('workspace') as HTMLElement).getBoundingClientRect();
    at('pointerdown', box.right - box.width * 0.42);
    at('pointermove', box.right - box.width * 0.3);
    at('pointerup', box.right - box.width * 0.3);
  });
  const width = (id: string) => ui.page.evaluate((i) => (document.getElementById(i) as HTMLElement).style.getPropertyValue('--dock-width'), id);
  assert.deepEqual([await width('workspace'), await width('pane-worker')], ['', '30.0%']);
  await ui.page.reload();
  await ui.page.waitForSelector('.composer-input', { state: 'attached' });
  assert.equal(await width('pane-worker'), '30.0%');
  await ui.page.evaluate(() => {
    const shown = (document.getElementById('workspace') as HTMLElement).classList;
    shown.add('expanded');
    // No worker is open here: a render late after the reload would fold the pane again, between two presses.
    shown.toggle = (name, on) => name === 'expanded' || DOMTokenList.prototype.toggle.call(shown, name, on);
  });
  await ui.page.focus('#splitter');
  assert.equal(await ui.page.getAttribute('#splitter', 'aria-valuenow'), '30');
  const shown = () => ui.page.evaluate(() => (document.getElementById('pane-worker') as HTMLElement).getBoundingClientRect().width);
  const before = await shown();
  await ui.page.keyboard.press('ArrowLeft');
  assert.ok((await shown()) > before, 'the first press moves what is shown');
  await ui.page.keyboard.press('ArrowRight');
  await ui.page.keyboard.press('ArrowRight');
  await ui.page.keyboard.press('ArrowRight');
  assert.equal(await width('pane-worker'), '28.0%', 'the worker keeps its least width');
  await ui.page.evaluate(() => void Reflect.deleteProperty((document.getElementById('workspace') as HTMLElement).classList, 'toggle'));
});

const said = (n: number, over: Partial<ChatItem> = {}): ChatItem => ({ kind: 'assistant', id: `m${n}`, text: `Message ${n}. ${'Le serveur garde un index par langue. '.repeat(1 + (n % 5))}`, live: false, ...over }) as ChatItem;
const many = (from: number, to: number, over: Partial<ChatItem> = {}) => Array.from({ length: to - from }, (_, i) => said(from + i, over));
const scroller = '#pane-master .chat';
/** The numbers of the messages in the page, in its order. */
const drawn = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s} .msg-assistant`)].map((el) => Number(/Message (\d+)/.exec(el.textContent ?? '')?.[1])), scroller);
const hasText = (text: string) => ui.page.waitForFunction(([s, want]) => document.querySelector(s)?.textContent?.includes(want), [scroller, text] as const);
const wheel = (top: number) => ui.page.evaluate(([s, y]) => void ((document.querySelector(s as string) as HTMLElement).scrollTop = y as number), [scroller, top] as const);

test('older messages are drawn by boxes as they come near, in order, and the conversation opens at its end', async () => {
  await ui.snapshot({ topics: [] });
  await ui.items('master', many(0, 1500), true);
  const first = await drawn();
  assert.ok(first.length < 1000, `${first.length} drawn at once`);
  assert.equal(first.at(-1), 1499);
  assert.ok(await ui.page.evaluate((s) => { const c = document.querySelector(s) as HTMLElement; return c.scrollHeight - c.scrollTop - c.clientHeight < 2; }, scroller));
  await wheel(0);
  await hasText('Message 0.');
  const all = await drawn();
  assert.deepEqual(all, [...all].sort((a, b) => a - b));
  assert.equal(await ui.page.evaluate((s) => document.querySelectorAll(`${s}-inner > .msg`).length, scroller), 60);
});

test('a conversation emptied after a message came leaves no blank behind', async () => {
  await ui.items('master', many(0, 400), true);
  await ui.items('master', [said(400)]);
  await ui.items('master', [], true);
  assert.equal(await ui.page.evaluate((s) => document.querySelectorAll(`${s} .chat-older`).length, scroller), 0);
});

test('messages that arrive one by one join boxes too; a changed one is drawn again in its place, with new ones', async () => {
  await ui.items('master', [], true);
  await ui.items('master', many(0, 10));
  for (let n = 10; n < 210; n += 20) await ui.items('master', many(n, n + 20));
  const loose = await ui.page.evaluate((s) => document.querySelectorAll(`${s}-inner > .msg`).length, scroller);
  assert.ok(loose <= 100, `${loose} outside a box`);
  await ui.items('master', [said(210), said(3, { text: 'Message 3. Corrigé.' } as Partial<ChatItem>), said(211)]);
  assert.deepEqual(await drawn(), Array.from({ length: 212 }, (_, i) => i));
  assert.match((await ui.page.locator(`${scroller} .msg-assistant`).nth(3).textContent()) ?? '', /Corrigé/);
});

test('a message filed late under the topic in view takes its place among the older ones', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export')] });
  await ui.items('master', many(0, 300).map((item, i) => (i === 20 ? item : { ...item, topic: 'export' })), true);
  await ui.page.click('.topic[data-topic="export"]');
  await wheel(0);
  await hasText('Message 0.');
  assert.equal((await drawn()).includes(20), false);
  await ui.items('master', [said(20, { topic: 'export' })]);
  assert.deepEqual((await drawn()).slice(18, 23), [18, 19, 20, 21, 22]);
  await ui.items('master', [said(20)]);
  assert.deepEqual((await drawn()).slice(18, 22), [18, 19, 21, 22]);
  await ui.page.click('.topic-all');
});

/** The message at the top of the view, and how far from the top it starts. */
const reading = () =>
  ui.page.evaluate((s) => {
    const box = document.querySelector(s) as HTMLElement;
    const { top } = box.getBoundingClientRect();
    const first = [...box.querySelectorAll('.msg-assistant')].find((el) => el.getBoundingClientRect().bottom > top) as HTMLElement;
    return { n: Number(/Message (\d+)/.exec(first.textContent ?? '')?.[1]), offset: Math.round(first.getBoundingClientRect().top - top) };
  }, scroller);
/** Two frames: the scroll event has come and the boxes near are drawn. */
const settled = () => ui.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60)))));
const near = (a: { n: number; offset: number }, b: { n: number; offset: number }) => assert.ok(a.n === b.n && Math.abs(a.offset - b.offset) <= 1, `${JSON.stringify(a)} then ${JSON.stringify(b)}`);
const jump = () => ui.page.evaluate(() => { const b = document.querySelector('#pane-master .chat-jump') as HTMLElement; return b.checkVisibility() ? (b.textContent ?? '') : ''; });

test('one finds the place one was reading again: another topic and back, whole conversation sent again, oldest gone', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export')] });
  await ui.items('master', many(0, 600).map((item, i) => (i % 2 ? item : { ...item, topic: 'export' })), true);
  await wheel(9000);
  await settled();
  const all = await reading();
  await ui.page.click('.topic[data-topic="export"]');
  await wheel(3000);
  await settled();
  const filed = await reading();
  await ui.page.click('.topic-all');
  await settled();
  near(all, await reading());
  await ui.page.click('.topic[data-topic="export"]');
  await settled();
  near(filed, await reading());
  await ui.page.click('.topic-all');
  await ui.items('master', many(0, 620).map((item, i) => (i % 2 ? item : { ...item, topic: 'export' })), true);
  await settled();
  near(all, await reading());
  await ui.gone('master', many(0, 60).map((m) => m.id));
  await settled();
  near(all, await reading());
  // At the very top, where the browser holds nothing: older ones that come back push nothing.
  await wheel(0);
  await settled();
  const top = await reading();
  assert.equal(top.n, 60);
  const offset = () => ui.page.evaluate((s) => {
    const el = [...document.querySelectorAll(`${s} .msg-assistant`)].find((m) => m.textContent?.startsWith('Message 60.')) as HTMLElement;
    return Math.round(el.getBoundingClientRect().top - (document.querySelector(s) as HTMLElement).getBoundingClientRect().top);
  }, scroller);
  await ui.items('master', many(0, 620), true);
  await settled();
  near(top, { n: 60, offset: await offset() });
});

test('one comes back to the middle of a long message, and what came meanwhile is still said', async () => {
  await ui.snapshot({ topics: [topic('essai', 'Essai'), topic('autre', 'Autre')] });
  const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
  for (const [at, count] of [[95, 100], [20, 200]]) {
    await ui.items('master', many(0, count, { topic: 'essai' }).map((item, i) => (i === at ? { ...item, text: long } : item)), true);
    await ui.page.click('.topic[data-topic="essai"]');
    await settled();
    const middle = () => ui.page.evaluate((s) => {
      const p = [...document.querySelectorAll(`${s} p`)].find((el) => el.textContent === 'Paragraph 40.');
      return p ? Math.round(p.getBoundingClientRect().top - (document.querySelector(s) as HTMLElement).getBoundingClientRect().top) : null;
    }, scroller);
    await wheel(0);
    await settled();
    await ui.page.evaluate((s) => [...document.querySelectorAll(`${s} p`)].find((el) => el.textContent === 'Paragraph 40.')?.scrollIntoView(), scroller);
    await settled();
    await ui.items('master', [said(count, { topic: 'essai' })]);
    assert.equal(await jump(), 'Nouveaux messages');
    const before = await middle();
    await ui.page.click('.topic[data-topic="autre"]');
    await settled();
    await ui.page.click('.topic[data-topic="essai"]');
    await settled();
    assert.ok(Math.abs((await middle() ?? 1e6) - (before ?? 0)) <= 1, `${before} then ${await middle()}`);
    assert.equal(await jump(), 'Nouveaux messages');
    await ui.page.click('.topic-all');
  }
});

test('the button says when messages came while one reads higher up, not for steps, and leads to them', async () => {
  await ui.snapshot({ topics: [topic('compta', 'Compta'), topic('autre', 'Autre')] });
  await ui.items('master', many(0, 200, { topic: 'compta' }), true);
  await ui.page.click('.topic[data-topic="compta"]');
  await settled();
  assert.equal(await jump(), '');
  await wheel(1000);
  await settled();
  assert.equal(await jump(), 'Aller à la fin');
  await ui.items('master', [{ kind: 'tool', id: 't1', name: 'Commande', summary: 'ls', detail: '', diff: false, result: 'ok', isError: false, topic: 'compta' }]);
  assert.equal(await jump(), 'Aller à la fin');
  await ui.page.click('.topic[data-topic="autre"]');
  await ui.items('master', [said(200, { topic: 'compta' })]);
  await ui.page.click('.topic[data-topic="compta"]');
  await settled();
  assert.equal(await jump(), 'Nouveaux messages');
  await ui.page.click('#pane-master .chat-jump');
  await settled();
  assert.equal(await jump(), '');
  assert.ok(await ui.page.evaluate((s) => { const c = document.querySelector(s) as HTMLElement; return c.scrollHeight - c.scrollTop - c.clientHeight < 2; }, scroller));
  await ui.page.click('.topic-all');
});

const text = (selector: string) => ui.page.evaluate((s) => [...document.querySelectorAll<HTMLElement>(s)].filter((el) => el.checkVisibility()).map((el) => el.textContent), selector);
const badges = async () => [...(await text('.topic-all .topic-badge')), ...(await text('.topic[data-topic] .topic-badge')), ...(await text('.ph-speedrun .ph-count'))];

test('what waits is counted from the cards, the same on the topics and on the Speedrun button, the mode off', async () => {
  const cards = [card(1, 'Je fusionne ?', { topic: 'compta' }), card(2, 'Je publie ?', { topic: 'compta', source: 'topic' }), card(3, 'Je range ?'), card(4, 'hub demande : Bash', { source: 'permission', kind: 'permission', topic: 'compta' }), card(5, 'hub-x demande : Bash', { source: 'permission', kind: 'permission', worker: 'hub-x', topic: 'compta' })];
  await ui.snapshot({ topics: [topic('compta', 'Compta', { awaiting: true, question: 'Je publie ?' })], decisions: cards });
  assert.deepEqual(await badges(), ['4', '3', '4']);
  await ui.snapshot({ decisions: [card(1, 'Je fusionne ?', { topic: 'compta' })] });
  assert.deepEqual(await badges(), ['1', '1', '1']);
  await ui.snapshot({ decisions: [] });
  assert.deepEqual(await badges(), []);
});

test('a topic shows the questions it waits on; "Répondre" opens their answers, and the way back leaves the mode off', async () => {
  await ui.snapshot({ topics: [topic('compta', 'Compta')], decisions: [card(1, 'Je fusionne ?', { topic: 'compta' }), card(2, 'Je range ?')] });
  await ui.items('master', [{ kind: 'notice', id: 'n2', text: 'Carte #2 : Je range ?', tone: 'info', card: 2 }], true);
  assert.deepEqual(await text('#pane-master .ask-text'), []);
  assert.equal((await text('.notice .notice-action')).length, 1);
  await ui.page.click('.topic[data-topic="compta"]');
  assert.deepEqual(await text('#pane-master .ask-text'), ['Je fusionne ?']);
  await ui.page.click('#pane-master .ask-row .btn');
  assert.deepEqual(await text('.sr-row[aria-current] .sr-question'), ['Je fusionne ?']);
  assert.deepEqual(await text('#pane-master .composer-box'), []);
  await ui.page.keyboard.press('m');
  assert.deepEqual(await text('.sr-question'), []);
  assert.match(await focused(), /composer-input/);
  const speedrun = () => ui.page.evaluate(async () => (await (window as unknown as { hub: { getSettings(): Promise<{ settings: { speedrun: boolean } }> } }).hub.getSettings()).settings.speedrun);
  assert.equal(await speedrun(), false);
  await ui.page.click('.topic-all');
  await ui.page.click('.notice .notice-action');
  assert.deepEqual(await text('.sr-row[aria-current] .sr-question'), ['Je range ?']);
  await ui.page.keyboard.press('m');
  // Answered: neither its line nor its topic asks any more.
  await ui.snapshot({ decisions: [] });
  assert.equal((await text('.notice .notice-action')).length, 0);
  await ui.page.click('.topic[data-topic="compta"]');
  assert.deepEqual(await text('#pane-master .ask-text'), []);
  await ui.page.click('.topic-all');
});

test('a click on a notification opens the topic it is about', async () => {
  await ui.snapshot({ topics: [topic('compta', 'Compta')], decisions: [] });
  const shown = () => ui.page.getAttribute('.topic[aria-current="true"]', 'data-topic');
  const open = async (about: string | null) => {
    await ui.app.evaluate(({ BrowserWindow }, args) => BrowserWindow.getAllWindows()[0].webContents.send('hub:open-session', ...args), ['master', about]);
    await settled();
  };
  await open('compta');
  assert.equal(await shown(), 'compta');
  // Asked on no topic, or on one deleted since: the whole conversation.
  await open(null);
  assert.equal(await shown(), null);
});

const input = '#pane-master .composer-input';
const files = '#pane-master .attach';
const open = (id: string | null) => ui.page.click(id ? `.topic[data-topic="${id}"]` : '.topic[data-nav="all"]');
const field = () => ui.page.inputValue(input);

test('each topic keeps what is being written in it, files too, through a reload; a topic that goes gives its text back', async () => {
  const topics = [topic('export', 'Export'), topic('entretien', 'Entretien')];
  await ui.snapshot({ topics });
  await open(null);
  await ui.page.fill(input, 'Pour tous');
  await open('export');
  assert.equal(await field(), '');
  await ui.page.fill(input, "Pour l'export");
  await ui.page.setInputFiles('#pane-master input[type="file"]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await ui.page.waitForSelector(files);
  await open('entretien');
  assert.deepEqual([await field(), await ui.page.locator(files).count()], ['', 0]);
  await open(null);
  assert.equal(await field(), 'Pour tous');
  await open('export');
  assert.deepEqual([await field(), await ui.page.locator(files).count()], ["Pour l'export", 1]);
  await ui.page.waitForTimeout(400);
  await ui.page.reload();
  await ui.page.waitForSelector(input);
  await ui.snapshot({ topics });
  await open('export');
  assert.equal(await field(), "Pour l'export");
  await ui.snapshot({ topics: [topics[1]] });
  assert.equal(await field(), "Pour tous\n\nPour l'export");
  await ui.page.fill(input, '');
});

const tool = (id: string, over: object = {}) => ({ kind: 'tool', id, name: 'Lecture', summary: 'a.ts', detail: 'Lire a.ts', diff: false, result: 'ok', isError: false, ...over }) as ChatItem;
const lines = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s}-inner > :is(.msg, .step)`)].map((el) => (el.querySelector('summary') ?? el).textContent), scroller);

test('finished steps fold on one line as others follow, a failure keeps its own; what one opened stays open', async () => {
  await ui.snapshot({ topics: [] });
  await ui.items('master', [], true);
  await ui.items('master', [tool('a'), tool('b'), tool('c')]);
  assert.equal((await lines()).length, 3);
  await ui.page.click(`${scroller} .step[data-key="b"] summary`);
  await ui.items('master', [tool('d', { result: null })]);
  assert.deepEqual(await lines(), ['3 étapesLecture ×3', 'Lecturea.ts']);
  // One of its steps was open: so is the run, and that step in it.
  assert.ok(await ui.page.locator(`${scroller} .run[open] .step[data-key="b"][open]`).isVisible());
  await ui.items('master', [tool('d', { result: 'non', isError: true })]);
  await ui.items('master', [tool('e'), said(1)]);
  assert.deepEqual((await lines()).slice(0, 3), ['3 étapesLecture ×3', 'Lecturea.ts', 'Lecturea.ts']);
  assert.equal(await ui.page.locator(`${scroller}-inner > .tool.error`).count(), 1);
  await ui.page.click(`${scroller} .run > summary`);
  await ui.items('master', [tool('a', { result: 'autre' })]);
  await ui.page.waitForSelector(`${scroller} .run:not([open])`);
  // From the keyboard: the run, then each of its steps, as they were alone.
  await ui.page.focus(`${scroller} .run > summary`);
  await ui.page.keyboard.press('Enter');
  await ui.page.waitForSelector(`${scroller} .run[open] .step`);
  assert.equal(await ui.page.locator(`${scroller} .run > .step-body > .step`).count(), 3);
  await ui.page.keyboard.press('Tab');
  await ui.page.keyboard.press('Enter');
  assert.match((await ui.page.locator(`${scroller} .run .step[data-key="a"][open] .step-body`).textContent()) ?? '', /Lire a\.ts.*autre/s);
  await ui.page.keyboard.press('Shift+Tab');
  await ui.page.keyboard.press('Enter');
  assert.equal(await ui.page.locator(`${scroller} .run[open]`).count(), 0);
});

test('a long report shows its first lines and opens; one that asks something is whole; a round takes one line', async () => {
  const long = 'Export terminé.\n\n' + 'Le fichier est écrit et relu. '.repeat(60);
  const report = (id: string, text: string) => ({ kind: 'peer', id, from: 'hub-export', text }) as ChatItem;
  await ui.items('master', [], true);
  await ui.items('master', [report('long', long), report('ask', `${long}\n\nJe publie ?`), { kind: 'peer', id: 'round', from: 'hub', text: 'Regarde les workers.', auto: 'round', at: Date.now() } as ChatItem]);
  assert.equal(await ui.page.locator(`${scroller} .msg-peer.folded`).count(), 1);
  const height = () => ui.page.evaluate((s) => (document.querySelector(`${s} .msg-peer`) as HTMLElement).offsetHeight, scroller);
  const before = await height();
  await ui.page.click(`${scroller} .peer-more`);
  const opened = await height();
  assert.ok(opened > before + 50, `${before} px folded, ${opened} px opened`);
  assert.equal(await ui.page.getAttribute(`${scroller} .peer-more`, 'aria-expanded'), 'true');
  assert.match((await lines()).at(-1) ?? '', /^Ronde de \d\d:\d\d$/);
});

/** Main's answer to a request for older messages: pages of this list, `size` at a time, the last `misses` requests aside. */
const older = (items: ChatItem[], size: number, misses = 0) =>
  ui.app.evaluate(({ ipcMain }, [all, n, fails]) => {
    let left = fails as number;
    ipcMain.removeHandler('hub:older');
    ipcMain.handle('hub:older', async (_e, _id: string, about: string | null, from: { before: number } | null) => {
      await new Promise((r) => setTimeout(r, 150));
      if (left-- > 0) return null;
      const mine = (all as { topic?: string }[]).slice(0, from?.before);
      const at = Math.max(0, mine.length - (n as number));
      return { items: mine.slice(at).filter((i) => !about || i.topic === about), next: at ? { conversation: 'c', before: at } : null };
    });
  }, [items, size, misses] as const);

test('older messages come as one scrolls up to them, in order, and what one reads stays in place', async () => {
  await ui.snapshot({ topics: [] });
  await older(many(0, 300), 100);
  await ui.items('master', many(300, 400), true);
  assert.ok(!(await drawn()).includes(299));
  await wheel(0);
  await hasText('Message 300.');
  const top = () => ui.page.evaluate((s) => [...document.querySelectorAll(`${s} .msg-assistant`)].find((el) => el.textContent?.includes('Message 300.'))?.getBoundingClientRect().top ?? 0, scroller);
  const before = await top();
  assert.ok(!(await drawn()).includes(299));
  await hasText('Message 299.');
  assert.ok(Math.abs((await top()) - before) < 2, `moved from ${before} to ${await top()}`);
  for (let i = 0; i < 6; i++) {
    await wheel(0);
    await ui.page.waitForTimeout(200);
  }
  await hasText('Message 0.');
  const all = await drawn();
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(all, [...all].sort((a, b) => a - b));
  assert.ok(await ui.page.locator('#pane-master .chat-more').isHidden());
});

test('a topic with nothing recent finds its older messages; "nothing" is said once all was read; a failure can be tried again', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export'), topic('vide', 'Vide')] });
  await older(many(0, 200).map((item, i) => (i < 5 ? { ...item, topic: 'export' } : item)), 50);
  await ui.items('master', many(200, 210), true);
  await open('export');
  await hasText('Message 0.');
  assert.deepEqual(await drawn(), [0, 1, 2, 3, 4]);
  await open('vide');
  await ui.page.waitForSelector('#pane-master .chat-empty', { state: 'visible' });
  await older(many(0, 5).map((item) => ({ ...item, topic: 'vide' })), 50, 1);
  await ui.items('master', many(200, 210), true);
  await ui.page.click('#pane-master .chat-more button');
  await hasText('Message 4.');
  await older([], 50);
});

test('what was read above does not outlive its place: the oldest leave while another topic is in view, a reply is taken back', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export')] });
  await older(many(0, 30), 50);
  await ui.items('master', many(30, 130), true);
  await wheel(0);
  await hasText('Message 0.');
  // A reply that was an error's wording: it goes, it does not join what is above.
  await wheel(400);
  await ui.items('master', [said(130)]);
  await ui.gone('master', ['m130'], false);
  assert.ok(!(await drawn()).includes(130));
  await open('export');
  await older(many(0, 60), 60);
  await ui.gone('master', many(30, 60).map((m) => m.id));
  await open('');
  await wheel(0);
  await hasText('Message 0.');
  for (let i = 0; i < 4; i++) {
    await wheel(0);
    await ui.page.waitForTimeout(120);
  }
  assert.deepEqual((await drawn()).slice(0, 100), Array.from({ length: 100 }, (_, i) => i));
});

test('a message says it waits until the agent has read it', async () => {
  await ui.snapshot({ topics: [] });
  const state = await ui.page.evaluate(() => new Promise<HubSnapshot>((done) => {
    const { hub } = window as unknown as { hub: { onSnapshot(cb: (wire: HubSnapshot) => void): void; ready(): void } };
    // A session that did not change travels as its id: the whole ones answer ready().
    hub.onSnapshot((wire) => wire.sessions.every((x) => typeof x === 'object') && done(wire));
    hub.ready();
  }));
  const master = (waiting?: string[]) => ui.send('hub:snapshot', { ...state, sessions: state.sessions.map((s) => (s.id === 'master' ? { ...s, waiting } : s)) });
  await ui.items('master', ['user-1', 'user-2'].map((id) => ({ kind: 'user', id, text: `Demande ${id}`, images: [] }) as ChatItem), true);
  await master(['user-2']);
  await ui.page.waitForSelector(`${scroller} .user-wait`);
  assert.deepEqual(await ui.page.locator(`${scroller} .msg-user`).allTextContents(), ['Demande user-1', 'Demande user-2En attente']);
  await master();
  await ui.page.waitForSelector(`${scroller} .user-wait`, { state: 'detached' });
});

const found = () => ui.page.evaluate(() => {
  const at = [...(CSS.highlights.get('find-at')?.values() ?? [])][0] as Range | undefined;
  const pane = document.querySelector('#pane-master .chat') as HTMLElement;
  if (!at) return null;
  const [box, view] = [at.getBoundingClientRect(), pane.getBoundingClientRect()];
  return { text: at.toString(), row: at.startContainer.parentElement?.closest('[data-key]:not(.run), .msg')?.textContent?.slice(0, 11) ?? '', seen: box.height > 0 && box.top >= view.top + 50 && box.bottom <= view.bottom };
});
const count = async (text: string) => {
  await ui.page.waitForFunction((want) => document.querySelector('#pane-master .find-count')?.textContent === want, text);
  await ui.page.waitForTimeout(80);
};

test('Ctrl+F finds what is folded and opens it, from the newest up, then in the older messages on the disk', async () => {
  await ui.snapshot({ topics: [] });
  await older([...many(0, 60), said(60, { text: 'Un vieux Déploiement.' } as Partial<ChatItem>), ...many(61, 120)], 40);
  const output = `${'ligne\n'.repeat(200)}déploiement terminé\n${'ligne\n'.repeat(200)}`;
  const report = `Export terminé.\n\n${'Le fichier est écrit et relu. '.repeat(60)}\n\nPuis **déploie**ment.`;
  await ui.items('master', [], true);
  await ui.items('master', [...many(120, 220), tool('a'), tool('b', { result: output }), tool('c'), ...many(221, 320), { kind: 'peer', id: 'r', from: 'hub-export', text: report } as ChatItem, ...many(321, 330)]);
  await ui.page.focus('#pane-master .composer-input');
  await ui.page.keyboard.press('ControlOrMeta+f');
  assert.match(await focused(), /find-input/);
  await ui.page.keyboard.type('deploiement');
  await count('1 sur 2+');
  assert.deepEqual(await found(), { text: 'déploiement', row: 'Message de ', seen: true });
  assert.equal(await ui.page.locator(`${scroller} .msg-peer.folded`).count(), 0);
  await ui.page.keyboard.press('Enter');
  await count('2 sur 2+');
  assert.deepEqual(await found(), { text: 'déploiement', row: 'Lecturea.ts', seen: true });
  assert.ok(await ui.page.locator(`${scroller} .run[open] .step[data-key="b"][open]`).isVisible());
  await ui.page.keyboard.press('Enter');
  await count('3 sur 3+');
  assert.deepEqual(await found(), { text: 'Déploiement', row: 'Un vieux Dé', seen: true });
  await ui.page.keyboard.press('Enter');
  await count('1 sur 3');
  await ui.page.keyboard.press('Shift+Enter');
  await count('3 sur 3');
  await ui.page.fill('#pane-master .find-input', 'introuvable');
  await count('Aucun résultat');
  await ui.items('master', many(0, 5), true);
  await older([], 50, 99);
  await ui.page.fill('#pane-master .find-input', 'ailleurs');
  await count('Anciens messages illisibles');
  await ui.page.keyboard.press('Escape');
  assert.ok(await ui.page.locator('#pane-master .find').isHidden());
  assert.match(await focused(), /composer-input/);
  // The last message, taller than the view: at its first lines, not at the end.
  await ui.items('master', [...many(0, 40), { kind: 'peer', id: 'tall', from: 'hub-export', text: `Début du récit.\n\n${'- Un point.\n'.repeat(80)}` } as ChatItem], true);
  await ui.page.keyboard.press('ControlOrMeta+f');
  await ui.page.keyboard.type('récit');
  await count('1 sur 1+');
  await ui.page.waitForTimeout(200);
  assert.deepEqual(await found(), { text: 'récit', row: 'Message de ', seen: true });
  await ui.page.keyboard.press('Escape');
  await older([], 50);
});

test('the palette leads to topics, Speedrun, a sketch and past decisions', async () => {
  await ui.snapshot({ topics: [topic('export', 'Export'), topic('site', 'Site')] });
  const past = (id: number, over: object) => ({ id, title: `Question ${id} ?`, context: [], topic: '', topicTitle: '', worker: '', reply: '', note: '', at: 1_700_000_000_000 + id, decided: true, answer: 'Oui', ...over });
  await ui.answer('decisions:past', [past(2, { title: 'Quel ton ?', topic: 'site', topicTitle: 'Site', answer: '', reply: 'Plus simple.' }), past(1, { decided: false, answer: '', note: 'Réglé autrement.' })]);
  const run = async (words: string) => {
    await ui.page.keyboard.press('ControlOrMeta+k');
    await ui.page.keyboard.type(words);
    await ui.page.keyboard.press('Enter');
  };
  await run('sujet export');
  assert.equal(await ui.page.getAttribute('.topic[aria-current="true"]', 'data-topic'), 'export');
  await run('croquis');
  await ui.page.waitForSelector('.sketch-overlay', { state: 'visible' });
  await ui.page.keyboard.press('Escape');
  await run('speedrun');
  await ui.page.waitForSelector('.speedrun', { state: 'visible' });
  await run('speedrun');
  await ui.page.waitForSelector('.speedrun', { state: 'hidden' });
  await run('décisions passées');
  await ui.page.waitForSelector('.past-row');
  assert.deepEqual(await ui.page.locator('.past-row .past-question').allTextContents(), ['Quel ton ?', 'Question 1 ?']);
  await ui.page.keyboard.type('simple');
  assert.equal(await ui.page.locator('.past-row').count(), 1);
  await ui.page.click('.past-topic');
  await ui.page.waitForSelector('#past', { state: 'hidden' });
  assert.equal(await ui.page.getAttribute('.topic[aria-current="true"]', 'data-topic'), 'site');
});

test('the search bar keeps its buttons in the narrowest column', async () => {
  await ui.snapshot({ topics: [topic('compta', 'Compta')] });
  await ui.items('master', many(0, 30), true);
  await ui.page.click('#pane-master .composer-input');
  await ui.page.keyboard.press('ControlOrMeta+f');
  await ui.page.keyboard.type('Message');
  await ui.page.waitForFunction(() => /\d/.test(document.querySelector('#pane-master .find-count')?.textContent ?? ''));
  const out = await ui.page.evaluate(() => {
    const over = document.querySelector('#pane-master .find') as HTMLElement;
    over.style.width = '205px';
    const bar = over.querySelector('.find-bar') as HTMLElement;
    const { right } = bar.getBoundingClientRect();
    const cut = [...bar.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().right > right || b.getBoundingClientRect().width < 20).length;
    over.style.width = '';
    return cut;
  });
  assert.equal(out, 0);
  await ui.page.keyboard.press('Escape');
});
