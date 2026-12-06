# Instance de test à la main

Une AI Box que l'utilisateur essaie lui-même, à côté de la vraie, sur une branche pas encore fusionnée. À ne lancer
qu'avec son accord, et une seule fois : chaque fenêtre qui s'ouvre peut le sortir de ce qu'il fait (un jeu en plein
écran). `npm run ui` reste l'outil des vérifications automatiques ; sa fenêtre est hors écran et se ferme à la fin.

```
npm ci
node scripts/test-instance.mjs --dry-run   # prépare les données et affiche la commande, n'ouvre rien
node scripts/test-instance.mjs             # --data <dossier> --sandbox <dossier> --label TEST --screen secondary|main --reset
```

- **Lancement** : comme la vraie instance, `electron <checkout>` (jamais `scripts/ui-entry.cjs` : Electron prendrait
  `scripts/` pour le dossier de l'app). Les réglages passent en options (`--aibox-label`, `--aibox-screen`), sans
  shell ni console intermédiaire. Le lanceur construit l'app si ses sources ont changé.
- **Données** : `~/aibox-test-data` (jamais le dossier de la vraie instance, refusé). Au premier lancement, ou avec
  `--reset` : les neuf cartes de `scripts/ui-fixtures/speedrun-seed.mjs`, le mode Speedrun allumé, les règles de
  `scripts/ui-fixtures/plugin-governance.json` et leurs deux postes (`front`, `back`), les mises à jour sur
  « demander ». Ensuite, le dossier est rouvert tel quel.
- **Bac à sable** : `~/aibox-test-sandbox`, seul dossier de travail du maître et des postes. Le `config.json` est au
  format courant (`version: 2`) ; sans ce champ, l'app le lirait comme une première version : toutes les sessions en
  bypass, sur le Bureau.
- **Repère** : `--aibox-label=TEST` (ou `AI_BOX_LABEL`) met le nom dans le titre (« AI Box · TEST »), donne à la
  fenêtre son propre bouton dans la barre des tâches, l'encadre d'orange et l'affiche à côté de « AI Box » en haut de
  la barre latérale (`src/main/testInstance.ts`). Sans lui, rien ne change.
- **À l'écran, sans prendre le focus** : une instance nommée s'affiche avec `showInactive` (jamais `focus()` ni mise
  au premier plan), à l'écran, pas hors écran comme celle de `npm run ui`. `--aibox-screen=secondary` (par défaut) la
  centre sur le premier écran qui n'est pas le principal, par exemple à x ≥ 1920 à droite d'un écran de 1920 px, ou
  sur le principal s'il n'y en a qu'un ; `--screen main` la met au centre de l'écran principal.
- **Détachée** : sous Windows, le Planificateur de tâches lance `electron.exe` lui-même (tâche unique, supprimée
  aussitôt), hors de l'objet job du lanceur, qu'une session du hub ferme avec tout ce qu'il contient. L'environnement
  est celui de l'utilisateur. `ouvrir.cmd`, dans le dossier de données, la rouvre d'un double-clic.
- **Partagé avec la vraie instance** : `~/.claude` (compte, plugins installés) ; le maître de test consomme le vrai
  abonnement.

Fermer : la croix de la fenêtre (elle demande confirmation si une session travaille). Supprimer : les dossiers de
données, de bac à sable et de l'app de test une fois la fenêtre fermée.
