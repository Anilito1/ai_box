import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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

test('the store writes each image once, by its content, and prunes old copies', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tool-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ToolImageStore(join(dir, 'cache'));
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }];
  const [file] = store.paths(content, '{}')!;
  assert.deepEqual(store.paths(content, '{}'), [file]);
  assert.deepEqual(readFileSync(file), Buffer.from(PNG, 'base64'));
  assert.equal(store.paths([{ type: 'text', text: 'x' }], read), undefined);
  utimesSync(file, new Date(0), new Date(0));
  await store.prune();
  assert.deepEqual(readdirSync(join(dir, 'cache')), []);
});

test('past the cap the oldest copies go, never those of the last day', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tool-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const at = (name: string, days: number) => {
    writeFileSync(join(dir, name), Buffer.alloc(10));
    utimesSync(join(dir, name), new Date(now - days * 86_400_000), new Date(now - days * 86_400_000));
  };
  [['a', 6], ['b', 4], ['c', 2], ['d', 0.5], ['e', 0]].forEach(([name, days]) => at(name as string, days as number));
  const store = new ToolImageStore(dir);
  await store.prune(now, 50);
  assert.equal(readdirSync(dir).length, 5, 'under the cap');
  await store.prune(now, 35);
  assert.deepEqual(readdirSync(dir).sort(), ['c', 'd', 'e']);
  await store.prune(now, 5);
  assert.deepEqual(readdirSync(dir).sort(), ['d', 'e']);
});
