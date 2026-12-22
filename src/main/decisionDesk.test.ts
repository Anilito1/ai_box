import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Topic } from '../shared/topics';
import type { PermissionDecision } from '../shared/types';
import { DecisionDesk, type DeskHost } from './decisionDesk';
import { DecisionQueue, DecisionStore } from './decisions';
import { setLang } from './i18n';
import { decisionsSection, speedrunNote } from './decisionPrompt';

setLang('fr');

const topic = (over: Partial<Topic> = {}): Topic => ({ id: 't1', title: 'Recherche', awaiting: false, question: '', workers: [], at: 1, ...over });

/** A hub reduced to what the desk asks of it, recording what it is told. */
function hub(over: Partial<DeskHost> = {}) {
  const log = {
    master: [] as [string, string][],
    workers: [] as [string, string][],
    notes: [] as string[],
    memory: [] as [string, string, string][],
    permissions: [] as [string, PermissionDecision][],
    git: [] as [string, string[]][],
  };
  const state = { topics: [topic()], speedrun: true, pending: new Set(['perm-1']), current: 't1' };
  const host: DeskHost = {
    masterDown: () => '',
    tellMaster: (text, id) => void log.master.push([text, id]),
    tellWorker: async (name, text) => void log.workers.push([name, text]),
    worker: (name) => (name === 'hub-search' || name === 'search' ? { name: 'hub-search', cwd: 'A:/repo-wt', alive: true } : null),
    answerPermission: (request, decision) => {
      if (!state.pending.delete(request)) return false;
      log.permissions.push([request, decision]);
      return true;
    },
    topics: () => state.topics,
    topicOf: (name) => (name === 'hub-search' ? 't1' : ''),
    currentTopic: () => state.current,
    repoOf: (cwd) => (cwd.startsWith('A:/repo') ? 'A:/repo' : ''),
    note: (text) => void log.notes.push(text),
    speedrun: () => state.speedrun,
    remember: (id, text, source) => void log.memory.push([id, text, source]),
    git: async (cwd, args) => {
      log.git.push([cwd, args]);
      return ' src/a.ts | 4 ++--\n 1 file changed\n';
    },
    ...over,
  };
  const queue = new DecisionQueue(new DecisionStore(null));
  return { desk: new DecisionDesk(queue, host), queue, log, state };
}

