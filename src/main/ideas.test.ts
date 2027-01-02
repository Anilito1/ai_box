import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { IDEAS_VERSION, type Idea } from '../shared/ideas';
import { Ideas } from './ideas';

function folder(t: TestContext): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'hub-ideas-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'ideas.json') };
}
const kept = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { ideas: Idea[] }).ideas;

test('no file: an empty notebook, and none is written for a mere look', (t) => {
  const { dir } = folder(t);
  assert.deepEqual(new Ideas(dir).run({ type: 'list' }), { ok: true, ideas: [] });
  assert.deepEqual(readdirSync(dir), []);
});

test('noted, launched, done, deleted: each step is on the disk for the next start', (t) => {
  const { dir, file } = folder(t);
  const first = new Ideas(dir);
  first.run({ type: 'add', text: 'Trier les captures' });
  const { ideas } = first.run({ type: 'add', text: 'Relire la page d’accueil' });
  assert.deepEqual(ideas.map((x) => x.text), ['Relire la page d’accueil', 'Trier les captures']);
  assert.notEqual(ideas[0].id, ideas[1].id);
  assert.ok(ideas.every((x) => x.state === 'todo' && x.source === 'user' && Math.abs(Date.now() - x.createdAt) < 60_000));

  const again = new Ideas(dir);
  assert.deepEqual(again.run({ type: 'list' }), { ok: true, ideas });
  again.run({ type: 'state', id: ideas[0].id, state: 'launched' });
  again.run({ type: 'state', id: ideas[1].id, state: 'done' });
  assert.deepEqual(kept(file).map((x) => x.state), ['launched', 'done']);
  again.run({ type: 'delete', id: ideas[1].id });
  assert.deepEqual(kept(file).map((x) => x.id), [ideas[0].id]);
  assert.deepEqual(readdirSync(dir), ['ideas.json'], 'no temporary file left');
});

test('a refused action changes nothing and answers with the list', (t) => {
  const { dir, file } = folder(t);
  const book = new Ideas(dir);
  const { ideas } = book.run({ type: 'add', text: 'Une idée' });
  const before = readFileSync(file, 'utf8');
  assert.deepEqual(book.run({ type: 'add', text: '  ' }), { ok: false, error: 'empty', ideas });
  assert.deepEqual(book.run({ type: 'delete', id: 'inconnu' }), { ok: false, error: 'not_found', ideas });
  assert.deepEqual(book.run('n’importe quoi'), { ok: false, error: 'invalid', ideas });
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('a damaged file: an empty notebook without an error, the file kept aside, an earlier one too', (t) => {
  const { dir, file } = folder(t);
  for (const [raw, aside] of [['{"ideas":[{"te', `${file}.corrupt`], ['pas du json', `${file}.corrupt-2`]]) {
    writeFileSync(file, raw);
    const book = new Ideas(dir);
    assert.deepEqual(book.run({ type: 'list' }), { ok: true, ideas: [] });
    assert.equal(book.run({ type: 'add', text: 'On repart' }).ok, true);
    assert.equal(readFileSync(aside, 'utf8'), raw);
    assert.equal(kept(file).length, 1);
  }
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), '{"ideas":[{"te');
});

test('one damaged entry: the others are shown, and the whole file is copied aside first', (t) => {
  const { dir, file } = folder(t);
  const good = { id: 'a', text: 'Bonne', createdAt: 1, state: 'todo', source: 'user' };
  const raw = JSON.stringify({ version: 1, ideas: [good, { id: 'b' }] });
  writeFileSync(file, raw);
  assert.deepEqual(new Ideas(dir).run({ type: 'list' }), { ok: true, ideas: [good] });
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), raw);
  new Ideas(dir).run({ type: 'list' });
  assert.deepEqual(readdirSync(dir).sort(), ['ideas.json', 'ideas.json.corrupt'], 'copied once, not at each start');
});

test('one damaged entry, and a file that cannot be replaced: one copy whatever the number of tries, the good ideas shown', (t) => {
  const { dir, file } = folder(t);
  const good = { id: 'a', text: 'Bonne', createdAt: 1, state: 'todo', source: 'user' };
  const raw = JSON.stringify({ version: 1, ideas: [good, { id: 'b' }] });
  writeFileSync(file, raw);
  mkdirSync(`${file}.tmp-sync`); // The save's temporary file cannot be opened.
  const book = new Ideas(dir);
  for (let i = 0; i < 3; i++) assert.deepEqual(book.run({ type: 'list' }), { ok: true, ideas: [good] });
  assert.deepEqual(book.run({ type: 'add', text: 'Pas encore' }), { ok: false, error: 'write', ideas: [good] });
  assert.deepEqual(readdirSync(dir).sort(), ['ideas.json', 'ideas.json.corrupt', 'ideas.json.tmp-sync']);
  assert.equal(readFileSync(file, 'utf8'), raw);
  rmSync(`${file}.tmp-sync`, { recursive: true });
  assert.equal(book.run({ type: 'add', text: 'Maintenant' }).ok, true);
  assert.deepEqual(kept(file).map((x) => x.text), ['Maintenant', 'Bonne']);
  assert.equal(readFileSync(`${file}.corrupt`, 'utf8'), raw);
});

test('the notebook of a later version is said, and left exactly as it is', (t) => {
  const { dir, file } = folder(t);
  const raw = JSON.stringify({ version: IDEAS_VERSION + 1, ideas: [{ id: 'a', text: 'D’un worker', createdAt: 1, state: 'todo', source: 'worker' }] });
  writeFileSync(file, raw);
  const book = new Ideas(dir);
  for (const action of [{ type: 'list' }, { type: 'add', text: 'Une autre' }, { type: 'delete', id: 'a' }]) assert.deepEqual(book.run(action), { ok: false, error: 'newer', ideas: [] });
  assert.equal(readFileSync(file, 'utf8'), raw);
  assert.deepEqual(readdirSync(dir), ['ideas.json']);
});

test('a file that cannot be read now is left alone, then read once it can be', (t) => {
  const { dir, file } = folder(t);
  mkdirSync(file); // Reading a folder fails, on every system.
  const book = new Ideas(dir);
  assert.deepEqual(book.run({ type: 'add', text: 'Perdue ?' }), { ok: false, error: 'unreadable', ideas: [] });
  assert.ok(existsSync(file));
  assert.ok(!existsSync(`${file}.corrupt`));
  rmSync(file, { recursive: true });
  assert.equal(book.run({ type: 'add', text: 'Gardée' }).ok, true);
});

test('a save that fails leaves the list as the file has it', (t) => {
  const { dir, file } = folder(t);
  const book = new Ideas(dir);
  const { ideas } = book.run({ type: 'add', text: 'Écrite' });
  mkdirSync(`${file}.tmp-sync`); // The save's temporary file cannot be opened.
  assert.deepEqual(book.run({ type: 'add', text: 'Pas écrite' }), { ok: false, error: 'write', ideas });
  assert.deepEqual(book.run({ type: 'list' }), { ok: true, ideas });
  assert.deepEqual(kept(file), ideas);
});
