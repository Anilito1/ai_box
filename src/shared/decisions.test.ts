import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DECISION_LIMITS,
  answerTo,
  answersOf,
  askedOf,
  byGroup,
  commits,
  dedupeKey,
  goneOf,
  isFinal,
  isGitRef,
  keptDrafts,
  optionsOf,
  parseAsk,
  parseDrafts,
  parseGiven,
  questionKey,
  questionsOf,
  replyKey,
  replyMark,
  riskOf,
  saidOf,
  storedDrafts,
  type AnswerDrafts,
  type ClosedDecision,
  type DecisionAnswer,
  type DecisionCard,
} from './decisions';

const ask = (over: Record<string, unknown> = {}) => ({
  kind: 'validation',
  title: 'Fusionner la branche de la recherche ?',
  context: 'Les tests passent.',
  recommended: 1,
  reason: 'Le changement est petit et vérifié.',
  ...over,
});

const card = (over: Partial<DecisionCard> = {}): DecisionCard => ({
  id: 1,
  kind: 'question',
  source: 'master',
  ref: '',
  status: 'open',
  title: 'Garder le nom actuel ?',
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
  createdAt: 1,
  decidedAt: null,
  choice: '',
  reply: '',
  note: '',
  ...over,
});
const named = (title: string, labels: string[], recommended = 'o1') => card({ title, options: optionsOf(labels, '', ''), recommended });
const topicCard = (title: string) => card({ title, source: 'topic', recommended: '' });
const choose = (option: string, reply?: string): DecisionAnswer => ({ kind: 'choose', option, ...(reply ? { reply } : {}) });

test('ask_decision takes a short question and defaults to yes or no', () => {
  const r = parseAsk(ask());
  assert.ok(r.ok);
  assert.deepEqual([r.call.options, r.call.title, r.call.context, r.call.detail, r.call.final], [[], 'Fusionner la branche de la recherche ?', 'Les tests passent.', '', false]);
  assert.ok(parseAsk(ask({ context: undefined, detail: 'x'.repeat(1500), final: true })).ok);
});

