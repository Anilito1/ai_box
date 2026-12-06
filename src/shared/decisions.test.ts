import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  batchTargets,
  dedupeKey,
  groupCards,
  isGitRef,
  keyIntent,
  needsLook,
  optionsOf,
  parseAsk,
  riskOf,
  sortCards,
  type DecisionCard,
} from './decisions';

const ask = (over: Record<string, unknown> = {}) => ({
  kind: 'validation',
  title: 'Fusionner la branche de la recherche ?',
  context: ['Les tests passent.', 'Trois fichiers changent.'],
  recommended: 1,
  reason: 'Le changement est petit et vérifié.',
  risk: 'low',
  ...over,
});

const card = (over: Partial<DecisionCard> = {}): DecisionCard => ({
  id: 1,
  kind: 'question',
  source: 'master',
  ref: '',
  status: 'open',
  title: 'Une question',
  context: ['Une ligne.'],
  options: optionsOf([], 'Oui', 'Non'),
  recommended: 'yes',
  reason: '',
  links: [],
  items: [],
  risk: 'low',
  riskScore: 10,
  riskWhy: [],
  topic: '',
  topicTitle: '',
  repo: '',
  worker: '',
  answerTo: 'master',
  viewed: false,
  createdAt: 1,
  decidedAt: null,
  choice: '',
  reply: '',
  note: '',
  ...over,
});

test('ask_decision takes a well-formed card and defaults to yes or no', () => {
  const r = parseAsk(ask());
  assert.ok(r.ok);
  assert.deepEqual(r.call.options, []);
  assert.equal(r.call.answerTo, 'master');
  assert.equal(r.call.title, 'Fusionner la branche de la recherche ?');
});

test('ask_decision refuses what is not one short decision', () => {
  const refused = (over: Record<string, unknown>, field: string) => {
    const r = parseAsk(ask(over));
    assert.ok(!r.ok, `${field} should be refused`);
    assert.ok(r.error.startsWith(field), `${r.error} should name ${field}`);
  };
  refused({ kind: 'permission' }, 'kind');
  refused({ title: 'Court' }, 'title');
  refused({ title: 'x'.repeat(121) }, 'title');
  refused({ context: [] }, 'context');
  refused({ context: ['a', 'b', 'c', 'd'] }, 'context');
  refused({ context: ['x'.repeat(201)] }, 'context');
  refused({ options: ['Une seule'] }, 'options');
  refused({ options: ['Même', 'même'] }, 'options');
  refused({ recommended: 3 }, 'recommended');
  refused({ recommended: undefined }, 'recommended');
  refused({ options: ['A', 'B', 'C'], recommended: 4 }, 'recommended');
  refused({ reason: '' }, 'reason');
  refused({ risk: 'none' }, 'risk');
  refused({ answer_to: 'worker' }, 'answer_to');
  refused({ links: [{ kind: 'diff', worker: 'w', ref: '--output=/tmp/x' }] }, 'links');
  refused({ links: [{ kind: 'url', url: 'file:///etc/passwd' }] }, 'links');
  refused({ links: [{ kind: 'report' }] }, 'links');
});

test('a link takes the worker of the card when it names none', () => {
  const r = parseAsk(ask({ worker: 'hub-search', links: [{ kind: 'report' }, { kind: 'diff', ref: 'main..hub/search' }] }));
  assert.ok(r.ok);
  assert.deepEqual(r.call.links.map((l) => l.worker), ['hub-search', 'hub-search']);
});

test('a git reference is a name or a range, never an option', () => {
  for (const ref of ['abc1234', 'main..hub/x', 'HEAD~2', 'origin/main...HEAD', 'v1.2.0']) assert.ok(isGitRef(ref), ref);
  for (const ref of ['-p', '--stat', 'a b', 'a;rm', '', '$(x)', '..b', 'a:b']) assert.ok(!isGitRef(ref), ref);
});

test('the same decision asked twice has one key', () => {
  const base = { source: 'master', ref: '', kind: 'question', topic: 't1', worker: 'w' };
  assert.equal(dedupeKey({ ...base, title: 'Déployer en préprod ?' }), dedupeKey({ ...base, title: '  deployer en PREPROD' }));
  assert.notEqual(dedupeKey({ ...base, title: 'Déployer en préprod ?' }), dedupeKey({ ...base, topic: 't2', title: 'Déployer en préprod ?' }));
  assert.equal(dedupeKey({ ...base, source: 'permission', ref: 'perm-1', title: 'a' }), dedupeKey({ ...base, source: 'permission', ref: 'perm-1', title: 'b' }));
});

