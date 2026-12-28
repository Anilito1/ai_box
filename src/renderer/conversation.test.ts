import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp, topic, type TestApp } from './testApp';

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
});