test('ask_decision refuses what is not one short question', () => {
  const refused = (over: Record<string, unknown>, field: string) => {
    const r = parseAsk(ask(over));
    assert.ok(!r.ok, `${field} should be refused: ${JSON.stringify(over).slice(0, 80)}`);
    assert.ok(r.error.startsWith(field), `${r.error} should name ${field}`);
  };
  refused({ kind: 'permission' }, 'kind');
  refused({ title: 'Ok ?' }, 'title');
  refused({ title: `${'x'.repeat(79)} ?` }, 'title');
  refused({ title: 'Fusionner la branche de la recherche' }, 'title');
  refused({ title: 'Fusionner la branche ? Et déployer ensuite ?' }, 'title');
  refused({ title: 'Quel format pour l’export ?' }, 'title');
  refused({ context: 'x'.repeat(101) }, 'context');
  refused({ detail: 'x'.repeat(1501) }, 'detail');
  refused({ options: ['Une seule'] }, 'options');
  refused({ options: ['Même', 'même'] }, 'options');
  refused({ recommended: 3 }, 'recommended');
  refused({ recommended: undefined }, 'recommended');
  refused({ options: ['A', 'B', 'C'], recommended: 4 }, 'recommended');
  refused({ reason: '' }, 'reason');
  refused({ links: [{ kind: 'diff', worker: 'w', ref: '--output=/tmp/x' }] }, 'links');
  refused({ links: [{ kind: 'url', url: 'file:///etc/passwd' }] }, 'links');
  refused({ links: [{ kind: 'report' }] }, 'links');
  // An open question is fine as long as it names its answers.
  assert.ok(parseAsk(ask({ title: 'Quel format pour l’export ?', options: ['CSV', 'PDF'] })).ok);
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

test('the risk rises with what the card commits to; "final" is what its producer said, or its own words', () => {
  const draft = { kind: 'question', title: 'Renommer le bouton ?', context: ['Deux propositions.'], detail: '', options: [], final: false };
  assert.equal(riskOf(draft).level, 'low');
  assert.equal(riskOf({ ...draft, final: true }).level, 'high');
  const push = riskOf({ ...draft, kind: 'validation', title: 'Push --force sur main et déploiement en production ?' });
  assert.equal(push.level, 'high');
  assert.ok(push.why.includes('force') && push.why.includes('prod') && push.why.includes('main'));
  assert.deepEqual(riskOf({ ...draft, kind: 'permission', title: 'Bash', detail: 'rm -rf build' }).why, ['delete']);
  const final = (context: string, said = false) => isFinal({ riskWhy: riskOf({ ...draft, context: [context], final: said }).why });
  assert.ok(final('', true));
  assert.ok(final('C’est irréversible.'));
  assert.ok(!final('Rien d’irréversible : la version d’avant reste.'));
  assert.ok(!final('Un déploiement en production, avec retour arrière.'));
});

test('the questions go oldest first, and a permission is not one of them', () => {
  const cards = [card({ id: 5 }), card({ id: 2, risk: 'high' }), card({ id: 3, source: 'permission' }), card({ id: 4, status: 'decided' }), card({ id: 9 })];
  assert.deepEqual(questionsOf(cards).map((c) => c.id), [2, 5, 9]);
});

test('lines stand by topic, in the order they were filed, and a topic keeps its place while it has a line', () => {
  const first = new Map<string, number>();
  const line = (id: number, group: string) => ({ id, group });
  const ids = (...lines: { id: number; group: string }[]) => byGroup(lines, first).map((l) => l.id);
  const [a1, b2, a3, none4, b5] = [line(1, 'a'), line(2, 'b'), line(3, 'a'), line(4, ''), line(5, 'b')];
  assert.deepEqual(ids(b5, none4, a3, b2, a1), [1, 3, 2, 5, 4]);
  // Its first question answered, a topic does not jump under the next one.
  assert.deepEqual(ids(b2, a3, none4, b5), [3, 2, 5, 4]);
  // Asked about again once it had none left, it comes last.
  assert.deepEqual(ids(b2, none4, b5), [2, 5, 4]);
  assert.deepEqual(ids(b2, none4, b5, line(6, 'a')), [2, 5, 4, 6]);
});

test('yes, no and the third answer stand for what the card says, never for something else', () => {
  const read = (c: DecisionCard) => {
    const a = answersOf(c);
    return [a.shape, a.yes?.label ?? '', a.no?.label ?? '', a.rest.map((o) => o.label)];
  };
  assert.deepEqual(read(card()), ['yes-no', 'Oui', 'Non', []]);
  assert.deepEqual(read(named('Mettre en ligne les corrections ?', ['Toutes', 'Les deux visibles', 'Aucune'])), ['yes-no', 'Toutes', 'Aucune', ['Les deux visibles']]);
  // Nothing says yes in so many words: what takes up the question's own verb does, the recommended one of several.
  assert.deepEqual(read(named('Fusionner la branche ?', ['Attendre demain', 'Fusionner', 'Annuler'], 'o1')), ['yes-no', 'Fusionner', 'Annuler', ['Attendre demain']]);
  assert.deepEqual(read(named('Relancer l’analyse ?', ['Relancer ce soir', 'Relancer demain', 'Ne pas relancer'], 'o2')), ['yes-no', 'Relancer demain', 'Ne pas relancer', ['Relancer ce soir']]);
  // Labels that only look like a yes or a no: the choices as they are.
  const looks: [string, string[]][] = [
    ['Supprimer les anciens journaux ?', ['Les garder', 'Ne rien faire']],
    ['Les anciens journaux, je les supprime ?', ['Les garder', 'Aucun']],
    ['Garder les anciennes branches ?', ['Tout supprimer', 'Ne rien toucher']],
    ['Garder les anciennes branches ?', ['Garder seulement main', 'Aucune']],
    ['Fusionner les trois branches ?', ['Les deux premières seulement', 'Aucune']],
    ['Nettoyer les sauvegardes ?', ['Oui', 'Ne garder que la dernière']],
    ['Attendre avant de fusionner ?', ['Fusionner', 'Annuler']],
  ];
  for (const [title, labels] of looks) assert.equal(answersOf(named(title, labels)).shape, 'choices', title);
  assert.deepEqual(read(named('Annuler la commande ?', ['Annuler', 'Non, la garder'])), ['yes-no', 'Annuler', 'Non, la garder', []]);
  // The recommended one alone does not make a yes: "Oui" would hide a "wait".
  assert.deepEqual(read(named('Passer à la suite ?', ['Attendre demain', 'Y aller', 'Annuler'], 'o1'))[0], 'choices');
  // No refusal, an open question, an alternative: the choices as they are.
  assert.deepEqual(read(named('Garder ce nom ?', ['Attendre', 'Relancer'])), ['choices', '', '', ['Attendre', 'Relancer']]);
  assert.deepEqual(read(named('Quel format pour l’export ?', ['Tout', 'CSV', 'Aucun']))[0], 'choices');
  assert.deepEqual(read(named('Passer par le CSV ou le PDF ?', ['Oui, le CSV', 'Non, le PDF']))[0], 'choices');
});

test('a topic that waits is a question only when yes or no answers it', () => {
  const shape = (title: string) => answersOf(topicCard(title)).shape;
  assert.equal(shape('Je déploie la préprod ?'), 'yes-no');
  assert.equal(shape('Envoyer le message au transporteur'), 'todo');
  assert.equal(shape('Quel nom pour la page ?'), 'open');
  assert.equal(shape('On garde le bleu ou le vert ?'), 'open');
  assert.equal(shape('Je déploie ? Et je préviens l’équipe ?'), 'open');
  // Cut short: whether it asks or tells is not known.
  assert.equal(shape('Je déploie la préprod ce soir après la sauvegarde et je préviens…'), 'open');
  assert.equal(answersOf(topicCard('Envoyer le message')).no, undefined);
});

test('what an answer says keeps the option behind it and the words', () => {
  const corrections = named('Mettre en ligne les corrections ?', ['Toutes', 'Les deux visibles', 'Aucune']);
  assert.deepEqual(saidOf(card(), choose('no', ' pas ce soir ')), { as: 'no', label: '', text: 'pas ce soir' });
  assert.deepEqual(saidOf(corrections, choose('o1')), { as: 'yes', label: 'Toutes', text: '' });
  assert.deepEqual(saidOf(corrections, choose('o2')), { as: 'other', label: 'Les deux visibles', text: '' });
  assert.deepEqual(saidOf(corrections, { kind: 'reply', text: 'lundi' }), { as: 'other', label: '', text: 'lundi' });
  assert.equal(saidOf(topicCard('Envoyer le message'), choose('yes')).as, 'done');
  // The phone offers yes and no whatever the question: what was given is what is said.
  assert.equal(saidOf(topicCard('Envoyer le message'), choose('no')).as, 'no');
  assert.deepEqual(['yes', 'no'].map((o) => saidOf(topicCard('Quel nom pour la page ?'), choose(o)).as), ['yes', 'no']);
  assert.equal(saidOf(named('Quel format ?', ['CSV', 'PDF']), choose('o2')).as, 'choice');
});

test('only an answer that goes ahead is said to be final', () => {
  const final = card({ riskWhy: ['irreversible'] });
  assert.ok(commits(final, choose('yes')));
  assert.ok(!commits(final, choose('no')));
  assert.ok(!commits(final, { kind: 'reply', text: 'attends' }));
  assert.ok(!commits(card({ riskWhy: ['delete'] }), choose('yes')));
  // "Ne garder que…" erases the rest.
  const clean = { ...named('Nettoyer les sauvegardes ?', ['Oui', 'Ne garder que la dernière', 'Ne rien faire']), riskWhy: ['irreversible'] };
  assert.deepEqual(['o1', 'o2', 'o3'].map((o) => commits(clean, choose(o))), [true, true, false]);
});

test('one key, one answer', () => {
  const plain = answersOf(card());
  assert.deepEqual(questionKey(plain, 'o'), { do: 'answer', option: 'yes' });
  assert.deepEqual(questionKey(plain, 'N'), { do: 'answer', option: 'no' });
  assert.deepEqual(['a', 'v', 'd', 'arrowup', 'arrowdown'].map((k) => questionKey(plain, k)?.do), ['other', 'voice', 'detail', 'up', 'down']);
  for (const k of ['1', 'enter', 'm', ' ', 'j', 'l', 'escape']) assert.equal(questionKey(plain, k), null, k);
  const choices = answersOf(named('Quel format ?', ['CSV', 'PDF']));
  assert.deepEqual(questionKey(choices, '2'), { do: 'answer', option: 'o2' });
  for (const k of ['o', 'n', '3']) assert.equal(questionKey(choices, k), null, k);
  // Yes, no and one more choice: all three have their key.
  const more = answersOf(named('Mettre en ligne les corrections ?', ['Toutes', 'Les deux visibles', 'Aucune']));
  assert.deepEqual(['o', '1', 'n', '2'].map((k) => questionKey(more, k)), [{ do: 'answer', option: 'o1' }, { do: 'answer', option: 'o2' }, { do: 'answer', option: 'o3' }, null]);
  const todo = answersOf(topicCard('Envoyer le message'));
  assert.deepEqual(questionKey(todo, 'o'), { do: 'answer', option: 'yes' });
  assert.equal(questionKey(todo, 'n'), null);
});

const press = (key: string, over: Partial<Parameters<typeof replyKey>[0]> = {}) => ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false, isComposing: false, ...over });

