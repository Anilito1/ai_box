# Instance de test à la main

Une AI Box que l'utilisateur essaie lui-même, à côté de la vraie, sur une branche pas encore fusionnée. À ne lancer
qu'avec son accord, et une seule fois : chaque fenêtre qui s'ouvre peut le sortir de ce qu'il fait. `npm run ui` reste l'outil des vérifications automatiques ; sa fenêtre est hors écran et se ferme à la fin.

```
npm ci
node scripts/test-instance.mjs --dry-run   # prépare les données et affiche la commande, n'ouvre rien
node scripts/test-instance.mjs             # --data <dossier> --sandbox <dossier> --label TEST --screen secondary|main --reset
node scripts/test-instance.mjs --services  # en plus : le panneau Services rempli
node scripts/test-instance.mjs --dictation # en plus : la dictée de la vraie AI Box (réglages et clé), voir plus bas
node scripts/test-instance.mjs --debug-port 47399 # un script peut piloter la fenêtre (port de débogage de Chromium, local)
node scripts/test-instance.mjs --real-agents # avec les vrais agents, sur le compte de l'utilisateur
```

- **Lancement** : comme la vraie instance, `electron <checkout>` (jamais `scripts/ui-entry.cjs` : Electron prendrait
  `scripts/` pour le dossier de l'app). Les réglages passent en options (`--aibox-label`, `--aibox-screen`), sans
  shell ni console intermédiaire. Le lanceur construit l'app si ses sources ont changé.
- **Données** : `~/aibox-test-data` (jamais le dossier de la vraie instance, refusé). Au premier lancement, ou avec
  `--reset` : les questions d'essai de `scripts/ui-fixtures/speedrun-seed.mjs`, le mode Speedrun allumé, les règles de
  `scripts/ui-fixtures/plugin-governance.json` et leurs deux postes (`front`, `back`), les mises à jour sur
  « demander ». Ensuite, le dossier est rouvert tel quel.
- **Jamais l'état réel, même copié** : n'ouvre ni l'app ni `SessionManager` sur une copie du dossier de données de la vraie
  instance (`state.json`). Une copie ouverte ainsi pouvait arrêter toutes les sessions de la vraie AI Box.
  `restore()` n'arrête plus que ce que le dernier lancement du même dossier a laissé (`src/main/stateOwner.ts`) : c'est
  un filet, pas une permission.
- **Bac à sable** : `~/aibox-test-sandbox`, seul dossier de travail du maître et des postes. Le `config.json` porte un
  numéro de format (`version`) ; sans ce champ, l'app le lirait comme une première version : toutes les sessions en
  bypass, sur le Bureau.
- **Repère** : `--aibox-label=TEST` met le nom dans le titre (« AI Box · TEST »), donne à la
  fenêtre son propre bouton dans la barre des tâches, l'encadre d'orange et l'affiche à côté de « AI Box » en haut de
  la barre latérale (`src/main/testInstance.ts`). Sans lui, rien ne change.
- **À l'écran, sans prendre le focus** : une instance nommée s'affiche avec `showInactive` (jamais `focus()` ni mise
  au premier plan), à l'écran, pas hors écran comme celle de `npm run ui`. `--aibox-screen=secondary` (par défaut) la
  centre sur le premier écran qui n'est pas le principal, par exemple à x ≥ 1920 à droite d'un écran de 1920 px, ou
  sur le principal s'il n'y en a qu'un ; `--screen main` la met au centre de l'écran principal.
- **Détachée** : sous Windows, le Planificateur de tâches lance `electron.exe` lui-même (tâche unique, supprimée
  aussitôt), hors de l'objet job du lanceur, qu'une session du hub ferme avec tout ce qu'il contient. L'environnement
  est celui de l'utilisateur. `ouvrir.cmd`, dans le dossier de données, la rouvre d'un double-clic.
- **Capture d'écran** : une instance de test ne prend pas le raccourci global et ne regarde jamais l'écran ; elle ouvre
  toujours la même image factice (`scripts/ui-fixtures/capture.png`). La vraie capture ne s'essaie que dans la vraie app.
- **Services (`--services`)** : `scripts/ui-fixtures/services-seed.mjs` remplit le registre des services. Quelques
  secondes après l'ouverture, un serveur et un job long tournent (de petits programmes réels, dans le bac à sable), un
  job attend derrière chacun (« Lancer maintenant » le démarre vraiment) et trois sont finis, avec leur journal. À
  redonner à chaque ouverture : tout s'arrête avec la fenêtre de test.
- **Dictée (`--dictation`)** : recopie depuis la vraie instance le bloc `dictation` de `config.json` (fournisseur,
  modèle, langue, touche) et la seule clé qu'il utilise (`stt:<fournisseur>` de `secrets.json`), telle quelle, chiffrée.
  Sous Windows, Electron chiffre avec une clé propre au dossier de données (`os_crypt.encrypted_key` de `Local State`,
  scellée par DPAPI pour l'utilisateur Windows) : le dossier de test reprend cette clé scellée, si bien que la clé de
  dictée s'y déchiffre comme dans la vraie, pour le même utilisateur Windows seulement. Rien n'est déchiffré par le
  lanceur, aucune autre clé ne passe, rien n'est écrit dans le dépôt ni affiché à part le nom du fournisseur. Les
  secrets propres au dossier de test (sous son ancienne clé) sont retirés, sans quoi l'app les perdrait tous. Refusé si
  la fenêtre de test est ouverte (elle réécrirait sa clé en se fermant), sans dictée ou sans clé dans la vraie instance.
  À relancer après un changement de clé dans la vraie. Code : `scripts/testInstanceDictation.mjs`.
- **Agents** : un faux programme par défaut (`scripts/stand-in-claude.mjs`), qui répond une phrase fixe : ni compte, ni
  abonnement, ni conversation écrite ; Codex et Gemini n'y démarrent pas. `!topic {"id":"disque","awaiting_user":true,"question":"…"}`
  dans un message au maître lui fait poser la question, comme avec l'outil `topic`. `--real-agents` lance les vrais, avec
  `~/.claude` (compte, plugins installés) partagé avec la vraie instance : le maître de test consomme alors l'abonnement.

Fermer : la croix de la fenêtre (elle demande confirmation si une session travaille). Supprimer : les dossiers de
données et de bac à sable, une fois la fenêtre fermée.
