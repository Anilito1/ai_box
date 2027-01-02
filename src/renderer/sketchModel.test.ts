import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alphaBounds, arrowHead, cropBox, farEnough, fitPage, haloOf, History, lineHeight, strokePath, textPlace, wrapText, type Op, type Page } from './sketchModel';

const pen = (x: number): Op => ({ kind: 'stroke', tool: 'pen', color: '#000', width: 2, points: [{ x, y: x }] });
const eraser: Op = { kind: 'stroke', tool: 'eraser', color: '', width: 8, points: [{ x: 1, y: 1 }] };

test('undo and redo walk the operations, and a new one drops what was undone', () => {
  const h = new History();
  assert.equal(h.canUndo, false);
  assert.equal(h.undo(), false);
  h.push(pen(1));
  h.push(pen(2));
  assert.ok(h.undo());
  assert.deepEqual(h.visible(), [pen(1)]);
  assert.ok(h.canRedo);
  assert.ok(h.redo());
  assert.deepEqual(h.visible(), [pen(1), pen(2)]);
  h.undo();
  h.push(pen(3));
  assert.equal(h.canRedo, false);
  assert.deepEqual(h.visible(), [pen(1), pen(3)]);
});

test('clearing all hides what came before and is undone like a stroke', () => {
  const h = new History();
  h.push(pen(1));
  h.push({ kind: 'clear' });
  assert.deepEqual(h.visible(), []);
  assert.equal(h.hasContent, false);
  h.push(pen(2));
  assert.deepEqual(h.visible(), [pen(2)]);
  h.undo();
  h.undo();
  assert.deepEqual(h.visible(), [pen(1)]);
});

test('an eraser alone is no content to attach', () => {
  const h = new History();
  h.push(eraser);
  assert.equal(h.hasContent, false);
  h.push(pen(1));
  assert.equal(h.hasContent, true);
});

test('a stroke curves through the midpoints, and keeps its first and last points', () => {
  assert.equal(strokePath([]), null);
  const one = strokePath([{ x: 3, y: 4 }]);
  assert.deepEqual(one, { start: { x: 3, y: 4 }, quads: [], end: { x: 3, y: 4 } });
  const path = strokePath([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 20, y: 10 },
  ]);
  assert.deepEqual(path?.quads, [
    { c: { x: 10, y: 0 }, to: { x: 10, y: 5 } },
    { c: { x: 10, y: 10 }, to: { x: 15, y: 10 } },
  ]);
  assert.deepEqual(path?.end, { x: 20, y: 10 });
});

test('points closer than a pixel are dropped', () => {
  assert.ok(farEnough(undefined, { x: 0, y: 0 }));
  assert.equal(farEnough({ x: 0, y: 0 }, { x: 0.5, y: 0.5 }), false);
  assert.ok(farEnough({ x: 0, y: 0 }, { x: 1, y: 0 }));
});

test("an arrow's head points back along the line, larger for a thicker line", () => {
  const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 2);
  assert.ok(a.x < 100 && b.x < 100);
  assert.ok(Math.abs(a.y + b.y) < 1e-9, 'symmetric around the line');
  const [thick] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 8);
  assert.ok(100 - thick.x > 100 - a.x);
});

test('the bounds cover every visible pixel and nothing else', () => {
  const w = 6;
  const h = 5;
  const data = new Uint8ClampedArray(w * h * 4);
  assert.equal(alphaBounds(data, w, h), null);
  const set = (x: number, y: number) => (data[(y * w + x) * 4 + 3] = 255);
  set(2, 1);
  assert.deepEqual(alphaBounds(data, w, h), { x: 2, y: 1, w: 1, h: 1 });
  set(4, 3);
  set(1, 2);
  assert.deepEqual(alphaBounds(data, w, h), { x: 1, y: 1, w: 4, h: 3 });
  set(5, 4);
  set(0, 0);
  assert.deepEqual(alphaBounds(data, w, h), { x: 0, y: 0, w: 6, h: 5 });
});

test('the crop adds the margin and stays inside the canvas', () => {
  assert.deepEqual(cropBox({ x: 50, y: 40, w: 10, h: 10 }, 20, 200, 100), { x: 30, y: 20, w: 50, h: 50 });
  assert.deepEqual(cropBox({ x: 5, y: 90, w: 10, h: 8 }, 20, 200, 100), { x: 0, y: 70, w: 35, h: 30 });
  assert.deepEqual(cropBox({ x: 0.4, y: 0.6, w: 1.2, h: 1 }, 0, 10, 10), { x: 0, y: 0, w: 2, h: 2 });
});