const ask = (over: Record<string, unknown> = {}) => ({
  kind: 'validation',
  title: 'Fusionner la branche de la recherche ?',
  context: ['Les tests passent.'],
  recommended: 1,
  reason: 'Petit changement vérifié.',
  risk: 'low',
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
  assert.match(desk.ask(ask({ title: 'fusionner la branche de la RECHERCHE' })), /^Déjà dans la file : carte #1/);
  assert.equal(desk.list().length, 1);
  // Out of speedrun mode, the conversation says a card waits.
  assert.deepEqual(log.notes, ['Carte #1 ajoutée à la file de décisions : Fusionner la branche de la recherche ?']);
});

test('the master cannot flood the queue', () => {
  const { desk } = hub();
  for (let i = 0; i < 20; i++) desk.ask(ask({ title: `Question numéro ${i} à trancher ?` }));
  assert.throws(() => desk.ask(ask({ title: 'Une question de trop ?' })), /déjà 20 cartes ouvertes/);
  assert.equal(desk.withdraw(3, 'réglé autrement'), 'Carte #3 retirée.');
  assert.throws(() => desk.withdraw(3, ''), /Carte #3 : introuvable/);
  assert.equal(desk.list().find((c) => c.id === 3)?.note, 'Retirée par le maître : réglé autrement');
  desk.ask(ask({ title: 'Une question de plus ?' }));
});

test('an answer goes to the master as one structured message per topic and into the topic memory', async () => {
  const { desk, log } = hub();
  desk.ask(ask());
  desk.ask(ask({ kind: 'question', title: 'Quel nom pour la commande ?', options: ['chercher', 'trouver', 'fouiller'], recommended: 2 }));
  desk.ask(ask({ kind: 'conflict', title: 'Garder la version de quel worker ?', options: ['La première', 'La seconde'], recommended: 1 }));
  const results = await desk.act([
    { id: 1, action: { kind: 'choose', option: 'yes' } },
    { id: 2, action: { kind: 'choose', option: 'o1' } },
    { id: 3, action: { kind: 'reply', text: 'Aucune : repars de main.' } },
    { id: 9, action: { kind: 'bogus' } },
    'nonsense',
  ]);
  assert.deepEqual(results.map((r) => r.ok), [true, true, true]);
  assert.deepEqual(log.master, [
    [
      [
        '[Décision #1 · validation] Fusionner la branche de la recherche ?\n→ Oui (ta recommandation)',
        '[Décision #2 · question] Quel nom pour la commande ?\n→ chercher (tu recommandais : trouver)',
        '[Décision #3 · conflit] Garder la version de quel worker ?\n→ Réponse : Aucune : repars de main.',
      ].join('\n\n'),
      't1',
    ],
  ]);
  // The memory keeps the choice, never the words the user typed.
  assert.deepEqual(log.memory, [
    ['t1', 'Décision #1 (validation) : Fusionner la branche de la recherche ? → Oui', 'decision#1'],
    ['t1', 'Décision #2 (question) : Quel nom pour la commande ? → chercher', 'decision#2'],
    ['t1', "Décision #3 (conflit) : Garder la version de quel worker ? → réponse libre de l'utilisateur (dans la conversation)", 'decision#3'],
  ]);
  assert.deepEqual(desk.list().map((c) => [c.id, c.status, c.choice]), [[3, 'decided', ''], [2, 'decided', 'o1'], [1, 'decided', 'yes']]);
});

test('an answer meant for a worker reaches it directly, and the master knows', async () => {
  const { desk, log } = hub();
  desk.ask(ask({ worker: 'hub-search', answer_to: 'worker' }));
  await desk.act([{ id: 1, action: { kind: 'choose', option: 'no' } }]);
  assert.deepEqual(log.workers, [['hub-search', '[Décision #1 · validation] Fusionner la branche de la recherche ?\n→ Non (tu recommandais : Oui)']]);
  assert.equal(log.master[0][0], '[Décision #1 · validation] Fusionner la branche de la recherche ?\n→ Non (tu recommandais : Oui)\n(Déjà transmis à hub-search : ne le relaie pas.)');
  assert.equal(desk.list()[0].note, 'Envoyé à hub-search et au maître.');
});

test('a worker that cannot be reached leaves the answer to the master', async () => {
  const { desk, log } = hub({ tellWorker: () => Promise.reject(new Error('ended')) });
  desk.ask(ask({ worker: 'hub-search', answer_to: 'worker' }));
  await desk.act([{ id: 1, action: { kind: 'choose', option: 'yes' } }]);
  assert.match(log.master[0][0], /\(hub-search n'a pas pu être joint : transmets-lui\.\)$/);
});

test('later sends nothing, and a master that is down keeps the card open', async () => {
  let down = '';
  const { desk, log } = hub({ masterDown: () => down });
  desk.ask(ask());
  assert.deepEqual(await desk.act([{ id: 1, action: { kind: 'later' } }]), [{ id: 1, ok: true }]);
  assert.equal(desk.list()[0].status, 'deferred');
  down = 'Le maître ne tourne pas.';
  assert.deepEqual(await desk.act([{ id: 1, action: { kind: 'choose', option: 'yes' } }]), [{ id: 1, ok: false, error: 'failed', detail: 'Le maître ne tourne pas.' }]);
  assert.equal(desk.list()[0].status, 'deferred');
  assert.deepEqual([log.master, log.memory], [[], []]);
});

test('a memory that refuses the text does not undo the decision', async () => {
  const { desk, log } = hub({
    remember: () => {
      throw new Error('secret');
    },
  });
  desk.ask(ask());
  assert.deepEqual(await desk.act([{ id: 1, action: { kind: 'choose', option: 'yes' } }]), [{ id: 1, ok: true }]);
  assert.equal(log.master.length, 1);
});

test('a permission request is mirrored, scored and answered from the queue', async () => {
  const { desk, log, queue } = hub();
  desk.permissionAsked({ id: 'perm-1', session: 'hub-search', worker: true, cwd: 'A:/repo-wt', tool: 'Bash', summary: 'git push --force origin main', detail: 'git push --force origin main', reason: '', canAlways: true });
  const [card] = desk.list();
  assert.deepEqual([card.kind, card.title, card.worker, card.repo, card.topic, card.risk], ['permission', 'hub-search demande : Bash', 'hub-search', 'A:/repo', 't1', 'high']);
  assert.deepEqual(card.options.map((o) => o.id), ['yes', 'no', 'always']);
  // High risk: the detail first.
  assert.deepEqual(await desk.act([{ id: card.id, action: { kind: 'choose', option: 'yes' } }]), [{ id: card.id, ok: false, error: 'look' }]);
  assert.deepEqual(await desk.detail(card.id), { text: 'git push --force origin main', links: [] });
  assert.deepEqual(await desk.act([{ id: card.id, action: { kind: 'choose', option: 'always' } }]), [{ id: card.id, ok: true }]);
  assert.deepEqual(log.permissions, [['perm-1', { behavior: 'always' }]]);
  assert.equal(queue.get(card.id)?.choice, 'always');
});

test('a reply to a permission card refuses it with the words, and a request that went away says so', async () => {
  const { desk, log, state } = hub();
  const perm = (id: string) => ({ id, session: 'hub-maitre', worker: false, cwd: 'C:/x', tool: 'Edit', summary: 'notes.md', detail: '', reason: '', canAlways: false });
  desk.permissionAsked(perm('perm-1'));
  await desk.act([{ id: 1, action: { kind: 'reply', text: 'Pas ce fichier.' } }]);
  assert.deepEqual(log.permissions, [['perm-1', { behavior: 'deny', message: 'Pas ce fichier.' }]]);
  desk.permissionAsked(perm('perm-2'));
  const [result] = await desk.act([{ id: 2, action: { kind: 'choose', option: 'yes' } }]);
  assert.deepEqual(result, { id: 2, ok: false, error: 'failed', detail: "Cette demande n'attend plus de réponse." });
  // Answered in its own conversation, or withdrawn by the CLI.
  state.pending.add('perm-3');
  desk.permissionAsked(perm('perm-3'));
  desk.permissionSettled('perm-3', { behavior: 'deny' });
  desk.permissionSettled('perm-2', null);
  assert.deepEqual(desk.list().map((c) => [c.id, c.status, c.choice]).sort(), [[1, 'decided', ''], [2, 'expired', ''], [3, 'decided', 'no']]);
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
  assert.deepEqual(await desk.act([{ id: 1, action: { kind: 'choose', option: 'no' } }]), [{ id: 1, ok: true }]);
  await assert.rejects(desk.answerRemote(call), /n'attend plus de réponse/);
  assert.deepEqual(log.permissions, [['perm-1', { behavior: 'deny' }]]);
});

test('a topic that waits for the user has one card, gone once it is answered elsewhere', async () => {
  const { desk, log, state } = hub();
  state.topics = [topic({ awaiting: true, question: 'Je déploie la préprod ?', workers: ['hub-search', 'ghost'] }), topic({ id: 't2', title: 'Autre' })];
  desk.syncTopics();
  desk.syncTopics();
  let cards = desk.list();
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].source, cards[0].ref, cards[0].title, cards[0].context], ['topic', 't1', 'Je déploie la préprod ?', ['Le maître attend ta réponse sur le sujet « Recherche ».']]);
  assert.deepEqual(cards[0].links, [{ kind: 'report', worker: 'hub-search' }]);
  // The question changed: the card follows.
  state.topics = [topic({ awaiting: true, question: 'Je déploie la prod ?' })];
  desk.syncTopics();
  cards = desk.list();
  assert.deepEqual(cards.map((c) => [c.status, c.title]), [['open', 'Je déploie la prod ?'], ['expired', 'Je déploie la préprod ?']]);
  await desk.act([{ id: cards[0].id, action: { kind: 'choose', option: 'no' } }]);
  assert.deepEqual(log.master, [['[Décision #2 · question] Je déploie la prod ?\n→ Non', 't1']]);
  // A card the master filed on a topic stands for it: no second card.
  state.topics = [topic({ id: 't2', title: 'Autre', awaiting: true, question: 'Et celle-ci ?' })];
  state.current = 't2';
  desk.ask(ask({ title: 'Une carte du maître sur ce sujet ?' }));
  desk.syncTopics();
  assert.deepEqual(desk.list().filter((c) => c.status === 'open').map((c) => c.source), ['master']);
  state.topics = [topic({ id: 't2', title: 'Autre' })];
  desk.syncTopics();
  assert.equal(desk.list().filter((c) => c.source === 'topic' && c.status === 'open').length, 0);
});

test('a topic with many workers links the reports of its latest ones', () => {
  const names = Array.from({ length: 40 }, (_, i) => `hub-job-${i + 1}`);
  const { desk, state } = hub({ worker: (name) => ({ name, cwd: 'A:/repo-wt', alive: true }) });
  state.topics = [topic({ awaiting: true, question: 'On garde ?', workers: names })];
  desk.syncTopics();
  assert.deepEqual(desk.list()[0].links, names.slice(-4).map((worker) => ({ kind: 'report', worker })));
});

test('the detail of a card reads the stat of its git links and counts as a look', async () => {
  const { desk, log } = hub();
  desk.ask(ask({ title: 'Déployer en production maintenant ?', risk: 'high', worker: 'search', links: [{ kind: 'diff', ref: 'main..hub/search' }, { kind: 'commit', ref: 'abc1234' }, { kind: 'url', url: 'https://example.org/pr/1' }] }));
  assert.equal(desk.list()[0].viewed, false);
  const detail = await desk.detail(1);
  assert.deepEqual(detail?.links.map((l) => [l.ref, l.ok]), [['main..hub/search', true], ['abc1234', true]]);
  assert.deepEqual(log.git.map(([cwd, args]) => [cwd, args[0], args.at(-2), args.at(-1)]), [['A:/repo-wt', 'diff', 'main..hub/search', '--'], ['A:/repo-wt', 'show', 'abc1234', '--']]);
  assert.equal(desk.list()[0].viewed, true);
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
