# File de décisions et mode speedrun

Le maître travaille en continu avec ses workers ; l'utilisateur, lui, n'a qu'une chose à faire : trancher. La file de
décisions rassemble tout ce qui attend sa réponse (questions du maître, validations, permissions, budgets, conflits) en
cartes uniformes. Le mode speedrun remplace la conversation du maître par ce fil, tranché au clavier, une touche par
carte. Le maître ne s'arrête jamais sur une carte ouverte : il continue avec les autres workers.

## En-tête

Le bouton est à gauche, juste après le statut du maître, du même style que les boutons de droite. C'est un interrupteur
(`aria-pressed`) : allumé, il prend la couleur d'accent. Son compteur est celui de la file (cartes ouvertes), allumé ou
non : mode éteint, c'est lui qui dit que des cartes attendent.

```
● hub-maitre  en cours  [⚡ Speedrun 3]   mission…              [Idées] [MCP] [Skills] [Fichiers éphémères] [Réglages]
                        └ interrupteur, compteur de la file
```

## Vue file (mode actif)

La conversation, le composer et la colonne des sujets du maître sont masqués ; le panneau d'un worker s'ouvre toujours à
côté (c'est ainsi qu'on lit son rapport).

```
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ File de décisions   3 à trancher · 1 reportée                Grouper : Aucun [Repo] Type │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ ai_box ─────────────────────────────────────────────────────── 2 cartes · ⇧O tout valider │
│ ┃ #12  VALIDATION   ▲ risque élevé · prod · migration     Paiements · hub-back · 4 min   │
│ ┃ Merger la branche paiements dans main ?                                                │
│ ┃  · 14 fichiers, tests verts, une migration incluse                                     │
│ ┃  · Le worker front attend ce merge pour continuer                                      │
│ ┃ Reco du maître : Oui — tests verts, revue faite par hub-qa                             │
│ ┃ [O Oui] [N Non] [L Plus tard] [R Répondre] [V Dicter]    D diff · rapport de hub-back  │
│ ┃ ▲ Ouvre le détail (D) avant de valider                                                 │
│                                                                                          │
│   #13  QUESTION     risque faible                         Paiements · hub-front · 2 min  │
│   Quel fournisseur pour les reçus PDF ?                                                  │
│   [1 pdfkit ★] [2 puppeteer] [3 service externe]   [L] [R]                               │
│                                                                                          │
│ Général ──────────────────────────────────────────────────────────────────── 1 carte     │
│   #14  PERMISSION   risque moyen                                      hub-docs · 12 s    │
│   Bash : npm publish --dry-run                                                           │
│   [O Autoriser] [A Toujours] [N Refuser] [L] [R]                                         │
│                                                                                          │
│ Tranchées récemment : #11 Oui · #10 Non · #9 Toujours                                    │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ Maître : « Les trois workers ont livré, je lance la QA… »   2 nouveaux   M conversation  │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

État vide :

```
                 ✓
          Rien à trancher
   Le maître continue de travailler.
   Les prochaines décisions arriveront ici.
