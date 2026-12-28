import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Order } from './passation';
import { RECALL_MAX, recallText } from './recall';

const order = (text: string, mission = false): Order => ({ ids: ['1'], mission, from: 'master', text });
const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);

const MISSION = `Corrige le tri de la liste des commandes.
La liste repart du début à chaque clic.
Interdits :
- toucher à la page de paiement
- les migrations
Ne pousse jamais sur main.
Terminé quand le test du tri passe et que la page est vérifiée.`;

test('the limits come first, then the mission and what was said since, word for word', () => {
  const text = recallText([order('Ancienne mission, sans aucun rapport.', true), order(MISSION, true), order('Attends mon accord avant de publier.')], 'fr');
  const [, limits, mission, since] = text.split(/\n\n(?=## )/);
  assert.deepEqual(lines(limits).slice(1), ['Interdits :', '- toucher à la page de paiement', '- les migrations', 'Ne pousse jamais sur main.', 'Attends mon accord avant de publier.']);
  assert.equal(mission, `## Mission\n${MISSION}`);
  assert.equal(since, '## Messages reçus depuis\nAttends mon accord avant de publier.');
  assert.doesNotMatch(text, /Ancienne mission/);
});

test('too long, it keeps the prohibitions, the goal and the end criterion, and invents no line', () => {
  const filler = Array.from({ length: 300 }, (_, i) => `Détail ${i} : la colonne ${i} contient une valeur.`).join('\n');
  const long = `Refais l'import des fichiers.\n${filler}\nNe supprime aucun fichier d'origine.\n${filler.replaceAll('Détail', 'Note')}\nCritère de fin : les trois essais passent.`;
  const text = recallText([order(long, true), order(`Bien. ${'x'.repeat(5000)}`), order('Do not deploy.')], 'fr');
  assert.ok(text.length <= RECALL_MAX, String(text.length));
  assert.match(text, /## Limites et interdits\nNe supprime aucun fichier d'origine\.\nDo not deploy\./);
  assert.match(text, /## Mission\nRefais l'import des fichiers\./);
  assert.match(text, /Critère de fin : les trois essais passent\./);
  assert.match(text, /Do not deploy\.$/);
  const known = new Set([...lines(long), 'Do not deploy.']);
  for (const l of lines(text).slice(1)) if (!l.startsWith('##') && !l.startsWith('[…') && l !== '---') assert.ok(known.has(l) || l.startsWith('Bien.') || /^x+$/.test(l), l);
});

test('a wall of prohibitions keeps to its size; one endless line too', () => {
  const wall = Array.from({ length: 400 }, (_, i) => `Ne touche pas au dossier ${i}.`).join('\n');
  for (const text of [wall, wall.replaceAll('\n', ' '), 'a'.repeat(50_000), `Never ${'b'.repeat(50_000)}`]) {
    const told = recallText([order(text, true)], 'en');
    assert.ok(told.length <= RECALL_MAX && told.length > 1000, String(told.length));
  }
});

test('nothing to recall without an order; a short mission without limits has no empty title', () => {
  assert.equal(recallText([], 'fr'), '');
  assert.equal(recallText([order('Range la page.', true)], 'fr').includes('Limites'), false);
});

test('a prohibition stays whole: an item on two lines, a bold title, a sentence cut by the line', () => {
  const text = recallText([order(`Range les fichiers.

**Interdits**

- pousser sur main
  ou sur next
- la page de paiement

Ne touche jamais à
~/projet/donnees ni à son double.
Le reste est libre.`, true)], 'fr');
  const limits = text.split(/\n\n(?=## )/)[1];
  assert.equal(limits, '## Limites et interdits\n**Interdits**\n- pousser sur main\n  ou sur next\n- la page de paiement\nNe touche jamais à\n~/projet/donnees ni à son double.');
});

test('when they cannot all stand, the latest prohibitions stay and the cut is said', () => {
  const wall = Array.from({ length: 400 }, (_, i) => `Ne touche pas au dossier ${i}.`).join('\n');
  const limits = recallText([order(wall, true), order('Ne publie rien.')], 'fr').split(/\n\n(?=## )/)[1];
  assert.match(limits, /Ne publie rien\.\n\[… coupé par le hub\]$/);
});

test('a huge or odd text takes no time', () => {
  const start = performance.now();
  for (const odd of ["n'".repeat(50_000), ' '.repeat(100_000), `:${' '.repeat(100_000)}x`, 'ne a '.repeat(20_000), '*'.repeat(100_000), 'mot '.repeat(50_000)]) recallText([order(odd, true)], 'fr');
  assert.ok(performance.now() - start < 2000);
});
