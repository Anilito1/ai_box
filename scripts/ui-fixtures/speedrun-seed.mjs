// A data folder to try the speedrun mode on (docs/speedrun.md): the mode on, and a decisions queue of every kind.
//   node scripts/ui-fixtures/speedrun-seed.mjs [dir]  writes <tmp>/hub-ui-speedrun (or dir) and prints the command that opens it
// The cards are real rows of the `decisions` table (same statements as src/main/decisions.ts): the app loads them at
// start, answers go through the real handlers, and the diff link is read in this repo.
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

/** [minutes ago, status, card] */
const cards = [
  [
    4,
    'open',
    {
      kind: 'validation',
      title: 'Fusionner la branche de recherche dans main ?',
      context: ['Le worker a terminé : index plein texte, 14 fichiers modifiés.', 'Typecheck, build et tests unitaires sont verts.', 'La fusion déclenche le déploiement automatique.'],
      options: YES_NO,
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
  ],
  [
    9,
    'open',
    {
      kind: 'question',
      title: 'Quel format pour l’export des rapports ?',
      context: ['Le worker peut livrer les trois ; un seul tient dans le délai.', 'Le PDF demande une dépendance de plus.'],
      options: named('CSV', 'CSV + PDF', 'Attendre la v2'),
      recommended: 'o1',
      reason: 'Le CSV couvre la demande d’origine sans rien ajouter.',
      risk: 'low',
      riskScore: 10,
      topicTitle: 'Export des rapports',
      repo,
      worker: 'hub-export',
    },
  ],
  [
    12,
    'open',
    {
      kind: 'validation',
      title: 'Mettre à jour les dépendances mineures ?',
      context: ['Six paquets, aucune version majeure.', 'Les tests passent avec les nouvelles versions.'],
      options: YES_NO,
      recommended: 'yes',
      reason: 'Aucun changement de comportement attendu.',
      risk: 'low',
      riskScore: 25,
      topicTitle: 'Entretien',
      repo,
      worker: 'hub-entretien',
    },
  ],
  [
    15,
    'open',
    {
      kind: 'validation',
      title: 'Garder le nouveau nom du réglage « Thème » ?',
      context: ['Le worker propose « Apparence », plus proche de ce que fait le réglage.'],
      options: YES_NO,
      recommended: 'no',
      reason: 'L’ancien nom est celui de la documentation.',
      risk: 'low',
      riskScore: 25,
      topicTitle: 'Entretien',
      repo,
      worker: 'hub-entretien',
    },
  ],
  [
    21,
    'open',
    {
      kind: 'budget',
      title: 'Relancer l’analyse complète avec le grand modèle ?',
      context: ['La première passe a laissé 3 fichiers sans conclusion.', 'Coût estimé : environ 4 $ de plus.'],
      options: YES_NO,
      recommended: 'yes',
      reason: 'Les trois fichiers sont ceux qui comptent pour la décision de fond.',
      risk: 'medium',
      riskScore: 45,
      topicTitle: 'Audit de performance',
      worker: 'hub-audit',
    },
  ],
  [
    26,
    'open',
    {
      kind: 'conflict',
      title: 'Deux workers modifient le même schéma',
      context: ['hub-recherche ajoute une colonne, hub-export renomme la table.', 'Les deux changements ne se fusionnent pas tels quels.'],
      options: named('Recherche d’abord', 'Export d’abord', 'Les réunir sur une branche'),
      recommended: 'o1',
      reason: 'La recherche est prête ; l’export rebasera en dix minutes.',
      risk: 'medium',
      riskScore: 35,
      topicTitle: 'Recherche plein texte',
      repo,
      worker: 'hub-export',
    },
  ],
  [
    48,
    'deferred',
    {
      kind: 'question',
      title: 'Faut-il traduire les messages d’erreur du serveur ?',
      context: ['Ils ne sont vus que dans les journaux aujourd’hui.'],
      options: YES_NO,
      recommended: 'no',
      reason: 'Personne ne les lit hors de l’équipe.',
      risk: 'low',
      riskScore: 10,
      topicTitle: 'Entretien',
      worker: 'hub-entretien',
    },
  ],
  [
    70,
    'decided',
    {
      kind: 'validation',
      title: 'Pousser la branche de l’export ?',
      context: ['Trois commits, tests verts.'],
      options: YES_NO,
      recommended: 'yes',
      reason: 'Rien ne dépend encore de cette branche.',
      risk: 'low',
      riskScore: 25,
      topicTitle: 'Export des rapports',
      repo,
      worker: 'hub-export',
      choice: 'yes',
    },
  ],
  [
    95,
    'expired',
    {
      kind: 'question',
      title: 'Attendre la revue avant de continuer ?',
      context: ['La revue est arrivée entre-temps.'],
      options: YES_NO,
      recommended: 'no',
      reason: 'La suite ne touche pas les mêmes fichiers.',
      risk: 'low',
      riskScore: 10,
      topicTitle: 'Audit de performance',
      worker: 'hub-audit',
      note: 'Retirée par le maître : la revue est arrivée.',
    },
  ],
];

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
// version: the current format; a file without it is read as a first-version one (every session in bypass, on the Desktop).
writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, onboarded: true, language: 'fr', masterRemote: false, speedrun: true, speedrunGroup: 'none' }));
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
    links: [],
    items: [],
    riskWhy: [],
    topic: '',
    repo: '',
    answerTo: 'master',
    viewed: false,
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
console.log(`npm run ui -- --show --data "${dir}" wait 600000`);
