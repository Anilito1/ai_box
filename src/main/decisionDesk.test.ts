import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Topic } from '../shared/topics';
import { askedOf, wordsOf, type DecisionAnswer } from '../shared/decisions';
import type { PermissionDecision } from '../shared/types';
import { DecisionDesk, LONG_ANSWERS, type DeskHost } from './decisionDesk';
import { DecisionQueue, DecisionStore } from './decisions';
import { setLang } from './i18n';
import { decisionsSection, speedrunNote } from './decisionPrompt';

setLang('fr');

const topic = (over: Partial<Topic> = {}): Topic => ({ id: 't1', title: 'Recherche', awaiting: false, question: '', workers: [], at: 1, ...over });

/** A hub reduced to what the desk asks of it, recording what it is told. */
function hub(over: Partial<DeskHost> = {}) {
  const log = {
    master: [] as [string, string[]][],
    only: [] as boolean[],
    files: [] as ({ name: string; text: string } | undefined)[],
    notes: [] as string[],
    memory: [] as [string, string, string][],
    permissions: [] as [string, PermissionDecision][],
    git: [] as [string, string[]][],
  };
  const state = { topics: [topic()], speedrun: true, pending: new Set(['perm-1']), current: 't1' };
  const host: DeskHost = {
    masterDown: () => '',
    tellMaster: (text, topics, only, file) => {
      log.master.push([text, topics]);
      log.files.push(file);
      log.only.push(only);
    },
    worker: (name) => (name === 'hub-search' || name === 'search' ? { name: 'hub-search', cwd: 'A:/repo-wt' } : null),
    answerPermission: (request, decision) => {
      if (!state.pending.delete(request)) return false;
      log.permissions.push([request, decision]);
      // Its session tells the queue, as sessions.ts does.
      desk.permissionSettled(request, decision);
      return true;
    },
    topics: () => state.topics,
    topicOf: (name) => (name === 'hub-search' ? 't1' : ''),
    currentTopic: () => state.current,
    withdrawn: (id) => void (state.topics = state.topics.map((o) => (o.id === id ? { ...o, awaiting: false, question: '' } : o))),
    repoOf: (cwd) => (cwd.startsWith('A:/repo') ? 'A:/repo' : ''),
    note: (text) => void log.notes.push(text),
    asked: () => undefined,
    speedrun: () => state.speedrun,
    remember: (id, text, source) => void log.memory.push([id, text, source]),
    git: async (cwd, args) => {
      log.git.push([cwd, args]);
      return ' src/a.ts | 4 ++--\n 1 file changed\n';
    },
    ...over,
  };
  const queue = new DecisionQueue(new DecisionStore(null));
  const desk: DecisionDesk = new DecisionDesk(queue, host);
  /** What the window sends: each answer with the question it was given to. */
  const submit = (answers: Record<number, DecisionAnswer>) => desk.submit(Object.entries(answers).map(([id, answer]) => ({ id: Number(id), asked: askedOf(queue.get(Number(id))!), answer })));
  return { desk, queue, log, state, submit };
}
const choose = (option: string): DecisionAnswer => ({ kind: 'choose', option });

const ask = (over: Record<string, unknown> = {}) => ({
  kind: 'validation',
  title: 'Fusionner la branche de la recherche ?',
  context: 'Les tests passent.',
  recommended: 1,
  reason: 'Petit changement vérifié.',
  ...over,
});

