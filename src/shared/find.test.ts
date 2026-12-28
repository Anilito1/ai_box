import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Finder, foldText } from './find';
import type { ChatItem } from './types';

test('case and accents do not count, and a place in the folded text is the same in the text', () => {
  for (const text of ['Déploiement ÉCHOUÉ', 'İstanbul ß 🎉 œuvre', 'plain ASCII']) assert.equal(foldText(text).length, text.length);
  assert.equal(foldText('Déploiement ÉCHOUÉ'), 'deploiement echoue');
});

test('words are found in what is folded too: a step, its result, a report, a thought', () => {
  const step = { kind: 'tool', diff: false, isError: false } as const;
  const items: ChatItem[] = [
    { kind: 'user', id: 'u', text: 'Lance le déploiement', images: [], files: [{ name: 'Devis.pdf' }] },
    { kind: 'thinking', id: 't', text: 'Le déploiement attend.' },
    { ...step, id: 'c', name: 'Commande', summary: 'npm test', detail: 'npm test -- --all', result: 'Déploiement prêt' },
    { ...step, id: 'r', name: 'Lecture', summary: 'notes.md', detail: '', result: null },
    { kind: 'peer', id: 'p', from: 'hub-essai', text: '**Fait** : `npm test` vert' },
    { kind: 'notice', id: 'n', text: 'Le worker a été coupé.', tone: 'error', detail: 'exit 137' },
  ];
  const finder = new Finder();
  assert.deepEqual(finder.among(items, 'deploiement'), ['u', 't', 'c']);
  assert.deepEqual(finder.among(items, 'NPM TEST'), ['c', 'p']);
  assert.deepEqual(finder.among(items, 'fait : npm'), ['p']);
  assert.deepEqual(finder.among(items, 'devis'), ['u']);
  assert.deepEqual(finder.among(items, 'exit 137'), ['n']);
  assert.deepEqual(finder.among(items, 'hub-essai'), ['p']);
  assert.deepEqual(finder.among(items, '  '), []);
});
