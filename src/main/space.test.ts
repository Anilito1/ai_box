import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SpaceNotice } from '../shared/space';
import { Space, type SpaceOptions } from './space';

const MB = 1024 * 1024;

function world(t: TestContext, over: Partial<SpaceOptions> = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'hub-space-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const notices: SpaceNotice[] = [];
  const trashed: string[] = [];
  const folder = (path: string, bytes: number) => {
    mkdirSync(join(dir, path), { recursive: true });
    writeFileSync(join(dir, path, 'capture.png'), Buffer.alloc(bytes, 1));
    return join(dir, path);
  };
  const space = new Space({
    dataDir: dir,
    scratchRoot: join(dir, 'data', 'scratch'),
    trash: async (path) => void (trashed.push(path), rmSync(path, { recursive: true })),
    kept: () => [],
    send: (n) => notices.push(n),
    inUse: async () => new Set(),
    ...over,
  });
  const offer = () => {
    const n = notices.at(-1);
    assert.equal(n?.kind, 'drafts');
    return n as Extract<SpaceNotice, { kind: 'drafts' }>;
  };
  return { dir, space, notices, trashed, folder, offer };
}

test('the scratch of a removed worker is offered with its size, and goes only once agreed', async (t) => {
  const { space, notices, trashed, folder, offer } = world(t);
  const a = folder('repo/.aibox/scratch/hub-a', 12 * MB);
  const small = folder('repo/.aibox/scratch/hub-b', 10);
  await space.removed([{ name: 'hub-b', dirs: [small] }]);
  assert.deepEqual(notices, [], 'too small for a question');
  await space.removed([{ name: 'a', dirs: ['', a, a] }]);
  assert.deepEqual(offer().names, ['a']);
  assert.ok(offer().bytes >= 12 * MB && offer().bytes < 13 * MB, 'counted once');
  assert.ok(existsSync(a), 'nothing moves before the answer');
  assert.equal(await space.take('another'), false);
  assert.equal(await space.take(offer().id), true);
  assert.deepEqual(trashed, [a]);
  assert.equal(await space.take(offer().id), false, 'an answer counts once');
});

test('only a scratch folder is ever offered: not the project, not a link, not one a worker still has', async (t) => {
  let kept: string[] = [];
  const { dir, space, notices, trashed, folder, offer } = world(t, { kept: () => kept });
  const project = folder('repo/photos', 12 * MB);
  const a = folder('repo/.aibox/scratch/hub-a', 12 * MB);
  symlinkSync(project, join(dir, 'repo/.aibox/scratch/hub-link'));
  await space.removed([{ name: 'x', dirs: [project, join(dir, 'repo'), join(dir, 'repo/.aibox/scratch'), join(dir, 'repo/.aibox/scratch/hub-link')] }]);
  assert.deepEqual(notices, []);
  kept = [a];
  await space.removed([{ name: 'a', dirs: [a] }]);
  assert.deepEqual(notices, []);
  // A new worker of the same name between the question and the answer.
  kept = [];
  await space.removed([{ name: 'a', dirs: [a] }]);
  kept = [a];
  assert.equal(await space.take(offer().id), false);
  assert.deepEqual(trashed, []);
});

test('a folder a program works in stays, and so does all when the user keeps it', async (t) => {
  const busy = new Set<string>();
  const { space, trashed, folder, offer } = world(t, { inUse: async () => busy });
  const a = folder('repo/.aibox/scratch/hub-a', 12 * MB);
  const wide = folder('data/scratch/hub-w', 12 * MB);
  busy.add(a);
  await space.removed([{ name: 'a', dirs: [a] }, { name: 'w', dirs: [wide] }]);
  assert.equal(await space.take(offer().id), false);
  assert.deepEqual(trashed, [wide]);
  busy.clear();
  await space.removed([{ name: 'a', dirs: [a] }]);
  space.leave(offer().id);
  assert.equal(await space.take(offer().id), false);
  assert.ok(existsSync(a));
});

test('a disk under 10 GB is told, one with room or without an answer is not', async (t) => {
  let free: number | null = 9 * 1024 ** 3;
  const { space, notices } = world(t, { free: async () => free });
  await space.check();
  assert.deepEqual(notices, [{ kind: 'low', free }]);
  free = 11 * 1024 ** 3;
  await space.check();
  free = null;
  await space.check();
  assert.equal(notices.length, 1);
});
