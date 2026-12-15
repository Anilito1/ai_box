import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alphaBounds, arrowHead, cropBox, farEnough, fitPage, History, strokePath, type Op } from './sketchModel';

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