test('in the words field: Enter answers, Shift+Enter breaks the line, Escape closes, letters are typed', () => {
  assert.equal(replyKey(press('Enter'), false), 'answer');
  assert.equal(replyKey(press('Enter', { shiftKey: true }), false), null);
  assert.equal(replyKey(press('Escape'), false), 'close');
  assert.equal(replyKey(press('v'), false), null);
  assert.equal(replyKey(press('o'), false), null);
  assert.equal(replyKey(press('Enter', { repeat: true }), false), 'swallow');
  // A word being composed (accents, IME) keeps its Enter.
  assert.equal(replyKey(press('Enter', { isComposing: true }), false), null);
});

test('while a dictation writes in the field, Enter and V end the speech and answer nothing', () => {
  assert.equal(replyKey(press('Enter'), true), 'end-speech');
  assert.equal(replyKey(press('v'), true), 'end-speech');
  assert.equal(replyKey(press('V'), true), 'end-speech');
  // V held to talk repeats into the field: it is not a second press.
  assert.equal(replyKey(press('v', { repeat: true }), true), 'swallow');
  assert.equal(replyKey(press('Enter', { repeat: true }), true), 'swallow');
  assert.equal(replyKey(press('v', { ctrlKey: true }), true), null);
  assert.equal(replyKey(press('V', { shiftKey: true }), true), null);
  assert.equal(replyKey(press('Escape'), true), 'close');
});

