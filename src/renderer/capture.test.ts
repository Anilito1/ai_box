import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp, type TestApp } from './testApp';

// A capture of the screen, from the button to the conversation, in the built app. scripts/ui-entry.cjs gives a made-up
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

test('a black picture of the screen is said, with a way to try again, and does not open the window', async () => {
  await ui.answer('capture:pick', { ok: false, error: 'blank' });
  await ui.page.click(button);
  assert.match((await ui.page.locator('.news-toast').textContent()) ?? '', /toute noire/);
  assert.equal(await ui.page.locator('.sketch-card').count(), 0);
  assert.equal(await ui.page.locator('.news-toast [data-track="capture.retry"]').count(), 1);
});
