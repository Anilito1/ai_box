import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { resolve } from 'node:path';
import { startApp, topic, type TestApp } from './testApp';

// A capture of the screen, from the button to the conversation, in the built app. A test instance gives a made-up
// picture (1440 x 900) in place of the screen: neither the user's screen nor their keys are touched.

let ui: TestApp;
before(async () => void (ui = await startApp()), { timeout: 90_000 });
after(() => ui?.quit());

const button = '#pane-master .cbtn-capture';
const resize = async (w: number, h: number) => {
  await ui.app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height), [w, h] as const);
  // The system may give a little more than asked (the window's own least size, its borders).
  await ui.page.waitForFunction((height) => Math.abs(window.innerHeight - height) < 30, h);
  // The page hears of it with the next frame, after its height reads the new one.
  await ui.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};
/** The picture shown, and whether the window's last row is in sight. */
const shown = () =>
  ui.page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const [card, foot, stage] = ['.sketch-card', '.sketch-foot', '.sketch-stage'].map(box);
    return { width: Math.round(stage.width), whole: foot.bottom <= card.bottom + 1 && card.bottom <= window.innerHeight };
  });
const draw = async () => {
  const at = (await ui.page.locator('.sketch-stage').boundingBox())!;
  await ui.page.mouse.move(at.x + 40, at.y + 40);
  await ui.page.mouse.down();
  await ui.page.mouse.move(at.x + 160, at.y + 90, { steps: 4 });
  await ui.page.mouse.up();
};

test('a capture is drawn on, follows the size of the window, and is sent at its own size with its message', async () => {
  await resize(1400, 860);
  await ui.page.click(button);
  await ui.page.waitForSelector('.sketch-card');
  await draw();
  const large = await shown();
  assert.ok(large.whole, 'the buttons are in sight');
  await resize(1000, 620);
  const small = await shown();
  assert.ok(small.width < large.width, `${small.width} after ${large.width}`);
  assert.ok(small.whole, 'the buttons stay in sight in a smaller window');
  await resize(1400, 860);
  const again = await shown();
  assert.ok(again.width > small.width && again.whole, 'and the picture grows back with it');
  await ui.page.fill('.capture-message', 'Regarde le graphique');
  await ui.page.press('.capture-message', 'Enter');
  await ui.page.waitForFunction(() => document.querySelector('#pane-master .chat')?.textContent?.includes('Regarde le graphique'));
  await ui.page.waitForFunction(() => !document.querySelector('.sketch-card'));
  const sent = () => ui.page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('#pane-master .chat img')].map((i) => [i.naturalWidth, i.naturalHeight]));
  await ui.page.waitForFunction(() => (document.querySelector('#pane-master .chat img') as HTMLImageElement | null)?.naturalWidth);
  assert.deepEqual(await sent(), [[1440, 900]]);
});

test('Escape closes the capture, and nothing is sent nor attached', async () => {
  const before = await ui.page.locator('#pane-master .chat img').count();
  await ui.page.click(button);
  await ui.page.waitForSelector('.sketch-card');
  await ui.page.keyboard.press('Escape');
  await ui.page.waitForFunction(() => !document.querySelector('.sketch-card'));
  assert.equal(await ui.page.locator('#pane-master .chat img').count(), before);
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 0);
});

const open = async () => {
  await ui.page.click(button);
  await ui.page.waitForSelector('.sketch-card');
};
const closed = () => ui.page.waitForFunction(() => !document.querySelector('.sketch-card'));
const target = () => ui.page.evaluate(() => (document.querySelector('.capture-to select') as HTMLSelectElement).selectedOptions[0]?.textContent);
const refusal = async () => {
  await ui.page.waitForSelector('.sketch-hint.error');
  return ui.page.evaluate(() => document.querySelector('.sketch-hint')?.textContent ?? '');
};
const [quote, logo] = [topic('devis', 'Devis'), topic('logo', 'Logo')];

test('a capture goes to the topic its window names, whatever is shown behind meanwhile', async () => {
  await ui.record('session:send');
  await ui.snapshot({ topics: [quote, logo] });
  await ui.page.click('.topic[data-topic="devis"]');
  await open();
  assert.match((await target()) ?? '', /Devis/);
  // A click on a notification about another topic.
  await ui.send('hub:open-session', 'master', 'logo');
  await ui.page.waitForSelector('.topic[data-topic="logo"][aria-current="true"]');
  await ui.page.fill('.capture-message', 'Pour le devis');
  await ui.page.press('.capture-message', 'Enter');
  await closed();
  const [sent] = await ui.recorded('session:send');
  assert.deepEqual([sent[0], sent[1], sent[3]], ['master', 'Pour le devis', 'devis']);
  assert.equal(await ui.page.locator('.topic[data-topic="devis"][aria-current="true"]').count(), 1, 'where it went is shown');

  // The same for the message field: each topic has its own draft.
  await open();
  await ui.send('hub:open-session', 'master', 'logo');
  await ui.page.waitForSelector('.topic[data-topic="logo"][aria-current="true"]');
  await ui.page.click('[data-track="capture.attach"]');
  await closed();
  assert.equal(await ui.page.locator('.topic[data-topic="devis"][aria-current="true"]').count(), 1);
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 1);
  await ui.page.click('#pane-master .attach-remove');
});