```

### Les comptes rendus du maître

Un compte rendu n'est pas une décision : il n'entre pas dans la file (sinon elle redevient un chat). Choix retenu : un
**flux replié**. Le pied de la vue montre la dernière phrase du maître, avec un point quand il a parlé depuis le dernier
coup d'œil ; `M` (ou un clic) rouvre la conversation complète, avec son composer, sans quitter le mode : une barre reste
en haut, avec le nombre de cartes à trancher et le retour à la file (`M` hors champ de saisie, ou le bouton ; `Échap`
garde son rôle dans la conversation, arrêter le tour). Rien n'est dupliqué : c'est la vraie conversation qui se montre.

## Modèle de données

Table `decisions` dans `context-memory.sqlite` (le SQLite local existant), tenue par `DecisionStore`
(`src/main/decisions.ts`) sur sa propre connexion.

```sql
CREATE TABLE IF NOT EXISTS decisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,  -- le « #12 » de la carte, jamais réutilisé
  kind TEXT NOT NULL,                    -- question | validation | permission | budget | conflict | (autres plus tard)
  source TEXT NOT NULL,                  -- qui a produit la carte et traduit ses actions : master | permission | topic | …
  ref TEXT NOT NULL DEFAULT '',          -- identifiant de l'objet source (demande de permission, sujet, plus tard pot_id)
  status TEXT NOT NULL,                  -- open | deferred | decided | expired
  topic TEXT NOT NULL DEFAULT '',
  worker TEXT NOT NULL DEFAULT '',
  dedupe TEXT NOT NULL,                  -- clé de dédoublonnage
  risk INTEGER NOT NULL DEFAULT 0,       -- score 0..100
  body TEXT NOT NULL,                    -- JSON de la carte (titre, contexte, options, reco, liens, items, réponse)
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS decisions_status ON decisions(status, id);
CREATE UNIQUE INDEX IF NOT EXISTS decisions_active ON decisions(dedupe) WHERE status IN ('open','deferred');
```

### Règle de migration (elle vaut aussi pour les tables à venir, dont `pot`)

`topicMemory.ts` refuse une base dont `user_version` dépasse 2. La file est donc une migration **additive** :
`CREATE TABLE IF NOT EXISTS`, **sans toucher à `user_version`**. Une ancienne version de l'app qui rouvre la base ignore
la table et continue de marcher. Les évolutions suivent la même règle : nouvelle table en `IF NOT EXISTS`, nouvelle
colonne par `ALTER TABLE … ADD COLUMN` (nullable ou avec défaut) seulement si `PRAGMA table_info` ne la montre pas,
nouveaux champs dans le JSON `body`. Jamais de colonne renommée ou supprimée, jamais de changement de version. Les
lecteurs ignorent ce qu'ils ne connaissent pas (un `kind` inconnu s'affiche comme une carte générique). Si la base est
illisible ou d'une version future, la file marche en mémoire seulement (perdue au redémarrage) et le reste de l'app
continue.

### La carte

| Champ | Contenu |
| --- | --- |
| `id`, `kind`, `source`, `ref`, `status` | voir la table |
| `title` | la décision en une ligne (≤ 120 caractères), en forme de question |
| `context` | 1 à 3 lignes (≤ 200 caractères chacune) |
| `options` | 2 à 4 options `{ id, label, role? }` ; `role` = `yes` ou `no` pour les touches O et N |
| `recommended`, `reason` | l'option que le maître recommande, et pourquoi (≤ 200) |
| `links` | `report` (un worker), `diff` ou `commit` (une référence git dans le dossier d'un worker), `url` |
| `items` | éléments regroupés `{ ref, title, note? }` : une carte peut porter plusieurs objets de sa source (« 5 idées sur NFC » = une carte) |
| `risk`, `riskScore`, `riskWhy` | niveau (faible, moyen, élevé), score, raisons |
| `topic`, `topicTitle`, `repo`, `worker` | rattachement ; `repo` sert au regroupement |
| `answerTo` | `master` (défaut) ou `worker` : à qui part la réponse |
| `viewed` | le détail a été ouvert (exigé avant de valider une carte à risque élevé) |
| `choice`, `reply`, `decidedAt` | la réponse |

### `kind`, `source`, `ref` et gestionnaires

`kind` dit ce qu'est la carte (affichage, regroupement « par type ») ; c'est un texte libre, extensible. `source` dit
d'où elle vient, et `ref` nomme l'objet d'origine dans cette source. Les actions de la file sont **génériques** :

| Action | Touche | Sens générique |
| --- | --- | --- |
| `choose` | O, N, 1 à 4, A | choisir une option (O : celle de rôle `yes`, sinon la recommandée ; N : celle de rôle `no`) |
| `reply` | R, V | répondre par un texte libre, tapé (R) ou dicté au micro (V) |
| `later` | L | reporter (la carte reste dans la file, en bas) ; L de nouveau la rouvre |

La file ne sait rien du métier : elle vérifie l'état de la carte, l'option, le verrou « risque élevé », puis passe
l'action au **gestionnaire** de la source (`DecisionHandler.apply(card, action)`), qui la traduit dans son propre état
et rend le résultat à enregistrer. Une nouvelle source (le pot commun, plus tard) enregistre son gestionnaire et crée ses
cartes par la même porte (`DecisionQueue.add`) : rien à changer dans la file ni dans la vue.

| Source | Carte | Traduction des actions |
| --- | --- | --- |
| `master` (`ask_decision`) | question, validation, budget, conflit | message structuré au maître, ou au worker si `answer_to: worker` (le maître en est alors informé) ; `decision` dans la mémoire du sujet |
| `permission` (carte de permission d'une session) | permission | `allow` / `always` / `deny` rendus à la session ; R = refus avec message |
| `topic` (sujet en `awaiting_user`) | question | message de l'utilisateur au maître dans ce sujet (le badge du sujet s'éteint) |

## Flux

1. **Création.**
   - `ask_decision` (outil du maître, schéma strict) : validé, noté en risque, dédoublonné, enregistré ; la réponse est
     immédiate : « Carte #N créée : continue sans attendre ». `withdraw_decision` retire une carte devenue sans objet.
   - Permission : toute demande de validation d'une session (maître ou worker) est reflétée ; la carte du chat reste, les
     deux se ferment ensemble, quel que soit l'endroit où l'on répond.
   - Sujet `awaiting_user` : reflété tant que le badge est allumé ; une réponse dans le chat ferme la carte (périmée).
     Pas de reflet si une carte du maître est déjà ouverte sur ce sujet.
   - Question d'un worker : le maître y répond lui-même ; s'il doit remonter, il crée la carte avec `worker` et, s'il veut
     que la réponse parte droit au worker, `answer_to: "worker"`.
2. **Tri.** Ouvertes d'abord, risque élevé en tête, puis les plus anciennes ; reportées en bas, marquées « Reportée » ;
   les six dernières tranchées suivent en lignes courtes (« Tranchées récemment »). Regroupement au choix : aucun, par repo, par type.
3. **Décision.** Une touche. Le gestionnaire applique, la carte passe à `decided` (ou `deferred`).
4. **Retour.** Pour une carte du maître, un message de l'utilisateur, classé dans le sujet de la carte :
   ```
   [Décision #12 · validation] Merger la branche paiements dans main ?
   → Oui (ta recommandation)
   ```
   Plusieurs cartes tranchées d'un coup (lot) partent en **un seul** message par destinataire et par sujet. Vers un
   worker, le texte part comme une consigne du maître, et le maître reçoit une note du hub. La mémoire du sujet reçoit
   une `decision` (« Décision #12 · validation : … → Oui »), source `decision#12` ; le texte libre de l'utilisateur n'y
   est pas copié (il n'est pas garanti anonymisé), seulement le choix.

## Clavier

Actif quand le mode est allumé, hors champ de saisie, fenêtre de réglages ou palette.

| Touche | Effet |
| --- | --- |
| ↑ ↓ (ou K J) | carte précédente, suivante |
| O | oui : l'option de rôle `yes` (Autoriser pour une permission) ; entre des options nommées, la recommandée |
| N | non : l'option de rôle `no` (Refuser) |
| 1 à 4 | l'option de ce rang |
| A | toujours autoriser (permission qui le permet) |
| L | plus tard ; sur une carte reportée : la rouvrir |
| R | répondre : un champ s'ouvre dans la carte, Entrée envoie, Échap annule |
| V | répondre à la voix : le champ s'ouvre micro allumé (voir plus bas) ; maintenue, V est un talkie-walkie |
| D | détail : contexte complet, commande ou modification demandée, `git diff --stat` ou commit des liens |
| G | regroupement : aucun → repo → type |
| ⇧O, ⇧N | tout le groupe de la carte courante, regroupement actif (les cartes à risque élevé restent) |
| M | conversation du maître ; M de nouveau : retour à la file |
| Échap | referme le détail ou l'avertissement de la carte |

Les lettres sont lues par caractère (`e.key`), pas par position : AZERTY et QWERTY donnent les mêmes touches. Les
chiffres sont lus par position (rangée du haut ou pavé), comme les autres raccourcis à chiffres de l'app. Une touche
tenue enfoncée ne tranche qu'une carte ; O ne dit jamais non, même quand le maître recommande le refus.

### Répondre à la voix

La dictée est celle du composer : même moteur (`src/renderer/dictation.ts`), mêmes réglages (Réglages › Fournisseurs ›
« Dicter avec le micro », langue, moteur, touche) et mêmes permissions du micro. Il n'y en a pas une seconde : le champ
de réponse est inscrit auprès d'elle comme le composer, avec son calque de mots en cours de reconnaissance.

- **Bouton.** Dans la zone de réponse, à gauche : le micro du composer, avec ses mots (« Dicter », puis « Écoute… » ou
  « Transcription… ») et sa touche V. En écoute, il bat en rouge comme celui du composer, et le cadre du champ passe au
  rouge. Réponse pas encore ouverte, la rangée de boutons de la carte a aussi « Dicter V », avec le micro (masqué quand
  la dictée est coupée).
- **V, depuis la file.** Ouvre la réponse de la carte courante et lance le micro. Appui bref : le micro écoute jusqu'au
  prochain V (ou Entrée, ou le bouton). V maintenu au moins 350 ms : on parle tant qu'il est enfoncé, le relâcher
  termine. C'est la règle de la touche de dictée du composer (appui bref ou maintien), qui marche aussi dans ce champ.
  V était libre : il ne heurte ni O N L R A D, ni 1 à 4, ni J K G M, ni les flèches, ni ⇧O ⇧N.
- **Le texte.** Les mots arrivent dans le champ, au curseur, et restent modifiables. Entrée pendant l'écoute termine la
  parole et n'envoie rien : on relit, puis Entrée envoie. Échap ferme la réponse et coupe le micro d'un coup.
- **Le micro suit la carte.** Il s'arrête quand une autre carte devient courante (clic, flèches) ou quand la file quitte
  le panneau (mode éteint, conversation du maître avec M) : les mots déjà dits atterrissent dans le champ, qui les garde,
  sans reprendre le clavier à la file. Une réponse qui se ferme (Échap, envoyée, carte disparue) emporte la dictée.
- **Cartes à options.** La réponse libre s'ajoute aux options, elle ne les remplace pas : dans la zone de réponse, « Avec
  le texte : » suivi des options de la carte envoie l'option choisie avec le texte comme précision (`choose` avec
  `reply`). Sur une permission, seul le refus en propose : le programme ne prend pas de message avec une autorisation. Le verrou du
  risque élevé vaut aussi là. « Envoyer » (Entrée) reste la réponse libre seule.
- **Dictée coupée ou indisponible.** V ouvre quand même la réponse et la carte dit où l'allumer ; une dictée déjà en
  cours ailleurs (composer d'un worker) le dit aussi.

Le choix des touches et le sort du micro sont des fonctions pures de `src/shared/decisions.ts` (`keyIntent`, `replyKey`,
`micFate`) ; la fin d'un maintien, de `src/shared/dictation.ts` (`releasesHold`).

## Persistance de l'interrupteur

`speedrun: boolean` et `speedrunGroup: 'none' | 'repo' | 'type'` dans les réglages (`config.json`), écrits par
`settings:save` à chaque bascule : l'état survit au redémarrage. Le renderer les lit au lancement ; la vue se met en place
dès qu'il les a lus (un tout premier rendu peut montrer la conversation un instant).

Le maître l'apprend sans tour supplémentaire : son prompt de lancement contient la section « File de décisions » quand le
mode est allumé ; une bascule en cours de route lui est annoncée avec son prochain message (note du hub, comme les
changements d'équipe). `ask_decision` lui est donné dans les deux modes. Mode éteint, une carte créée laisse une ligne
dans la conversation et allume le compteur du bouton.

## Risques traités

- **Oui réflexes.** Chaque carte a un score : type (budget, conflit, permission pèsent plus), mots qui engagent
  (suppression, force, prod, déploiement, merge ou push sur main, migration, argent, secrets, irréversible), et le risque
  que le maître déclare. Le hub ne descend jamais sous le niveau déclaré. Risque élevé : O, A et les options sont
  verrouillés tant que le détail n'a pas été ouvert (D) ; le verrou est aussi vérifié côté processus principal. Les
  validations en lot sautent ces cartes.
- **File inondée.** Schéma strict (longueurs, 2 à 4 options, 3 lignes de contexte, recommandation obligatoire et qui
  désigne une option) : un appel mal formé est refusé avec la raison. Dédoublonnage par clé (source et ref pour les
  reflets ; type, sujet, worker et titre normalisé pour le maître) : un doublon rend « carte #N déjà ouverte ». Au plus
  20 cartes du maître ouvertes : au-delà, l'outil refuse.
- **Comptes rendus qui ne sont pas des décisions.** Flux replié (voir plus haut) ; la consigne du maître interdit les
  cartes d'information.

## Cas limites

- Permission retirée par le programme (tour coupé, session arrêtée) : la carte passe à `expired`. Au démarrage, toute
  carte de permission encore ouverte est périmée (plus aucun programme ne l'attend).
- Permission reportée (L) : le worker reste bloqué jusqu'à la réponse ; la carte ne porte que sa marque « Reportée ».
- Carte dont le worker a disparu : `answer_to: worker` retombe sur le maître.
- Maître fermé ou injoignable au moment de trancher : la carte reste ouverte, l'erreur s'affiche dessus.
- Réponse tapée dans le chat pendant qu'une carte du maître est ouverte : le maître la retire (`withdraw_decision`).
- Lien `diff` dont le dossier ou la référence n'existe plus : le détail affiche l'erreur de git ; le verrou « détail
  ouvert » est levé quand même (l'utilisateur a regardé).
- Mémoire du sujet indisponible ou texte refusé par son filtre : la décision est appliquée, la mémoire n'est pas écrite.
- SQLite absent : file en mémoire, notice existante de la mémoire locale.
- Fenêtre étroite : la carte passe en colonne, les touches restent.

## Questions ouvertes (avec la recommandation retenue)

1. *`ask_decision` seulement en mode speedrun ?* Non : l'outil existe toujours, la consigne ne l'impose qu'en mode
   speedrun. Mode éteint, le chat et `awaiting_user` restent le comportement habituel.
2. *Annuler une décision ?* Pas en v1 : le message est parti. Une réponse libre (R ou chat) corrige. Un délai de grâce
   de quelques secondes (« Z pour annuler ») est noté pour la v2.
3. *Faut-il une raison pour un « non » ?* Non : N tranche, R nuance.
4. *Une carte « info » ?* Non : flux replié.
5. *Garder les cartes tranchées ?* Oui, en base (journal) ; purge au démarrage de celles fermées depuis plus de 90 jours.

## Hors périmètre de la v1

- La file sur le téléphone (Remote Control) : les cartes ne sont visibles que dans l'app.
- Les règles apprises (« toujours oui pour ce type de carte dans ce repo »).
- Les notifications (système, push).
- Délai de grâce et annulation, choix élément par élément dans une carte regroupée, score de risque nourri par la taille
  réelle du diff, cartes dans le chat quand le mode est éteint.
- Le pot commun : il se branchera par `DecisionQueue.add` et un gestionnaire de source, sans changer la file.

## Vérification

`src/shared/decisions.test.ts` (schéma, risque, dédoublonnage, tri, regroupement, touches, dont V, les touches du champ de
réponse et le sort du micro), `src/shared/dictation.test.ts` (fin d'un maintien, V compris), `src/main/decisions.test.ts`
(base, migration additive, reprise, file en mémoire, gestionnaires), `src/main/decisionDesk.test.ts` (outil du maître,
permissions, sujets en attente, messages, mémoire, détail), `src/main/prompts.test.ts` (section du prompt). La vue
(`src/renderer/speedrun.ts`) n'a pas de test automatique : elle se vérifie dans l'instance isolée.

Instance de test isolée, à ne lancer qu'avec l'accord de l'utilisateur. La première commande écrit un dossier de données
à part (`hub-ui-speedrun` dans le dossier temporaire) : mode allumé et neuf cartes de tous les types, vraies lignes de
la table `decisions`. La seconde ouvre l'app dessus, fenêtre visible, dix minutes :

```
node scripts/ui-fixtures/speedrun-seed.mjs
npm run ui -- --show --data "<le dossier affiché>" wait 600000
```

Les réponses passent par les vrais gestionnaires : si le maître de cette instance tourne, il reçoit le message de la
décision ; sinon la carte dit pourquoi elle n'a pas pu partir. Le lien « Diff HEAD~1 » de la première carte se lit dans
ce repo.
