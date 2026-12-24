// A data folder to try the speedrun mode on (docs/speedrun.md): the mode on, and a queue holding a question of each shape.
//   node scripts/ui-fixtures/speedrun-seed.mjs [dir] [n]  writes <tmp>/hub-ui-speedrun (or dir), with the first n
//   questions (20 by default; beyond them, they come again under other names), and prints the command that opens it
// The cards are real rows of the `decisions` table (same statements as src/main/decisions.ts): the app loads them at
// start and the diff link is read in this repo. Pressing Send is safe: the isolated app's master is a stand-in (never
// open these cards with --real-agents, a real master would act on the answers).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const repo = process.cwd();
const dir = process.argv[2] ?? join(tmpdir(), 'hub-ui-speedrun');
const now = Date.now();
const YES_NO = [
  { id: 'yes', label: 'Oui', role: 'yes' },
  { id: 'no', label: 'Non', role: 'no' },
];
const named = (...labels) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));

/** Oldest first, as the user goes through them. */
const questions = [
  {
    kind: 'validation',
    title: 'Fusionner la branche de recherche dans main ?',
    context: ['Tout est vert ; la fusion déclenche le déploiement.'],
    detail: 'Le worker a terminé : index plein texte, 14 fichiers modifiés. Typecheck, build et tests unitaires sont verts.\n\nUn retour arrière prend deux minutes : la version précédente reste en place.',
    recommended: 'yes',
    reason: 'Le travail est vérifié et la branche est à jour avec main.',
    links: [
      { kind: 'report', worker: 'hub-recherche' },
      { kind: 'diff', ref: 'HEAD~1', cwd: repo, worker: 'hub-recherche' },
    ],
    risk: 'high',
    riskScore: 65,
    riskWhy: ['main', 'prod'],
    topicTitle: 'Recherche plein texte',
    repo,
    worker: 'hub-recherche',
  },
  {
    kind: 'question',
    title: 'Mettre en ligne les corrections de l’export ?',
    context: ['Trois corrections sans rapport entre elles, toutes testées.'],
    options: named('Toutes', 'Seulement les deux visibles', 'Aucune'),
    recommended: 'o1',
    reason: 'Aucune ne touche au format des fichiers déjà livrés.',
    topicTitle: 'Export des rapports',
    repo,
    worker: 'hub-export',
  },
  {
    kind: 'validation',
    title: 'Effacer les anciens journaux du serveur ?',
    context: ['Six mois de journaux ; aucune copie ailleurs.'],
    recommended: 'yes',
    reason: 'Personne ne les a ouverts depuis mars.',
    risk: 'high',
    riskScore: 60,
    riskWhy: ['irreversible', 'delete'],
    topicTitle: 'Entretien',
    worker: 'hub-entretien',
  },
  {
    kind: 'question',
    title: 'Quel format pour l’export des rapports ?',
    options: named('CSV', 'CSV et PDF', 'Attendre la prochaine version'),
    recommended: 'o1',
    reason: 'Le CSV couvre la demande d’origine sans rien ajouter.',
    topicTitle: 'Export des rapports',
    repo,
    worker: 'hub-export',
  },
  {
    kind: 'question',
    title: 'Le nouveau réglage « Apparence » remplace « Thème » dans les menus, la recherche et l’aide : garder l’ancien nom comme alias dans la recherche pendant deux versions ?',
    recommended: 'yes',
    reason: 'Ceux qui connaissent l’ancien nom le cherchent encore.',
    topicTitle: 'Entretien',
    repo,
    worker: 'hub-entretien',
  },
  { kind: 'validation', title: 'Mettre à jour les dépendances mineures ?', recommended: 'yes', reason: 'Aucun changement de comportement attendu.', topicTitle: 'Entretien', repo, worker: 'hub-entretien' },
  { kind: 'budget', title: 'Relancer l’analyse complète avec le grand modèle ?', context: ['Environ 4 $ de plus ; trois fichiers sont restés sans conclusion.'], recommended: 'yes', reason: 'Ce sont les trois qui comptent.', topicTitle: 'Audit de performance', worker: 'hub-audit' },
  { kind: 'question', title: 'Traduire les messages d’erreur du serveur ?', recommended: 'no', reason: 'Personne ne les lit hors de l’équipe.', topicTitle: 'Entretien', worker: 'hub-entretien' },
  { kind: 'conflict', title: 'Faire passer la recherche avant l’export ?', context: ['Les deux modifient le même schéma.'], recommended: 'yes', reason: 'La recherche est prête.', topicTitle: 'Recherche plein texte', repo, worker: 'hub-export' },
  { kind: 'question', title: 'Afficher le total des heures sur l’accueil ?', recommended: 'yes', reason: 'C’est le chiffre le plus demandé.', topicTitle: 'Accueil', worker: 'hub-accueil' },
  { kind: 'validation', title: 'Envoyer le rapport de la semaine à l’équipe ?', context: ['Douze destinataires.'], recommended: 'yes', reason: 'Il est relu.', risk: 'high', riskScore: 60, riskWhy: ['irreversible'], topicTitle: 'Rapport', worker: 'hub-rapport' },
  { kind: 'question', title: 'Quel ordre pour la liste des clients ?', options: named('Par nom', 'Par date', 'Par ville', 'Le plus actif d’abord'), recommended: 'o4', reason: 'C’est ce que l’équipe cherche en ouvrant la page.', topicTitle: 'Clients', worker: 'hub-clients' },
  { kind: 'question', title: 'Ajouter la recherche par numéro de téléphone ?', recommended: 'yes', reason: 'Demandée trois fois cette semaine.', topicTitle: 'Clients', worker: 'hub-clients' },
  { kind: 'question', title: 'Prévenir le transporteur du retard ?', recommended: 'yes', reason: 'Il a demandé à l’être la dernière fois.', topicTitle: 'Livraisons', worker: 'hub-livraisons' },
  { kind: 'question', title: 'Quel nom pour la page des retours ?', options: named('Retours', 'Retours et échanges'), recommended: 'o2', reason: 'Les échanges passent par la même page.', topicTitle: 'Livraisons', worker: 'hub-livraisons' },
  { kind: 'validation', title: 'Remplacer l’ancien calendrier par le nouveau ?', context: ['Les deux restent en place jusqu’à la réponse.'], recommended: 'yes', reason: 'Le nouveau couvre tous les cas de l’ancien.', topicTitle: 'Calendrier', worker: 'hub-calendrier' },
  { kind: 'question', title: 'Garder les photos d’origine après compression ?', context: ['Elles prennent 12 Go.'], recommended: 'yes', reason: 'La compression ne se défait pas.', topicTitle: 'Photos', worker: 'hub-photos' },
  { kind: 'budget', title: 'Prolonger l’essai du service de cartes d’un mois ?', context: ['19 € ; sans lui, les adresses se saisissent à la main.'], recommended: 'no', reason: 'Deux adresses par semaine seulement.', topicTitle: 'Livraisons', worker: 'hub-livraisons' },
  { kind: 'question', title: 'Afficher les prix hors taxes par défaut ?', recommended: 'no', reason: 'Les clients de la boutique sont des particuliers.', topicTitle: 'Boutique', worker: 'hub-boutique' },
  { kind: 'conflict', title: 'Suivre la consigne la plus récente sur les couleurs ?', context: ['Le document de mars et celui de juin se contredisent.'], recommended: 'yes', reason: 'Celui de juin a été relu.', topicTitle: 'Boutique', worker: 'hub-boutique' },
];
const count = Math.max(Math.trunc(Number(process.argv[3] ?? questions.length)) || 0, 0);
const question = (i) => {
  const round = Math.floor(i / questions.length);
  const card = questions[i % questions.length];
  return round === 0 ? card : { ...card, title: card.title.replace(/ \?$/, `, lot ${round + 1} ?`) };
};

