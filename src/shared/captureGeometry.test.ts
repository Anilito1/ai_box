import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureSizes, dragBox, isBlank, isBox, isClick, pixelLength, pixelSize, sourceOf, toPixels } from './captureGeometry';

const MODES = [
  [1366, 768],
  [1440, 900],
  [1600, 900],
  [1680, 1050],
  [1920, 1080],
  [1920, 1200],
  [2560, 1080],
  [2560, 1440],
  [2560, 1600],
  [3440, 1440],
  [3840, 2160],
  [5120, 1440],
];

test("a screen's real size comes back from its logical one, however the system rounded it", () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3])
    for (const length of new Set(MODES.flat()))
      for (const round of [Math.floor, Math.round, Math.ceil]) {
        if (Number.isInteger(scale) && length % scale) continue; // No system offers a logical size that is not whole there.
        assert.equal(pixelLength(round(length / scale), scale), length, `${length} at ${scale * 100} % (${round.name})`);
      }
});

test('a portrait screen and a made-up size keep their proportions', () => {
  assert.deepEqual(pixelSize({ id: 1, bounds: { width: 720, height: 1280 }, scaleFactor: 1.5 }), { width: 1080, height: 1920 });
  assert.equal(pixelLength(1000, 1), 1000);
  assert.equal(pixelLength(1001, 2), 2002);
});

test('screens of one size are pictured together, the others apart', () => {
  const screens = [
    { id: 1, bounds: { width: 1707, height: 960 }, scaleFactor: 1.5 },
    { id: 2, bounds: { width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 3, bounds: { width: 1536, height: 864 }, scaleFactor: 1.25 },
  ];
  assert.deepEqual(captureSizes(screens), [
    { width: 2560, height: 1440 },
    { width: 1920, height: 1080 },
  ]);
});

test("a screen takes its own picture, never another screen's", () => {
  const screens = [
    { id: 11, bounds: { width: 1920, height: 1080 }, scaleFactor: 1 },
    { id: 22, bounds: { width: 1920, height: 1080 }, scaleFactor: 1 },
  ];
  const named = [
    { display_id: '22', n: 'b' },
    { display_id: '11', n: 'a' },
  ];
  assert.equal(sourceOf(screens[0], screens, named)?.n, 'a');
  assert.equal(sourceOf(screens[1], screens, named)?.n, 'b');
  // No name at all: by place, if the counts agree.
  const unnamed = [
    { display_id: '', n: 'first' },
    { display_id: '', n: 'second' },
  ];
  assert.equal(sourceOf(screens[1], screens, unnamed)?.n, 'second');
  assert.equal(sourceOf(screens[1], screens, unnamed.slice(0, 1)), null);
  // Named, but not for this one: unplugged or not pictured.
  assert.equal(sourceOf(screens[1], screens, [named[1], { display_id: '33', n: 'c' }]), null);
});

test('a zone is read in the pixels of the picture at every scale', () => {
  const zone = { x: 100, y: 40, width: 200, height: 100 };
  const at = (view: [number, number], picture: [number, number]) => toPixels(zone, { width: view[0], height: view[1] }, { width: picture[0], height: picture[1] });
  assert.deepEqual(at([1920, 1080], [1920, 1080]), zone);
  assert.deepEqual(at([1536, 864], [1920, 1080]), { x: 125, y: 50, width: 250, height: 125 });
  assert.deepEqual(at([1280, 720], [1920, 1080]), { x: 150, y: 60, width: 300, height: 150 });
  assert.deepEqual(at([1920, 1080], [3840, 2160]), { x: 200, y: 80, width: 400, height: 200 });
});

test('a logical size the system rounded shifts nothing: the far corner stays the far corner', () => {
  const view = { width: 1707, height: 960 };
  const picture = { width: 2560, height: 1440 };
  assert.deepEqual(toPixels({ x: 0, y: 0, ...view }, view, picture), { x: 0, y: 0, ...picture });
  const corner = toPixels({ x: 1607, y: 860, width: 100, height: 100 }, view, picture);
  assert.equal(corner && corner.x + corner.width, 2560);
  assert.equal(corner && corner.y + corner.height, 1440);
});

test('a drag that leaves the screen stops at its edge, in every direction', () => {
  const view = { width: 1000, height: 500 };
  assert.deepEqual(dragBox({ x: 900, y: 400 }, { x: 1600, y: 900 }, view), { x: 900, y: 400, width: 100, height: 100 });
  assert.deepEqual(dragBox({ x: 100, y: 50 }, { x: -300, y: -10 }, view), { x: 0, y: 0, width: 100, height: 50 });
  // Dragged up and to the left: the same zone as the other way.
  assert.deepEqual(dragBox({ x: 300, y: 200 }, { x: 100, y: 120 }, view), dragBox({ x: 100, y: 120 }, { x: 300, y: 200 }, view));
});

test('a zone partly off the picture is cut, one fully off it is refused', () => {
  const view = { width: 1000, height: 500 };
  const picture = { width: 2000, height: 1000 };
  assert.deepEqual(toPixels({ x: -50, y: 450, width: 100, height: 100 }, view, picture), { x: 0, y: 900, width: 100, height: 100 });
  for (const zone of [
    { x: 1000, y: 0, width: 50, height: 50 },
    { x: 0, y: 700, width: 50, height: 50 },
    { x: -80, y: 0, width: 80, height: 50 },
  ])
    assert.equal(toPixels(zone, view, picture), null);
  assert.equal(toPixels({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 }, picture), null);
});

test('the thinnest zone still holds a pixel, at the last row too', () => {
  const view = { width: 1000, height: 500 };
  assert.deepEqual(toPixels({ x: 10, y: 20, width: 0, height: 30 }, view, view), { x: 10, y: 20, width: 1, height: 30 });
  assert.deepEqual(toPixels({ x: 999.9, y: 499.9, width: 0.1, height: 0.1 }, view, view), { x: 999, y: 499, width: 1, height: 1 });
});

test('a click with a tremor is a click, a thin drag is a zone', () => {
  assert.ok(isClick({ x: 10, y: 10 }, { x: 12, y: 9 }));
  assert.equal(isClick({ x: 10, y: 10 }, { x: 300, y: 11 }), false);
});

test('only a well-formed zone is taken from the selection window', () => {
  assert.ok(isBox({ x: 0, y: 0, width: 1, height: 1 }));
  for (const bad of [null, undefined, 'x', {}, { x: 0, y: 0, width: -1, height: 1 }, { x: NaN, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: Infinity, height: 1 }]) assert.equal(isBox(bad), false);
});

test('a black or empty picture is told from a dark one', () => {
  const black = new Uint8Array(1920 * 1080 * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255; // Opaque.
  assert.ok(isBlank(black));
  assert.ok(isBlank(new Uint8Array(0)));
  // A taskbar 40 pixels high at the bottom of a black desktop.
  const desktop = black.slice();
  desktop.fill(40, 1920 * 1040 * 4);
  assert.equal(isBlank(desktop), false);
  const night = new Uint8Array(400 * 400 * 4).fill(13);
  assert.equal(isBlank(night), false);
});
