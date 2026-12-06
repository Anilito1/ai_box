# Instance de test à la main

Une AI Box que l'utilisateur essaie lui-même, à côté de la vraie, sur une branche pas encore fusionnée. À ne lancer
qu'avec son accord. `npm run ui` reste l'outil des vérifications automatiques : sa fenêtre est hors écran et se ferme
à la fin des étapes.

```
npm ci && npm run build
node scripts/test-instance.mjs            # --data <dossier> --sandbox <dossier> --label TEST --screen secondary|main --reset
```

- **Données** : `~/aibox-test-data` (jamais le dossier de la vraie instance, refusé). Au premier lancement, ou avec
  `--reset` : les neuf cartes de `scripts/ui-fixtures/speedrun-seed.mjs`, le mode Speedrun allumé, les règles de
  `scripts/ui-fixtures/plugin-governance.json` et leurs deux postes (`front`, `back`). Ensuite, le dossier est rouvert
  tel quel.
- **Bac à sable** : `~/aibox-test-sandbox`, seul dossier de travail du maître et des postes. Le `config.json` est au
  format courant (`version: 2`) ; sans ce champ, l'app le lirait comme une première version : toutes les sessions en
  bypass, sur le Bureau.
- **Repère** : `AI_BOX_LABEL` (ici `TEST`) met le nom dans le titre (« AI Box · TEST »), donne à la fenêtre son
  propre bouton dans la barre des tâches, l'encadre d'orange et l'affiche à côté de « AI Box » en haut de la barre
  latérale (`src/main/testInstance.ts`). Sans la variable, rien ne change.
- **À l'écran** : `AI_BOX_SCREEN=secondary` centre la fenêtre sur le premier écran qui n'est pas le principal (sinon
  sur le principal) ; `--screen main` la laisse au centre de l'écran principal.
- **Détachée** : sous Windows, le lancement passe par le Planificateur de tâches (tâche unique, supprimée aussitôt),
  donc hors de l'objet job du lanceur, qu'une session du hub ferme avec tout ce qu'il contient. L'environnement est
  celui de l'utilisateur, pas celui du lanceur. `ouvrir.cmd`, dans le dossier de données, la rouvre d'un double-clic.
- **Comme les instances isolées** : `scripts/ui-entry.cjs` (pas de trousseau système) ; `~/.claude` est partagé
  (compte, plugins installés) : le maître de test consomme le vrai abonnement.

Fermer : la croix de la fenêtre (elle demande confirmation si une session travaille). Supprimer : les dossiers de
données, de bac à sable et de l'app de test une fois la fenêtre fermée.