/** [minutes ago, status, card] */
const cards = Array.from({ length: count }, (_, i) => [(count - i) * 7, 'open', question(i)]);

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
// version: the current format; a file without it is read as a first-version one (every session in bypass, on the Desktop).
writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, onboarded: true, language: 'fr', masterRemote: false, speedrun: true }));
const db = new DatabaseSync(join(dir, 'context-memory.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS decisions(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL, source TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '', worker TEXT NOT NULL DEFAULT '',
    dedupe TEXT NOT NULL, risk INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS decisions_status ON decisions(status, id);
  CREATE UNIQUE INDEX IF NOT EXISTS decisions_active ON decisions(dedupe) WHERE status IN ('open','deferred');`);
const insert = db.prepare('INSERT INTO decisions(kind, source, ref, status, topic, worker, dedupe, risk, body, created_at, decided_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
cards.forEach(([minutes, status, given], i) => {
  const createdAt = now - minutes * 60_000;
  const closed = status === 'decided' || status === 'expired';
  const card = {
    source: 'master',
    ref: '',
    detail: '',
    context: [],
    options: YES_NO,
    risk: 'low',
    riskScore: 10,
    links: [],
    items: [],
    riskWhy: [],
    topic: '',
    repo: '',
    choice: '',
    reply: '',
    note: '',
    ...given,
    status,
    dedupe: `seed:${i}`,
    createdAt,
    decidedAt: closed ? createdAt + 5 * 60_000 : null,
  };
  insert.run(card.kind, card.source, card.ref, status, card.topic, card.worker, card.dedupe, card.riskScore, JSON.stringify(card), createdAt, card.decidedAt);
});
db.close();
console.log(`seeded ${cards.length} cards in ${dir}`);
console.log(`npm run ui -- --data "${dir}" press Escape + mock decisions:submit '{"ok":true}' + shot /tmp/question.png`);