const drafted = (c: DecisionCard, answer: DecisionAnswer | null, text = ''): AnswerDrafts => ({ [c.id]: { asked: askedOf(c), title: c.title, answer, text } });

test('an answer only goes with the very question it was given to', () => {
  const c = card();
  const drafts = drafted(c, choose('yes'));
  assert.deepEqual(answerTo(drafts, c), choose('yes'));
  assert.equal(answerTo(drafts, { ...c, title: 'Changer de nom ?' }), null);
  assert.equal(answerTo(drafts, { ...c, options: optionsOf(['Garder', 'Changer'], '', '') }), null);
  assert.equal(answerTo(drafted(c, choose('maybe')), c), null);
  assert.equal(answerTo(drafted(c, { kind: 'reply', text: '  ' }), c), null);
});

test('an answer whose question went is told, once, and never when it was its own sending that closed it', () => {
  const a = card({ id: 1 });
  const b = card({ id: 2, title: 'Publier ?' });
  const c = card({ id: 3, title: 'Relire ?' });
  const drafts = { ...drafted(a, choose('yes')), ...drafted(b, choose('no')), ...drafted(c, null, 'à moitié') };
  const closed: ClosedDecision[] = [{ id: 1, status: 'expired', note: 'La question a changé.', choice: '', reply: '' }, { id: 2, status: 'decided', note: '', choice: 'no', reply: '' }];
  // Words being typed are the user's too: they are given back.
  assert.deepEqual(goneOf(drafts, [], closed), [{ id: 1, title: a.title, answered: false, note: 'La question a changé.', text: '' }, { id: 3, title: c.title, answered: false, note: '', text: 'à moitié' }]);
  // Another answer than theirs went first, from the phone: theirs did not count, and it says so.
  assert.deepEqual(goneOf(drafted(b, choose('no', 'pas ce soir')), [], [{ id: 2, status: 'decided', note: 'Répondu depuis le téléphone.', choice: 'yes', reply: '' }]), [{ id: 2, title: b.title, answered: true, note: 'Répondu depuis le téléphone.', text: 'pas ce soir' }]);
  assert.deepEqual(Object.keys(keptDrafts(drafts, [], closed)), ['1', '3']);
  assert.deepEqual(keptDrafts(drafted(c, null, ' '), [], []), {});
  assert.deepEqual(goneOf(drafts, [a, b, c], []), []);
  assert.deepEqual(Object.keys(keptDrafts(drafts, [a, b, c], [])), ['1', '2', '3']);
  assert.deepEqual(goneOf(drafts, [{ ...a, title: 'Autre question ?' }, b, c], []).map((g) => g.id), [1]);
});