test('the risk is never below what is declared and rises with what the card commits to', () => {
  const draft = { kind: 'question', title: 'Quel nom pour le bouton ?', context: ['Deux propositions.'], detail: '', options: [], declaredRisk: 'low' as const };
  assert.equal(riskOf(draft).level, 'low');
  assert.equal(riskOf({ ...draft, declaredRisk: 'high' }).level, 'high');
  const push = riskOf({ ...draft, kind: 'validation', title: 'Push --force sur main et déploiement en production ?' });
  assert.equal(push.level, 'high');
  assert.ok(push.why.includes('force') && push.why.includes('prod') && push.why.includes('main'));
  const perm = riskOf({ ...draft, kind: 'permission', title: 'Bash', detail: 'rm -rf build' });
  assert.equal(perm.level, 'medium');
  assert.deepEqual(perm.why, ['delete']);
  assert.ok(riskOf({ ...draft, kind: 'budget', title: 'Passer au forfait à 200 € par mois ?' }).score >= 60);
});

test('the queue shows open cards first, the riskiest on top, then deferred, then closed', () => {
  const sorted = sortCards([
    card({ id: 1, status: 'decided', decidedAt: 10 }),
    card({ id: 2 }),
    card({ id: 3, status: 'deferred' }),
    card({ id: 4, risk: 'high' }),
    card({ id: 5, status: 'expired', decidedAt: 20 }),
    card({ id: 6 }),
  ]);
  assert.deepEqual(sorted.map((c) => c.id), [4, 2, 6, 3, 5, 1]);
});

test('cards group by repo or by type, in the order of the queue', () => {
  const cards = [card({ id: 1, repo: 'A:/a', kind: 'question' }), card({ id: 2, repo: '', kind: 'budget' }), card({ id: 3, repo: 'A:/a', kind: 'budget' })];
  assert.deepEqual(groupCards(cards, 'none').map((g) => g.cards.length), [3]);
  assert.deepEqual(groupCards(cards, 'repo').map((g) => [g.key, g.cards.map((c) => c.id)]), [['A:/a', [1, 3]], ['', [2]]]);
  assert.deepEqual(groupCards(cards, 'type').map((g) => [g.key, g.cards.map((c) => c.id)]), [['question', [1]], ['budget', [2, 3]]]);
  assert.deepEqual(groupCards([], 'none'), []);
});

test('one key, one answer', () => {
  const c = card();
  assert.deepEqual(keyIntent(c, 'o'), { do: 'choose', option: 'yes' });
  assert.deepEqual(keyIntent(c, 'N'), { do: 'choose', option: 'no' });
  assert.deepEqual(keyIntent(c, 'l'), { do: 'later' });
  assert.deepEqual(keyIntent(card({ status: 'deferred' }), 'l'), { do: 'reopen' });
  assert.deepEqual(keyIntent(c, 'r'), { do: 'reply' });
  assert.deepEqual(keyIntent(c, '2'), { do: 'choose', option: 'no' });
  assert.equal(keyIntent(c, '3'), null);
  assert.equal(keyIntent(c, 'a'), null);
  assert.equal(keyIntent(card({ status: 'decided' }), 'o'), null);
  assert.deepEqual(keyIntent(card({ status: 'decided' }), 'd'), { do: 'detail' });
});

test('O follows the recommendation when the options are not yes or no', () => {
  const c = card({ options: optionsOf(['Attendre', 'Relancer', 'Abandonner'], '', ''), recommended: 'o2' });
  assert.deepEqual(keyIntent(c, 'o'), { do: 'choose', option: 'o2' });
  assert.equal(keyIntent(c, 'n'), null);
  assert.deepEqual(keyIntent(c, '3'), { do: 'choose', option: 'o3' });
});

test('O says yes even when the master recommends no', () => {
  const c = card({ recommended: 'no' });
  assert.deepEqual(keyIntent(c, 'o'), { do: 'choose', option: 'yes' });
  assert.deepEqual(keyIntent(c, 'n'), { do: 'choose', option: 'no' });
  assert.deepEqual(batchTargets([c], 'yes'), [{ card: c, option: 'yes' }]);
});

test('a high-risk card is not approved before its detail was opened', () => {
  const c = card({ risk: 'high' });
  assert.deepEqual(keyIntent(c, 'o'), { do: 'locked', option: 'yes' });
  assert.deepEqual(keyIntent(c, 'n'), { do: 'choose', option: 'no' });
  assert.ok(needsLook(c, 'yes'));
  assert.ok(!needsLook(c, 'no'));
  assert.deepEqual(keyIntent(card({ risk: 'high', viewed: true }), 'o'), { do: 'choose', option: 'yes' });
});

test('a batch answer leaves out high-risk, deferred and closed cards', () => {
  const cards = [card({ id: 1 }), card({ id: 2, risk: 'high', viewed: true }), card({ id: 3, status: 'deferred' }), card({ id: 4, options: optionsOf(['A', 'B'], '', ''), recommended: 'o1' })];
  assert.deepEqual(batchTargets(cards, 'yes').map((t) => [t.card.id, t.option]), [[1, 'yes'], [4, 'o1']]);
  assert.deepEqual(batchTargets(cards, 'no').map((t) => t.card.id), [1]);
});
