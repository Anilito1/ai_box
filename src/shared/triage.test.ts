import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanReason, groupVerdict, isTriageMission, markOf, readScope, readVerdicts, REASON_MAX, settleVerdict, strongestModel, TRIAGE_MARK, VERDICTS_MAX, type TriageCap, type TriageMark, type TriageVerdict } from './triage';

// The opinion of the agent that sorts ephemeral files: what is taken of it, and what the facts leave of it.

const mark = (verdict: TriageVerdict): TriageMark => ({ verdict, said: verdict, reason: 'r', caps: [], stale: false });

test('each verdict is taken or refused on its own: a bad one does not lose the others', () => {
  const { taken, refused } = readVerdicts(
    [
      { id: 'd1', verdict: 'deletable', reason: 'check captures' },
      null,
      'd1',
      ['d1'],
      { verdict: 'keep', reason: 'no id' },
      { id: 'd2', verdict: 'DELETE', reason: 'not a verdict' },
      { id: 'd2', verdict: 'keep' },
      { id: 'd2', verdict: 'keep', reason: ' \n ' },
      { id: ' f3 ', verdict: 'check', reason: 'a doubt' },
    ],
    (id) => ['d1', 'd2', 'f3'].includes(id),
  );
  assert.deepEqual(taken, [
    { id: 'd1', verdict: 'deletable', reason: 'check captures' },
    { id: 'f3', verdict: 'check', reason: 'a doubt' },
  ]);
  assert.deepEqual(refused.map((r) => r.why), ['shape', 'shape', 'shape', 'shape', 'verdict', 'reason', 'reason']);
  for (const raw of [undefined, null, 'x', 3, { id: 'd1' }]) assert.deepEqual(readVerdicts(raw, () => true), { taken: [], refused: [{ id: '', why: 'shape' }] });
});

test('an id the hub did not give is refused, a path above all', () => {
  const known = new Set(['d1']);
  const { taken, refused } = readVerdicts(
    ['/home/demo/projets', '../..', 'C:\\Windows', 'constructor', '__proto__', 'D1', 'd10'].map((id) => ({ id, verdict: 'deletable', reason: 'r' })),
    (id) => known.has(id),
  );
  assert.deepEqual(taken, []);
  assert.ok(refused.length === 7 && refused.every((r) => r.why === 'unknown'));
});

test('the last word on an element stands, and a call is bounded', () => {
  const say = (verdict: string, id = 'd1') => ({ id, verdict, reason: verdict });
  assert.deepEqual(readVerdicts([say('deletable'), say('keep')], () => true).taken, [{ id: 'd1', verdict: 'keep', reason: 'keep' }]);
  const many = readVerdicts(Array.from({ length: VERDICTS_MAX + 5 }, (_, i) => say('keep', `d${i}`)), () => true);
  assert.equal(many.taken.length, VERDICTS_MAX);
  assert.deepEqual(many.refused, [{ id: '', why: 'shape' }]);
});

test('a reason is one visible line, cut, its markup left as plain text', () => {
  assert.equal(cleanReason('  two\r\nlines\u2028and\tmore '), 'two lines and more');
  assert.equal(cleanReason('gpj.\u202Eerutpac\u200B'), 'gpj. erutpac');
  assert.equal(cleanReason('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
  const cut = cleanReason('é'.repeat(5000));
  assert.ok([...cut].length === REASON_MAX && cut.endsWith('…'));
  for (const raw of [undefined, 3, {}, ['x']]) assert.equal(cleanReason(raw), '');
});

test('no opinion lifts a fact, and one on an element that changed is worth nothing', () => {
  const caps: TriageCap[] = ['uncommitted', 'gitUnknown', 'alive', 'changes', 'unpushed', 'operation', 'locked', 'unknown'];
  for (const cap of caps) assert.equal(settleVerdict('deletable', [cap], false), 'check', cap);
  assert.equal(settleVerdict('deletable', [], false), 'deletable');
  assert.equal(settleVerdict('keep', ['unpushed'], false), 'keep');
  for (const said of ['deletable', 'keep', 'check'] as const) assert.equal(settleVerdict(said, [], true), 'check');
});

test('a group may go only when every element of it says so', () => {
  assert.equal(groupVerdict([mark('deletable'), mark('deletable')]), 'deletable');
  assert.equal(groupVerdict([mark('deletable'), null]), 'check', 'one nobody looked at');
  assert.equal(groupVerdict([mark('deletable'), mark('keep')]), 'check');
  assert.equal(groupVerdict([mark('keep'), mark('keep')]), 'keep');
  assert.equal(groupVerdict([null, null]), null);
  assert.equal(groupVerdict([]), null);
});

test('a mark is found by its own key only', () => {
  const view = { run: null, marks: [mark('keep')], of: { '12': 0 } };
  assert.equal(markOf(view, 12)?.verdict, 'keep');
  for (const key of ['13', 'constructor', '__proto__', 'toString']) assert.equal(markOf(view, key), null, key);
});

test('what the window asks to sort keeps the right shapes only', () => {
  assert.deepEqual(readScope({ category: 'likely', dir: 'qc', paths: ['a', 3, null, 'b'], more: 1 }), { category: 'likely', dir: 'qc', paths: ['a', 'b'] });
  for (const raw of [null, undefined, 'x', { category: 3, dir: {}, paths: 'a' }]) assert.deepEqual(readScope(raw), {});
});

test('the best model of an account: the family first, its bare name, else its latest version', () => {
  assert.equal(strongestModel(['haiku', 'sonnet', 'opus', 'claude-opus-5-5']), 'opus');
  assert.equal(strongestModel(['claude-opus-4-9', 'claude-opus-4-10', 'claude-sonnet-5-5']), 'claude-opus-4-10');
  assert.equal(strongestModel(['opusplan', 'sonnet']), 'sonnet');
  assert.equal(strongestModel(['gemini-3-flash', 'gemini-3-pro']), 'gemini-3-pro');
  assert.equal(strongestModel(['some-model', 'improved-one']), '', 'the account keeps its own choice');
  assert.equal(strongestModel([]), '');
});

test('a sorting mission is known by its mark alone on a line', () => {
  assert.ok(isTriageMission(`Sort this.\n\n${TRIAGE_MARK}\r\n`));
  assert.ok(!isTriageMission(`what does ${TRIAGE_MARK} mean?`));
  assert.ok(!isTriageMission(undefined));
});
