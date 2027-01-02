import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addIdea, checkIdea, IDEA_LIMITS, IDEAS_VERSION, ideasText, parseIdeas, removeIdea, setIdeaState, toIdeasAction, type Idea } from './ideas';

const idea = (id: string, more: Partial<Idea> = {}): Idea => ({ id, text: `Idée ${id}`, createdAt: 1, state: 'todo', source: 'user', ...more });

test('a noted idea is trimmed, to do, the user\'s, and comes first', () => {
  const r = addIdea([idea('a')], '  Un mode nuit  ', 'b', 42);
  assert.deepEqual(r, { ok: true, ideas: [{ id: 'b', text: 'Un mode nuit', createdAt: 42, state: 'todo', source: 'user' }, idea('a')] });
});

test('an empty or too long text is refused; the limit itself passes', () => {
  assert.equal(checkIdea(' \n '), 'empty');
  assert.equal(checkIdea('x'.repeat(IDEA_LIMITS.textMax)), null);
  assert.equal(checkIdea('x'.repeat(IDEA_LIMITS.textMax + 1)), 'long');
  assert.deepEqual(addIdea([], '', 'a', 1), { ok: false, error: 'empty' });
});

test('a full notebook refuses a new idea and loses none', () => {
  const full = Array.from({ length: IDEA_LIMITS.count }, (_, i) => idea(String(i)));
  assert.deepEqual(addIdea(full, 'une de plus', 'z', 1), { ok: false, error: 'full' });
  assert.equal(addIdea(full.slice(1), 'une de plus', 'z', 1).ok, true);
});

test('the state changes for one idea only, and back; an unknown idea is said', () => {
  const list = [idea('a'), idea('b')];
  const r = setIdeaState(list, 'b', 'launched');
  assert.ok(r.ok);
  assert.deepEqual(r.ideas.map((x) => x.state), ['todo', 'launched']);
  assert.equal(list[1].state, 'todo', 'the list given is not touched');
  const back = setIdeaState(r.ideas, 'b', 'todo');
  assert.ok(back.ok);
  assert.deepEqual(back.ideas, list);
  assert.deepEqual(setIdeaState(list, 'x', 'done'), { ok: false, error: 'not_found' });
});

test('a deleted idea goes alone', () => {
  assert.deepEqual(removeIdea([idea('a'), idea('b')], 'a'), { ok: true, ideas: [idea('b')] });
  assert.deepEqual(removeIdea([idea('a')], 'x'), { ok: false, error: 'not_found' });
});

test('the file is read as it was written; what is not an idea is left out and said', () => {
  const list = [idea('a', { state: 'done' }), idea('b', { state: 'launched' })];
  assert.deepEqual(parseIdeas(ideasText(list)), { ideas: list, whole: true });
  for (const raw of ['', '{', 'null', '[]', '{"ideas":{}}']) assert.equal(parseIdeas(raw), null, raw);
  const odd = JSON.stringify({ version: 1, ideas: [idea('a'), idea('a'), { id: 'c' }, null, { ...idea('d'), state: 'later' }] });
  assert.deepEqual(parseIdeas(odd), { ideas: [idea('a')], whole: false });
});

test('a notebook of a later version is recognised as such, whatever it holds; one without a version is read', () => {
  for (const ideas of [[idea('a')], [{ ...idea('b'), source: 'worker' }], 'autre forme']) assert.equal(parseIdeas(JSON.stringify({ version: IDEAS_VERSION + 1, ideas })), 'newer');
  assert.deepEqual(parseIdeas(JSON.stringify({ ideas: [idea('a')] })), { ideas: [idea('a')], whole: true });
});

test('only known actions reach the notebook', () => {
  assert.deepEqual(toIdeasAction({ type: 'add', text: 'x', more: 1 }), { type: 'add', text: 'x' });
  assert.deepEqual(toIdeasAction({ type: 'state', id: 'a', state: 'done' }), { type: 'state', id: 'a', state: 'done' });
  for (const bad of [null, 'list', {}, { type: 'add' }, { type: 'state', id: 'a', state: 'x' }, { type: 'delete' }, { type: 'wipe', id: 'a' }]) assert.equal(toIdeasAction(bad), null);
});