test('a screenshot is a new page: the ink before it goes, "clear all" keeps it, undo brings the old page back', () => {
  const h = new History();
  assert.equal(h.page(), null);
  h.push(pen(1));
  const shot: Op = { kind: 'page', image: {} as CanvasImageSource, w: 1920, h: 1080 };
  h.push(shot);
  assert.equal(h.page(), shot);
  assert.deepEqual(h.visible(), []);
  assert.equal(h.hasContent, true, 'the screenshot alone can be attached');
  h.push(pen(2));
  h.push({ kind: 'clear' });
  assert.deepEqual(h.visible(), []);
  assert.equal(h.page(), shot, 'clearing the ink keeps the screenshot');
  const white: Op = { kind: 'page', image: null, w: 720, h: 440 };
  h.push(white);
  assert.equal(h.hasContent, false, 'a white page with nothing on it');
  h.undo();
  h.undo();
  h.undo();
  h.undo();
  assert.equal(h.page(), null);
  assert.deepEqual(h.visible(), [pen(1)]);
});

test('a page shows at its own size on screen, shrunk to fit the box, never enlarged', () => {
  // A 1920 x 1080 screenshot on a 2x screen is 960 x 540 CSS pixels: shrunk to the 720 wide box.
  assert.deepEqual(fitPage(1920, 1080, 2, 720, 600), { w: 720, h: 405, scale: 1920 / 720 });
  // A small area keeps its size.
  assert.deepEqual(fitPage(300, 200, 1, 720, 600), { w: 300, h: 200, scale: 1 });
  // A tall one is bound by the height.
  assert.deepEqual(fitPage(1000, 4000, 1, 720, 400), { w: 100, h: 400, scale: 10 });
});

const shot = { kind: 'page', image: {} as CanvasImageSource, w: 800, h: 600 } satisfies Page;

test('a capture is the page from the start, and nothing undoes it', () => {
  const h = new History(shot);
  assert.equal(h.page(), shot);
  assert.ok(h.hasContent, 'a capture goes as it is, without a drawing');
  assert.equal(h.canUndo, false);
  assert.equal(h.undo(), false);
  h.push(pen(1));
  h.push({ kind: 'clear' });
  assert.ok(h.hasContent);
  assert.deepEqual(h.visible(), []);
  while (h.undo());
  assert.equal(h.page(), shot);
  // Captured again from the window: the new page is undone back to the first one.
  const again = { ...shot, w: 100 };
  h.push(again);
  assert.equal(h.page(), again);
  assert.ok(h.undo());
  assert.equal(h.page(), shot);
  assert.ok(h.redo());
  assert.equal(h.page(), again);
});

test('words are an operation like a stroke: added, undone, redone', () => {
  const h = new History(shot);
  const words: Op = { kind: 'text', color: '#e5484d', size: 20, at: { x: 5, y: 5 }, lines: ['here'] };
  h.push(words);
  h.push(pen(1));
  h.undo();
  assert.deepEqual(h.visible(), [words]);
  h.undo();
  assert.deepEqual(h.visible(), []);
  h.redo();
  assert.deepEqual(h.visible(), [words]);
  assert.ok(new History().hasContent === false);
});

test('words clicked near an edge start where a line still fits', () => {
  const page = { w: 800, h: 600 };
  assert.deepEqual(textPlace({ x: 100, y: 50 }, 20, page), { at: { x: 100, y: 50 }, room: 700 });
  assert.deepEqual(textPlace({ x: 799, y: 599 }, 20, page), { at: { x: 700, y: 600 - lineHeight(20) }, room: 100 });
  assert.deepEqual(textPlace({ x: -5, y: -5 }, 20, page).at, { x: 0, y: 0 });
  // A capture smaller than a line: all of it, from its corner.
  assert.deepEqual(textPlace({ x: 30, y: 10 }, 20, { w: 40, h: 12 }), { at: { x: 0, y: 0 }, room: 40 });
});

test('words are cut into lines between words, a long one inside itself', () => {
  const letters = (s: string) => s.length;
  assert.deepEqual(wrapText('this button is wrong', 11, letters), ['this button', 'is wrong']);
  assert.deepEqual(wrapText('one\r\ntwo\n', 20, letters), ['one', 'two']);
  assert.deepEqual(wrapText('a\n\nb', 20, letters), ['a', '', 'b']);
  assert.deepEqual(wrapText('see abcdefghij', 6, letters), ['see', 'abcdef', 'ghij']);
  // Room for less than a letter: one per line, and it ends.
  assert.deepEqual(wrapText('abc', 0, letters), ['a', 'b', 'c']);
  for (const line of wrapText('  spaces   kept between words but never past the edge  ', 9, letters)) assert.ok(line.length <= 9, line);
});

test('the edge of the letters is the opposite of their colour', () => {
  assert.equal(haloOf('#ffffff'), '#1d1d1f');
  assert.equal(haloOf('#f5c518'), '#1d1d1f');
  assert.equal(haloOf('#1d1d1f'), '#ffffff');
  assert.equal(haloOf('#e5484d'), '#ffffff');
});
