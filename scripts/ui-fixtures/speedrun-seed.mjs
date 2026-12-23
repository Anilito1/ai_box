// A data folder to try the speedrun mode on (docs/speedrun.md): the mode on, and a queue holding a question of each shape.
//   node scripts/ui-fixtures/speedrun-seed.mjs [dir] [n]  writes <tmp>/hub-ui-speedrun (or dir), with the first n
//   questions (all of them by default), and prints the command that opens it
// The cards are real rows of the `decisions` table (same statements as src/main/decisions.ts): the app loads them at
// start and the diff link is read in this repo. The isolated app runs a real master on the user's account: before
// pressing Send, `mock decisions:submit '{"ok":true}'`, or it gets these answers for good.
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
];
const count = Math.min(Math.max(Number(process.argv[3] ?? questions.length), 0), questions.length);

/** [minutes ago, status, card] */
const cards = questions.slice(0, count).map((card, i) => [(count - i) * 7, 'open', card]);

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
