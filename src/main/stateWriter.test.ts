import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { StateWriter } from './stateWriter';

function withDir(run: (path: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'state-writer-'));
    try {
      await run(join(dir, 'state.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('saves in a row end with the latest text, and a text already on disk is not written again', withDir(async (path) => {
  const writer = new StateWriter(path);
  writer.write('a');
  writer.write('b');
  writer.write('c');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'c');
  // Changed behind its back: an identical save does not rewrite the file.
  writeFileSync(path, 'outside');
  writer.write('c');
  await writer.idle();
  writer.writeSync('c');
  assert.equal(readFileSync(path, 'utf8'), 'outside');
}));

test('an identical save only moves the date the next start reads, and a file deleted behind its back comes back', withDir(async (path) => {
  const writer = new StateWriter(path);
  writer.writeSync('same');
  utimesSync(path, new Date(2020, 0, 1), new Date(2020, 0, 1));
  writer.write('same');
  await writer.idle();
  assert.ok(statSync(path).mtimeMs > new Date(2021, 0, 1).getTime());
  utimesSync(path, new Date(2020, 0, 1), new Date(2020, 0, 1));
  writer.writeSync('same');
  assert.ok(statSync(path).mtimeMs > new Date(2021, 0, 1).getTime());

  rmSync(path);
  writer.write('same');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'same');
  rmSync(path);
  writer.writeSync('same');
  assert.equal(readFileSync(path, 'utf8'), 'same');
  // A save a synchronous one overtook leaves no temp file behind.
  writer.write('old');
  writer.writeSync('new');
  await writer.idle();
  assert.equal(existsSync(`${path}.tmp`), false);
}));

test('an asynchronous save under way never lands after a synchronous one', withDir(async (path) => {
  const writer = new StateWriter(path);
  writer.write('old');
  writer.writeSync('new');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'new');

  // The state went back to what is on disk while a save of another one was under way.
  writer.write('between');
  writer.writeSync('new');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'new');

  // A save queued behind the one under way is older than the synchronous one too.
  writer.write('first');
  writer.write('queued');
  writer.writeSync('last');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'last');
}));

test('a save that fails leaves the previous file whole, and the next one still writes', withDir(async (path) => {
  const errors: unknown[] = [];
  const writer = new StateWriter(path, (err) => errors.push(err));
  writer.write('kept');
  await writer.idle();
  // Its temp file cannot be created.
  mkdirSync(`${path}.tmp`);
  writer.write('lost');
  await writer.idle();
  assert.equal(errors.length, 1);
  assert.equal(readFileSync(path, 'utf8'), 'kept');
  rmSync(`${path}.tmp`, { recursive: true });
  writer.write('lost');
  await writer.idle();
  assert.equal(readFileSync(path, 'utf8'), 'lost');
}));

test('a hub with nothing to save still moves the date the next start reads', withDir(async (path) => {
  const writer = new StateWriter(path);
  writer.writeSync('same');
  utimesSync(path, new Date(2020, 0, 1), new Date(2020, 0, 1));
  writer.seen();
  while (statSync(path).mtimeMs < new Date(2021, 0, 1).getTime()) await new Promise((r) => setTimeout(r, 5));
  assert.equal(readFileSync(path, 'utf8'), 'same');
}));
