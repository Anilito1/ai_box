import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatRows, foldsReport, isRun, toolsOf } from './chatRows';
import type { ChatItem } from './types';

const tool = (id: string, over: object = {}) => ({ kind: 'tool', id, name: 'Bash', summary: '', detail: '', diff: false, result: 'ok', isError: false, ...over }) as ChatItem;
const thinking = (id: string): ChatItem => ({ kind: 'thinking', id, text: '…' });
const said = (id: string): ChatItem => ({ kind: 'assistant', id, text: 'Fait.', live: false });
const shape = (items: ChatItem[]) => chatRows(items).map((r) => (isRun(r.key) ? r.ids.join('+') : r.key));

test('three finished steps or more in a row are one line; messages and shorter runs stand alone', () => {
  assert.deepEqual(shape([said('m1'), tool('a'), thinking('b'), tool('c'), said('m2'), tool('d'), tool('e'), said('m3')]), ['m1', 'a+b+c', 'm2', 'd', 'e', 'm3']);
  assert.deepEqual(shape([]), []);
});

test('a failure, a running step, a plan and the last step are never folded', () => {
  assert.deepEqual(shape([tool('a'), tool('b'), tool('c'), tool('no', { isError: true }), tool('d'), tool('e'), tool('f'), tool('now', { result: null }), said('m')]), ['a+b+c', 'no', 'd+e+f', 'now', 'm']);
  assert.deepEqual(shape([tool('a'), tool('b'), tool('plan', { apart: true }), tool('c'), said('m')]), ['a', 'b', 'plan', 'c', 'm']);
  assert.deepEqual(shape([tool('a'), tool('b'), tool('c'), tool('d')]), ['a+b+c', 'd']);
});

test('a run keeps its key as steps join it', () => {
  const steps = ['a', 'b', 'c', 'd', 'e'].map((id) => tool(id));
  assert.equal(chatRows(steps)[0].key, chatRows([...steps, tool('f')])[0].key);
});

test('a run names its first tools and how many times each was used', () => {
  assert.equal(toolsOf([tool('a'), thinking('t'), tool('b', { name: 'Lecture' }), tool('c')]), 'Bash ×2, Lecture');
  assert.equal(toolsOf(['A', 'B', 'C', 'D'].map((name) => tool(name, { name }))), 'A, B, C…');
  assert.equal(toolsOf([thinking('t')]), '');
});

test('a long report folds, unless it asks something or tells of a problem', () => {
  const long = (end: string) => `Export terminé.\n${'Le fichier est écrit, ses colonnes sont vérifiées. '.repeat(20)}\n${end}`;
  for (const end of ['Reste : rien.', 'Tests : 40 verts, 0 échec, sans erreur.', 'Voir https://exemple.fr/?page=2 et `a ? b : c`.', 'Aucun incident.']) assert.equal(foldsReport(long(end)), true, end);
  for (const end of ['Je publie ?', 'On garde « tout » ?\nMerci', 'Échec du build.', 'Le worker est bloqué.', '2 tests failed.', 'Should I go on? Yes or no.', 'Une erreur reste.']) assert.equal(foldsReport(long(end)), false, end);
  assert.equal(foldsReport('Court.'), false);
  assert.equal(foldsReport(Array.from({ length: 14 }, (_, i) => `- point ${i}`).join('\n')), true);
});