test('a topic deleted while its capture is drawn on is said: nothing leaves until the user agrees to the new place', async () => {
  await ui.record('session:send');
  await ui.snapshot({ topics: [quote, logo] });
  await ui.page.click('.topic[data-topic="devis"]');
  await open();
  await ui.snapshot({ topics: [logo] });
  await ui.page.press('.capture-message', 'Enter');
  assert.match(await refusal(), /n’est plus là/);
  assert.deepEqual(await ui.recorded('session:send'), []);
  assert.doesNotMatch((await target()) ?? '', /Devis/);
  await ui.page.press('.capture-message', 'Enter');
  await closed();
  const [sent] = await ui.recorded('session:send');
  assert.deepEqual([sent[0], sent[3]], ['master', null]);
  await ui.snapshot({ topics: [] });
});

test('a draft that is full keeps the capture in its window, and says why', async () => {
  const files = Array.from({ length: 10 }, (_, i) => ({ name: `note-${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from('synthetic') }));
  await ui.page.locator('#pane-master input[type="file"]').setInputFiles(files);
  await ui.page.waitForFunction(() => document.querySelectorAll('#pane-master .attach-remove').length === 10);
  await open();
  await draw();
  await ui.page.fill('.capture-message', 'Avec le dessin');
  await ui.page.click('[data-track="capture.attach"]');
  assert.match(await refusal(), /10/);
  assert.equal(await ui.page.inputValue('.capture-message'), 'Avec le dessin');
  assert.equal(await ui.page.inputValue('#pane-master .composer-input'), '', 'the words wait with it');
  // One less: there is room.
  await ui.page.evaluate(() => (document.querySelector('#pane-master .attach-remove') as HTMLElement).click());
  await ui.page.click('[data-track="capture.attach"]');
  await closed();
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 10);
  assert.equal(await ui.page.inputValue('#pane-master .composer-input'), 'Avec le dessin');
  // The plain sketch too.
  await ui.page.click('#pane-master .composer-bar [aria-haspopup="dialog"]:not(.cbtn-capture)');
  await ui.page.waitForSelector('.sketch-card');
  await draw();
  await ui.page.keyboard.press('Enter');
  assert.match(await refusal(), /10/);
  await ui.page.keyboard.press('Escape');
  await closed();
});

/** The next picture read for a draft waits until `read`: what happens meanwhile can be tried. */
const hold = () =>
  ui.page.evaluate(() => {
    const w = window as unknown as { createImageBitmap: (...a: unknown[]) => Promise<ImageBitmap>; letRead?: () => void };
    const real = w.createImageBitmap.bind(window);
    w.createImageBitmap = (...a) => {
      w.createImageBitmap = real;
      return new Promise((resolve, reject) => (w.letRead = () => void real(...a).then(resolve, reject)));
    };
  });
const held = () => ui.page.waitForFunction(() => 'letRead' in window);
const read = async () => {
  await ui.page.evaluate(() => {
    const w = window as unknown as { letRead?: () => void };
    w.letRead?.();
    delete w.letRead;
  });
  // The send button says so as long as an attachment is being read.
  await ui.page.waitForFunction(() => {
    const send = document.querySelector('#pane-master .composer .send') as HTMLElement;
    return !(send.title || send.dataset.tip || '').startsWith('Préparation');
  });
};

test('closed while its picture is being read, a capture or a sketch stays out of the draft', async () => {
  await ui.snapshot({ topics: [] });
  // An empty draft: what an earlier test left in it goes.
  await ui.page.evaluate(() => {
    for (let left; (left = document.querySelector<HTMLElement>('#pane-master .attach-remove')); ) left.click();
  });
  await ui.page.fill('#pane-master .composer-input', '');
  await open();
  await ui.page.fill('.capture-message', 'Trop tard');
  await hold();
  await ui.page.click('[data-track="capture.attach"]');
  await held();
  await ui.page.keyboard.press('Escape');
  await closed();
  await read();
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 0);
  assert.equal(await ui.page.inputValue('#pane-master .composer-input'), '');

  await ui.page.click('#pane-master .composer-bar [aria-haspopup="dialog"]:not(.cbtn-capture)');
  await ui.page.waitForSelector('.sketch-card');
  await draw();
  await hold();
  await ui.page.keyboard.press('Enter');
  await held();
  await ui.page.keyboard.press('Escape');
  await closed();
  await read();
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 0);
});

test('another topic shown while the picture is being read: the capture and its words join the same draft', async () => {
  await ui.snapshot({ topics: [quote, logo] });
  await ui.page.click('.topic[data-topic="devis"]');
  await open();
  await ui.page.fill('.capture-message', 'Pour le devis');
  await hold();
  await ui.page.click('[data-track="capture.attach"]');
  await held();
  await ui.send('hub:open-session', 'master', 'logo');
  await ui.page.waitForSelector('.topic[data-topic="logo"][aria-current="true"]');
  await read();
  await closed();
  assert.equal(await ui.page.inputValue('#pane-master .composer-input'), '', 'nothing in the topic shown');
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 0);
  await ui.page.click('.topic[data-topic="devis"]');
  await ui.page.waitForSelector('.topic[data-topic="devis"][aria-current="true"]');
  assert.equal(await ui.page.inputValue('#pane-master .composer-input'), 'Pour le devis');
  assert.equal(await ui.page.locator('#pane-master .attach-remove').count(), 1);
  await ui.page.click('#pane-master .attach-remove');
  await ui.page.fill('#pane-master .composer-input', '');
  await ui.snapshot({ topics: [] });
});

test('over a screen: the right button gives up once released, in the middle of a zone too', async () => {
  // The selection page alone, on a made-up picture, in a window out of sight.
  const shown = ui.app.waitForEvent('window');
  await ui.app.evaluate(({ BrowserWindow }, [page, preload]) => {
    const win = new BrowserWindow({ x: -4000, y: -4000, width: 600, height: 400, show: false, frame: false, webPreferences: { preload, contextIsolation: true, sandbox: true } });
    const said: string[] = ((globalThis as unknown as { overSaid: string[] }).overSaid = []);
    for (const what of ['zone', 'screen', 'cancel']) win.webContents.ipc.on(`capture:${what}`, () => void said.push(what));
    win.webContents.ipc.on('capture:ready', () => win.webContents.send('capture:picture', { pixels: new Uint8Array(600 * 400 * 4).fill(120), width: 600, height: 400, hint: '' }));
    win.showInactive();
    void win.loadFile(page);
  }, [resolve('dist/renderer/capture.html'), resolve('dist/capture-preload.cjs')] as const);
  const over = await shown;
  // One selection is one window: a page of its own for each.
  const ready = () => over.waitForFunction(() => (document.getElementById('screen') as HTMLCanvasElement | null)?.width === 600);
  await ready();
  const said = () => ui.app.evaluate(() => (globalThis as unknown as { overSaid: string[] }).overSaid.splice(0));
  const { mouse } = over;

  await mouse.move(100, 100);
  await mouse.down({ button: 'right' });
  assert.deepEqual(await said(), [], 'still held: its release must not reach the application behind');
  await mouse.up({ button: 'right' });
  assert.deepEqual(await said(), ['cancel']);

  await over.reload();
  await ready();
  await mouse.move(100, 100);
  await mouse.down();
  await mouse.move(200, 180, { steps: 3 });
  assert.equal(await over.evaluate(() => document.body.classList.contains('dragging')), true);
  await mouse.down({ button: 'right' });
  await mouse.up();
  await mouse.move(260, 240, { steps: 3 });
  assert.equal(await over.evaluate(() => document.body.classList.contains('dragging')), false, 'no zone follows the mouse any more');
  await mouse.up({ button: 'right' });
  assert.deepEqual(await said(), ['cancel']);

  await over.reload();
  await ready();
  await mouse.move(100, 100);
  await mouse.down();
  await mouse.move(200, 180, { steps: 3 });
  await mouse.up();
  assert.deepEqual(await said(), ['zone'], 'a plain drag still picks its zone');
  await ui.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('capture.html'))?.destroy());
});

test('a black picture of the screen is said, with a way to try again, and does not open the window', async () => {
  await ui.answer('capture:pick', { ok: false, error: 'blank' });
  await ui.page.click(button);
  assert.match((await ui.page.locator('.news-toast').textContent()) ?? '', /toute noire/);
  assert.equal(await ui.page.locator('.sketch-card').count(), 0);
  assert.equal(await ui.page.locator('.news-toast [data-track="capture.retry"]').count(), 1);
});