test('the stored answers come back as they were, whatever else the storage holds', () => {
  const drafts = { ...drafted(card(), choose('yes', 'ce soir')), ...drafted(card({ id: 2 }), null, 'à moitié') };
  assert.deepEqual(parseDrafts(JSON.stringify(drafts)), drafts);
  for (const raw of [null, '', '{', '[]', '"x"', '{"a":1}', '{"1":null}', '{"1":{"asked":3}}']) assert.deepEqual(parseDrafts(raw), {}, String(raw));
  assert.equal(parseDrafts(JSON.stringify({ 1: { asked: 'q', title: 't', answer: { kind: 'later' }, text: '' } }))[1].answer, null);
});

test('a long answer, dictated, arrives whole; one that is too long is refused, never cut', () => {
  const long = 'mot '.repeat(1500).trim();
  const words = [choose('yes', long), { kind: 'reply', text: long } as const];
  for (const answer of words) assert.deepEqual(parseGiven([{ id: 1, asked: 'q', answer }]), [{ id: 1, asked: 'q', answer }]);
  const over = 'a'.repeat(DECISION_LIMITS.reply + 1);
  for (const answer of [choose('yes', over), { kind: 'reply', text: over }]) {
    assert.equal(parseGiven([{ id: 1, asked: 'q', answer }]), null);
    const kept = parseDrafts(JSON.stringify({ 1: { asked: 'q', title: 't', answer, text: over } }))[1];
    assert.equal(kept.answer, null);
    assert.equal(kept.text, over);
  }
});

test('what the window sends is checked: one well-formed answer a question', () => {
  const given = { id: 1, asked: 'q', answer: choose('yes') };
  assert.deepEqual(parseGiven([given]), [given]);
  for (const raw of [null, {}, [], [given, given], [{ ...given, id: '1' }], [{ ...given, answer: { kind: 'reply', text: ' ' } }], [given, 'x'], [{ id: 1, answer: choose('yes') }]]) assert.equal(parseGiven(raw), null, JSON.stringify(raw));
});

test('hundreds of long answers are stored once each, recognised once sent, and sent together', () => {
  const words = (id: number) => `${'Garde les deux versions. '.repeat(700)}${id}`;
  const asked = (id: number): AnswerDrafts[number] => ({ asked: 'q', title: `Question ${id} ?`, answer: { kind: 'reply', text: words(id) }, text: words(id) });
  const drafts: AnswerDrafts = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [i + 1, asked(i + 1)]));
  drafts[251] = { asked: 'q', title: 'À moitié ?', answer: { kind: 'choose', option: 'yes', reply: 'ce soir' }, text: 'pas fini' };
  const stored = storedDrafts(drafts);
  // Chromium gives a window 5 million characters.
  assert.ok(stored.length < 4_700_000, String(stored.length));
  assert.deepEqual(parseDrafts(stored), drafts);
  const sent = Array.from({ length: 250 }, (_, i): ClosedDecision => ({ id: i + 1, status: 'decided', note: '', choice: '', reply: replyMark(words(i + 1)) }));
  assert.deepEqual(goneOf(drafts, [], sent).map((g) => g.id), [251]);
  assert.equal(parseGiven(Array.from({ length: 250 }, (_, i) => ({ id: i + 1, asked: 'q', answer: { kind: 'reply', text: words(i + 1) } })))?.length, 250);
});