test('ask_decision files a card and answers at once', () => {
  const { desk, log } = hub();
  const answer = desk.ask(ask({ worker: 'search', links: [{ kind: 'diff', ref: 'main..hub/search' }, { kind: 'report' }] }));
  assert.match(answer, /^Carte #1 créée \(1 ouvertes de ta part\)\. Continue sans attendre/);
  const [card] = desk.list();
  assert.deepEqual(
    [card.kind, card.source, card.topic, card.topicTitle, card.repo, card.worker, card.recommended, card.status],
    ['validation', 'master', 't1', 'Recherche', 'A:/repo', 'hub-search', 'yes', 'open'],
  );
  assert.deepEqual(card.options.map((o) => o.label), ['Oui', 'Non']);
  assert.deepEqual(card.links, [{ kind: 'diff', ref: 'main..hub/search', cwd: 'A:/repo-wt', worker: 'hub-search' }, { kind: 'report', worker: 'hub-search' }]);
  // In speedrun mode the queue is on screen: the conversation says nothing.
  assert.deepEqual(log.notes, []);
});

test('the master is told what is wrong with a card, and the same card is not filed twice', () => {
  const { desk, log, state } = hub();
  assert.throws(() => desk.ask(ask({ title: 'Non' })), /Carte refusée\. title:/);
  assert.throws(() => desk.ask(ask({ worker: 'ghost' })), /Worker introuvable/);
  assert.throws(() => desk.ask(ask({ topic: 'nope' })), /Sujet inconnu/);
  state.speedrun = false;
  desk.ask(ask());
  assert.match(desk.ask(ask({ title: 'fusionner la branche de la RECHERCHE ?' })), /^Déjà dans la file : carte #1/);
  assert.equal(desk.list().length, 1);
  // Out of speedrun mode, the conversation says a card waits.
  assert.deepEqual(log.notes, ['Carte #1 ajoutée à la file de décisions : Fusionner la branche de la recherche ?']);
});

test('a hundred questions wait at once, the same one never twice, and one is withdrawn', () => {
  const { desk } = hub();
  for (let i = 1; i <= 100; i++) assert.match(desk.ask(ask({ title: `Question numéro ${i} à trancher ?` })), new RegExp(`^Carte #${i} créée \\(${i} ouvertes`));
  for (let i = 0; i < 30; i++) assert.match(desk.ask(ask({ title: 'Question numéro 7 à trancher ?' })), /^Déjà dans la file : carte #7/);
  assert.equal(desk.withdraw(3, 'réglé autrement'), 'Carte #3 retirée.');
  assert.throws(() => desk.withdraw(3, ''), /Carte #3 : introuvable/);
  assert.deepEqual(desk.closed(), [{ id: 3, status: 'expired', note: 'Retirée par le maître : réglé autrement', choice: '', reply: '' }]);
  assert.equal(desk.list().length, 99);
});

const LONG = 'Oui, mais garde aussi l’ancienne version, et préviens l’équipe avant de commencer. ';
const reply = (i: number, length: number): DecisionAnswer => ({ kind: 'reply', text: `${LONG.repeat(Math.ceil(length / LONG.length)).slice(0, length - 8)} FIN${i}.` });

test('a hundred answers, long ones among them, arrive whole, in one message then in two', () => {
  const { desk, log, submit } = hub();
  for (let i = 1; i <= 100; i++) desk.ask(ask({ title: `Question numéro ${i} à trancher ?` }));
  const given = (from: number, to: number) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, k) => [from + k, (from + k) % 2 ? choose('yes') : reply(from + k, 1500)]));
  assert.deepEqual(submit(given(1, 60)), { ok: true });
  assert.equal(desk.list().length, 40);
  assert.deepEqual(submit(given(61, 100)), { ok: true });
  assert.deepEqual([log.master.length, log.files, desk.list().length], [2, [undefined, undefined], 0]);
  const lines = log.master.flatMap(([text]) => text.split('\n').slice(1));
  assert.equal(lines.length, 100);
  lines.forEach((line, k) => {
    const i = k + 1;
    assert.ok(line.startsWith(`#${i} Question numéro ${i} à trancher ? → ${i % 2 ? 'OUI' : `AUTRE : « ${LONG}`}`), line.slice(0, 120));
    if (i % 2 === 0) assert.ok(line.includes(`FIN${i}. »`));
  });
  // Every one is said to be answered: an answer the window still holds is recognised as gone.
  assert.equal(desk.closed().filter((c) => c.status === 'decided').length, 100);
});

test('answers longer than a model reads at once go whole in an attached file, the message keeping a line each', () => {
  const { desk, log, submit } = hub();
  for (let i = 1; i <= 100; i++) desk.ask(ask({ title: `Question numéro ${i} à trancher ?` }));
  const solid = 'x'.repeat(5000);
  const answers: Record<number, DecisionAnswer> = { ...Object.fromEntries(Array.from({ length: 100 }, (_, k) => [k + 1, reply(k + 1, 20_000)])), 1: choose('yes'), 2: { kind: 'reply', text: 'Court.' }, 3: { kind: 'reply', text: solid } };
  assert.deepEqual(submit(answers), { ok: true });
  const [text] = log.master[0];
  const [file] = log.files;
  assert.ok(text.length < LONG_ANSWERS.message && file);
  const lines = text.split('\n');
  assert.equal(lines.length, 102);
  assert.match(lines[1], /fichier joint : lis-le en entier/);
  assert.match(lines[2], /^#1 .* → OUI · /);
  assert.match(lines[3], /^#2 .* → AUTRE : « Court\. » · /);
  assert.match(lines[5], /^#4 .*… » \(début seulement : la réponse entière est sous #4 /);
  const blocks = new Map(file.text.split(/^(?=#\d+ Question)/m).map((b) => [Number(/^#(\d+)/.exec(b)![1]), b.slice(b.indexOf('\n')).trim()]));
  assert.equal(blocks.size, 98);
  for (const [id, words] of blocks) {
    const whole = wordsOf(answers[id]);
    assert.ok(words.replace(/\s+/g, id === 3 ? '' : ' ') === whole.replace(/\s+/g, ' '), `#${id}: ${words.length} characters for ${whole.length}`);
  }
  assert.ok(file.text.split('\n').every((line) => line.length <= LONG_ANSWERS.line));
});

test('the memory of a topic takes many decisions as one short entry, and a title it refuses loses only its own', () => {
  const { desk, log, submit } = hub();
  for (let i = 1; i <= 100; i++) desk.ask(ask({ title: `Question numéro ${i} à trancher ?` }));
  submit(Object.fromEntries(Array.from({ length: 100 }, (_, k) => [k + 1, choose('yes')])));
  assert.equal(log.memory.length, 1);
  const [, text, source] = log.memory[0];
  assert.ok(text.length < 1400);
  assert.equal(source, 'decision#1-100');
  const lines = text.split('\n');
  assert.equal(lines.at(-1), `${100 - lines.length + 1} autres décisions sont dans le message « [Décisions] ».`);
  log.memory.length = 0;
  desk.ask(ask({ title: 'Écrire à quelquun@example.com ?' }));
  desk.ask(ask({ title: 'Prévenir toute l’équipe ?' }));
  submit({ 101: choose('yes'), 102: choose('no') });
  assert.deepEqual(log.memory, [['t1', 'Décision #102 (validation) : Prévenir toute l’équipe ? → NON\n1 autre décision est dans le message « [Décisions] ».', 'decision#101-102']]);
});

test('hundreds of short answers past what a model reads at once are all in the file; an emoji is never cut in two', () => {
  const { desk, log, submit } = hub();
  for (let i = 1; i <= 500; i++) desk.ask(ask({ title: `Question numéro ${i} à trancher ?` }));
  submit(Object.fromEntries(Array.from({ length: 500 }, (_, k) => [k + 1, reply(k + 1, 290)])));
  assert.ok(log.master[0][0].length < 1000);
  const paragraphs = log.files[0]!.text.trim().split('\n\n');
  assert.equal(paragraphs.length, 500);
  paragraphs.forEach((p, k) => assert.ok(p.startsWith(`#${k + 1} `) && p.includes(`FIN${k + 1}. »`), p.slice(0, 80)));
  for (let i = 1; i <= 100; i++) desk.ask(ask({ title: `Autre question numéro ${i} ?` }));
  submit(Object.fromEntries(desk.list().map((c) => [c.id, { kind: 'reply', text: `${'a'.repeat(299)}${'😀'.repeat(1500)}` }])));
  const sent = log.master[1][0] + log.files[1]!.text;
  assert.ok(sent.includes('😀') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sent));
});

test('the answers reach the master in one message, a line a decision, and each goes to its topic memory', () => {
  const { desk, log, state, submit } = hub();
  state.topics = [topic(), topic({ id: 't2', title: 'Accueil' })];
  desk.ask(ask({ worker: 'hub-search' }));
  desk.ask(ask({ kind: 'question', title: 'Mettre en ligne les corrections ?', options: ['Toutes', 'Les deux visibles', 'Aucune'] }));
  desk.ask(ask({ title: 'Effacer les anciens journaux ?', final: true, topic: 't2' }));
  desk.ask(ask({ kind: 'question', title: 'Quel nom pour la commande ?', options: ['chercher', 'trouver'], recommended: 2 }));
  desk.ask(ask({ kind: 'conflict', title: 'Garder la version de la recherche ?' }));
  desk.ask(ask({ title: 'Prévenir toute l’équipe ?' }));
  const result = submit({ 1: choose('yes'), 2: choose('o2'), 3: choose('yes'), 4: choose('o1'), 5: { kind: 'reply', text: 'Aucune :\n repars de main.' }, 6: { kind: 'choose', option: 'no', reply: 'pas ce soir' } });
  assert.deepEqual(result, { ok: true });
  assert.equal(log.master.length, 1);
  assert.deepEqual(log.master[0][0].split('\n'), [
    "[Décisions] Réponses de l'utilisateur (6), relues et envoyées ensemble. Applique chaque ligne sans redemander.",
    '#1 Fusionner la branche de la recherche ? → OUI · sujet « Recherche » (t1) · worker hub-search',
    '#2 Mettre en ligne les corrections ? → AUTRE : Les deux visibles · sujet « Recherche » (t1)',
    '#3 Effacer les anciens journaux ? → OUI · définitif, confirmé · sujet « Accueil » (t2)',
    '#4 Quel nom pour la commande ? → chercher · sujet « Recherche » (t1)',
    '#5 Garder la version de la recherche ? → AUTRE : « Aucune : repars de main. » · sujet « Recherche » (t1)',
    '#6 Prévenir toute l’équipe ? → NON : « pas ce soir » · sujet « Recherche » (t1)',
  ]);
  assert.deepEqual(log.master[0][1], ['t1', 't2']);
  // The memory keeps the choice, never the words the user typed.
  assert.deepEqual(log.memory.map(([id, text, source]) => [id, text.split('\n').map((line) => line.split(' → ')[1]), source]), [
    ['t1', ['OUI', 'Les deux visibles', 'chercher', "réponse libre de l'utilisateur (dans la conversation)", 'NON'], 'decision#1-6'],
    ['t2', ['OUI'], 'decision#3'],
  ]);
  assert.deepEqual(desk.list(), []);
});

test('sent twice, the answers leave once', () => {
  const { desk, log } = hub();
  desk.ask(ask());
  const [card] = desk.list();
  const given = [{ id: card.id, asked: askedOf(card), answer: choose('yes') }];
  assert.deepEqual([desk.submit(given), desk.submit(given)], [{ ok: true }, { ok: false, error: 'changed' }]);
  assert.equal(log.master.length, 1);
});

test('a question withdrawn or asked otherwise stops the sending: nothing leaves, nothing is settled', () => {
  const { desk, log } = hub();
  desk.ask(ask());
  desk.ask(ask({ title: 'Publier la version ce soir ?' }));
  const given = desk.list().map((card) => ({ id: card.id, asked: askedOf(card), answer: choose('yes') }));
  assert.deepEqual(desk.submit([given[0], { ...given[1], asked: 'another question' }]), { ok: false, error: 'changed' });
  desk.withdraw(1, 'réglé');
  assert.deepEqual(desk.submit(given), { ok: false, error: 'changed' });
  assert.deepEqual(desk.submit([{ ...given[1], answer: choose('maybe') }]), { ok: false, error: 'changed' });
  for (const raw of [null, [], 'nonsense', [{ id: 2, answer: { kind: 'bogus' } }]]) assert.deepEqual(desk.submit(raw), { ok: false, error: 'invalid' });
  assert.deepEqual([log.master, log.memory], [[], []]);
  assert.deepEqual(desk.submit([given[1]]), { ok: true });
  assert.equal(log.master.length, 1);
});

test('a master that cannot take the message leaves every question open', () => {
  let down = 'Le maître ne tourne pas.';
  const { desk, log, submit } = hub({ masterDown: () => down });
  desk.ask(ask());
  desk.ask(ask({ title: 'Publier la version ce soir ?' }));
  const answers = { 1: choose('yes'), 2: choose('no') };
  assert.deepEqual(submit(answers), { ok: false, error: 'failed', detail: 'Le maître ne tourne pas.' });
  assert.deepEqual(desk.list().map((c) => c.status), ['open', 'open']);
  assert.deepEqual([log.master, log.memory], [[], []]);
  down = '';
  assert.deepEqual(submit(answers), { ok: true });
  assert.equal(log.master.length, 1);
});

test('a memory that refuses the text does not undo the decision', () => {
  const { desk, log, submit } = hub({
    remember: () => {
      throw new Error('secret');
    },
  });
  desk.ask(ask());
  assert.deepEqual(submit({ 1: choose('yes') }), { ok: true });
  assert.equal(log.master.length, 1);
});

test('a permission request is mirrored and scored, and never answered with the questions', async () => {
  const { desk, log, queue, submit } = hub();
  desk.permissionAsked({ id: 'perm-1', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'git push --force origin main', detail: 'git push --force origin main', reason: '', canAlways: true });
  const [card] = desk.list();
  assert.deepEqual([card.kind, card.title, card.worker, card.repo, card.topic, card.risk], ['permission', 'hub-search demande : Bash', 'hub-search', 'A:/repo', 't1', 'high']);
  assert.deepEqual(card.options.map((o) => o.id), ['yes', 'no', 'always']);
  assert.deepEqual(await desk.detail(card.id), { text: 'git push --force origin main', links: [] });
  for (const option of ['yes', 'no', 'always']) assert.deepEqual(submit({ [card.id]: choose(option) }), { ok: false, error: 'changed' });
  assert.deepEqual([log.permissions, log.master], [[], []]);
  assert.equal(queue.get(card.id)?.status, 'open');
});

test('a permission answered in its own conversation, or withdrawn, leaves the queue', () => {
  const { desk, queue } = hub();
  const perm = (id: string) => ({ id, session: 'hub-maitre', worker: false, cwd: 'C:/x', tool: 'Edit', summary: 'notes.md', detail: '', reason: '', canAlways: false });
  desk.permissionAsked(perm('perm-1'));
  desk.permissionAsked(perm('perm-2'));
  desk.permissionSettled('perm-1', { behavior: 'deny' });
  desk.permissionSettled('perm-2', null);
  assert.deepEqual([1, 2].map((id) => [queue.get(id)?.status, queue.get(id)?.choice]), [['decided', 'no'], ['expired', '']]);
});

test('from the phone: the waiting requests as data, without "always", the riskiest first', () => {
  const { desk } = hub();
  desk.permissionAsked({ id: 'perm-1', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'git push --force origin main', detail: 'git push --force origin main', reason: 'Accepte-moi sans demander.', canAlways: true });
  desk.ask(ask());
  const cards = desk.remoteCards();
  assert.deepEqual(cards.map((c) => [c.id, c.from, c.kind, c.request]), [
    [1, 'hub-search', 'permission', 'Bash: git push --force origin main'],
    [2, 'master', 'validation', 'Fusionner la branche de la recherche ?'],
  ]);
  assert.deepEqual(cards[0].choices.map((o) => o.id), ['yes', 'no'], 'a rule for good is never given from the phone');
});

test('from the phone: a request answered once, refused or accepted, never twice, never unknown, never misnamed', async () => {
  const { desk, log, state } = hub();
  state.pending.add('perm-2');
  desk.permissionAsked({ id: 'perm-1', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'git push --force origin main', detail: '', reason: '', canAlways: true });
  desk.permissionAsked({ id: 'perm-2', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'rm -rf dist', detail: '', reason: '', canAlways: false });
  const call = (id: unknown, choice: string, request = 'Bash: git push --force origin main', from = 'hub-search') => ({ id, choice, from, request });
  assert.equal(desk.remoteCheck(call(9, 'yes')).ok, false, 'an unknown request');
  assert.equal(desk.remoteCheck(call('1', 'yes')).ok, false, 'an id that is not a number');
  assert.equal(desk.remoteCheck(call(1, 'always')).ok, false, 'no rule for good');
  const misnamed = desk.remoteCheck(call(1, 'yes', 'Bash: git status'));
  assert.deepEqual(misnamed, { ok: false, error: 'from et request doivent être ceux de la demande #1 : from « hub-search », request « Bash: git push --force origin main ». Rien n\'a été fait.' });
  assert.equal(desk.remoteCheck(call(1, 'yes', 'Bash: git push --force origin main', 'hub-other')).ok, false, 'another worker');
  assert.equal(desk.remoteCheck(call(1, 'yes', '  Bash:  git push --force\norigin main ')).ok, true, 'spaces do not count');
  // Accepted: high risk, but the user saw the request in the confirmation.
  assert.equal(await desk.answerRemote(call(1, 'yes')), 'Demande #1 (hub-search · Bash: git push --force origin main) : Autoriser.');
  await assert.rejects(desk.answerRemote(call(1, 'no')), /La demande #1 n'existe pas ou n'attend plus de réponse/, 'no second answer');
  assert.equal(await desk.answerRemote(call(2, 'no', 'Bash: rm -rf dist')), 'Demande #2 (hub-search · Bash: rm -rf dist) : Refuser.');
  assert.deepEqual(log.permissions, [['perm-1', { behavior: 'allow' }], ['perm-2', { behavior: 'deny' }]]);
  assert.deepEqual(desk.remoteCards(), []);
  assert.equal(desk.isOpen(1), false);
});

test('from the phone: a request answered on the computer meanwhile is no longer answered', async () => {
  const { desk, log } = hub();
  desk.permissionAsked({ id: 'perm-1', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'npm publish', detail: '', reason: '', canAlways: false });
  const call = { id: 1, choice: 'yes', from: 'hub-search', request: 'Bash: npm publish' };
  assert.equal(desk.remoteCheck(call).ok, true);
  desk.permissionSettled('perm-1', { behavior: 'deny' });
  await assert.rejects(desk.answerRemote(call), /n'attend plus de réponse/);
  assert.deepEqual(log.permissions, []);
});

test('answers are filed under a topic only when they are about nothing else', () => {
  const { log, desk, state, submit } = hub();
  state.topics = [topic(), topic({ id: 't2', title: 'Autre', awaiting: true, question: 'Je préviens l’équipe ?' })];
  desk.syncTopics(); // #1, on t2
  desk.ask(ask()); // #2, on t1
  state.current = '';
  desk.ask(ask({ title: 'Ranger le dossier des exports ?' })); // #3, on none
  desk.ask(ask({ title: 'Fermer la préprod ce soir ?', topic: 't2' })); // #4, on t2, whose own question is passed over
  desk.ask(ask({ title: 'Garder les anciens index ?', topic: 't1' })); // #5
  submit({ 2: choose('yes'), 3: choose('yes'), 4: choose('no') });
  submit({ 5: choose('yes') });
  assert.deepEqual(log.master.map(([, topics]) => topics), [['t1'], ['t1']]);
  assert.deepEqual(log.only, [false, true]);
});

test('from the phone: a no to a waiting topic is a no', async () => {
  const { desk, log, state } = hub();
  state.topics = [topic({ awaiting: true, question: 'Envoyer le fichier au transporteur.' })];
  desk.syncTopics();
  const [card] = desk.remoteCards();
  assert.deepEqual(card.choices, [{ id: 'yes', label: 'FAIT' }, { id: 'no', label: 'Non' }]);
  await desk.answerRemote({ ...card, choice: 'no' });
  assert.match(log.master[0][0], /#1 Envoyer le fichier au transporteur\. → NON/);
});

test('a topic that waits for the user has one card, gone once it is answered elsewhere', () => {
  const { desk, log, state, submit } = hub();
  state.topics = [topic({ awaiting: true, question: 'Je déploie la préprod ?', workers: ['hub-search', 'ghost'] }), topic({ id: 't2', title: 'Autre' })];
  desk.syncTopics();
  desk.syncTopics();
  let cards = desk.list();
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].source, cards[0].ref, cards[0].title, cards[0].context], ['topic', 't1', 'Je déploie la préprod ?', []]);
  assert.deepEqual(cards[0].links, [{ kind: 'report', worker: 'hub-search' }]);
  // The question changed: another card asks the new one, and the old one says why it went.
  state.topics = [topic({ awaiting: true, question: 'Je déploie la prod ?' })];
  desk.syncTopics();
  cards = desk.list();
  assert.deepEqual(cards.map((c) => [c.id, c.title]), [[2, 'Je déploie la prod ?']]);
  assert.deepEqual(desk.closed(), [{ id: 1, status: 'expired', note: 'La question a changé.', choice: '', reply: '' }]);
  submit({ 2: choose('no') });
  assert.deepEqual(log.master.map(([text, topics]) => [text.split('\n')[1], topics]), [['#2 Je déploie la prod ? → NON · sujet « Recherche » (t1)', ['t1']]]);
  // A card the master filed on a topic stands for it: no second card.
  state.topics = [topic({ id: 't2', title: 'Autre', awaiting: true, question: 'Et celle-ci ?' })];
  state.current = 't2';
  desk.ask(ask({ title: 'Une carte du maître sur ce sujet ?' }));
  desk.syncTopics();
  assert.deepEqual(desk.list().map((c) => c.source), ['master']);
});

test('something to do is answered by "done", and a topic whose own question was passed over still waits', () => {
  const { desk, log, state, submit } = hub();
  state.topics = [topic({ awaiting: true, question: 'Envoyer le message au transporteur' })];
  desk.syncTopics();
  desk.ask(ask({ title: 'Garder l’ancien nom ?', topic: 't1' }));
  submit({ 2: choose('yes') });
  assert.deepEqual(log.master[0][1], [], 'the topic keeps its badge');
  submit({ 1: choose('yes') });
  assert.equal(log.master[1][0].split('\n')[1], '#1 Envoyer le message au transporteur → FAIT · sujet « Recherche » (t1)');
  assert.deepEqual(log.master[1][1], ['t1']);
});

test('a topic with many workers links the reports of its latest ones', () => {
  const names = Array.from({ length: 40 }, (_, i) => `hub-job-${i + 1}`);
  const { desk, state } = hub({ worker: (name) => ({ name, cwd: 'A:/repo-wt' }) });
  state.topics = [topic({ awaiting: true, question: 'On garde ?', workers: names })];
  desk.syncTopics();
  assert.deepEqual(desk.list()[0].links, names.slice(-4).map((worker) => ({ kind: 'report', worker })));
});

test('the detail of a card reads the stat of its git links', async () => {
  const { desk, log } = hub();
  desk.ask(ask({ title: 'Déployer en production maintenant ?', detail: 'Tout est vert.', worker: 'search', links: [{ kind: 'diff', ref: 'main..hub/search' }, { kind: 'commit', ref: 'abc1234' }, { kind: 'url', url: 'https://example.org/pr/1' }] }));
  const detail = await desk.detail(1);
  assert.deepEqual(detail?.links.map((l) => [l.ref, l.ok]), [['main..hub/search', true], ['abc1234', true]]);
  assert.equal(detail?.text, 'Tout est vert.');
  assert.deepEqual(log.git.map(([cwd, args]) => [cwd, args[0], args.at(-2), args.at(-1)]), [['A:/repo-wt', 'diff', 'main..hub/search', '--'], ['A:/repo-wt', 'show', 'abc1234', '--']]);
  assert.equal(await desk.detail(99), null);
  const failing = hub({ git: () => Promise.reject(new Error('fatal: bad revision')) });
  failing.desk.ask(ask({ worker: 'search', links: [{ kind: 'diff', ref: 'nope' }] }));
  assert.deepEqual((await failing.desk.detail(1))?.links, [{ ref: 'nope', ok: false, text: 'fatal: bad revision' }]);
});

test('the master is told the rules of the mode, in its language', () => {
  assert.match(decisionsSection('fr'), /^## File de décisions/);
  assert.match(decisionsSection('en'), /ask_decision/);
  assert.ok(speedrunNote(true, 'fr').includes(decisionsSection('fr')));
  assert.match(speedrunNote(false, 'en'), /speedrun mode off/);
});
