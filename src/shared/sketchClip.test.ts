import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageType } from './sketchClip';

test('the clipboard picture is read as PNG first, and only in a type a canvas opens', () => {
  assert.equal(imageType(['text/plain', 'image/jpeg', 'image/png']), 'image/png');
  assert.equal(imageType(['image/jpeg']), 'image/jpeg');
  assert.equal(imageType(['image/svg+xml', 'text/html']), null);
  assert.equal(imageType([]), null);
});
