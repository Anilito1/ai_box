import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { imagesOf, ToolImageStore } from './toolImages';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
const read = JSON.stringify({ file_path: '/work/shots/page.png' }, null, 2);

test('a tool result image: the bytes the model saw, else the file the call read', () => {
  const kept = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }];
  assert.deepEqual(imagesOf(kept, read), [{ data: PNG, ext: 'png' }]);
  // The block without its bytes: the file named in the input instead.
  assert.deepEqual(imagesOf([{ type: 'image', source: { type: 'url', url: 'x' } }], read), [{ path: '/work/shots/page.png' }]);
  assert.deepEqual(imagesOf([{ type: 'image' }], JSON.stringify({ file_path: '/work/notes.svg' })), []);
  assert.deepEqual(imagesOf([{ type: 'image' }], 'not json'), []);
  // No image block, or a plain text result: nothing to show.
  assert.deepEqual(imagesOf([{ type: 'text', text: 'hi' }], read), []);
  assert.deepEqual(imagesOf('[image]', read), []);
});

test('the store writes each image once, by its content, and prunes old copies', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tool-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ToolImageStore(join(dir, 'cache'));
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }];
  const [file] = store.paths(content, '{}')!;
  assert.deepEqual(store.paths(content, '{}'), [file]);
  assert.deepEqual(readFileSync(file), Buffer.from(PNG, 'base64'));
  assert.equal(store.paths([{ type: 'text', text: 'x' }], read), undefined);
  utimesSync(file, new Date(0), new Date(0));
  store.prune();
  assert.deepEqual(readdirSync(join(dir, 'cache')), []);
});
