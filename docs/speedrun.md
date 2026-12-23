# Mode speedrun : une question à la fois

Le maître travaille en continu avec ses workers ; l'utilisateur, lui, n'a qu'une chose à faire : trancher. Le mode
speedrun remplace la conversation du maître par les questions qui l'attendent, une seule à la fois, en grand : **Oui**,
**Non** ou **Autre**. Rien ne part en cours de route. À la fin, un récapitulatif d'une ligne par question, un bouton, et
le maître reçoit **un seul message** avec toutes les réponses. Il ne s'arrête jamais pour attendre : il continue avec les
autres workers.

## La vue

L'interrupteur est dans l'en-tête du maître (`aria-pressed`), avec le nombre de questions, mode allumé ou non. Allumé,
la conversation, le composer et la colonne des sujets sont masqués ; le panneau d'un worker s'ouvre toujours à côté.

```
3/11                                                          Conversation [M]

                 Fusionner la branche de recherche dans main ?
              Tout est vert ; la fusion déclenche le déploiement.

              [   Oui  O   ]   [   Non  N   ]   [   Autre  A   ]

                  Retour [←]      Détail [D]      Passer [→]
```

- **Rien d'autre par défaut** : ni recommandation, ni numéro, ni worker, ni dépôt, ni étiquette de risque. Une ligne de
  contexte au plus. Le reste est dans le détail (D), qui se referme : texte long, avis du maître et sa raison,
  `git diff --stat` ou commit, rapport du worker, numéro de la carte.
- **Répondre passe à la question suivante sans réponse.** ← et → vont d'une question à l'autre, répondue ou non ; la
  réponse donnée est remplie et se change d'une touche. Passer une question la laisse dans la file : rien n'est envoyé
  pour elle.
- **Autre** ouvre un champ court, au clavier ou au micro, avec au-dessus les choix de la carte qui ne sont ni oui ni non.
- **Récapitulatif** : une ligne par question avec sa réponse, qui se rouvre sur place ; « définitif » sur une ligne qui
  engage quelque chose d'irréversible, l'envoi valant confirmation. Puis un seul bouton, « Envoyer au maître ».
- **M** montre la vraie conversation du maître, avec son composer, sans quitter le mode ; M de nouveau revient.

### Ce que valent Oui et Non

`answersOf` (`src/shared/decisions.ts`) décide de la forme d'une carte :

| Forme | Quand | Ce qui s'affiche |
| --- | --- | --- |
| `yes-no` | oui/non du maître ; choix nommés dont un seul refuse et un accepte en clair (« Oui… », « Toutes », ou le verbe qui ouvre la question : « Fusionner… ? », « Fusionner ») ; s'ils sont plusieurs à accepter, le recommandé | Oui, Non, Autre ; le choix derrière Oui et Non écrit dessous, le reste sous Autre |
| `choices` | choix nommés qui ne se réduisent pas à oui/non (« Quel nom… ? », « A ou B ? ») | les choix tels quels (1 à 4), et Autre |
| `todo` | sujet en attente dont le texte ne pose pas de question : une action à faire | C'est fait, Autre |
| `open` | sujet en attente auquel seuls des mots répondent, ou dont la question a été coupée | le champ, déjà ouvert |

Dans le doute, les choix sont montrés tels quels : jamais de Oui dont le sens serait deviné (un « Attendre demain »
recommandé n'est pas un oui).

### Clavier

Actif quand le mode est allumé, hors champ de saisie, fenêtre ou palette. Lettres lues par caractère (AZERTY et QWERTY
pareils), chiffres par position.

| Touche | Effet |
| --- | --- |
| O, N | Oui (ou C'est fait), Non |
| A | Autre : ouvre le champ ; Entrée valide, Échap referme |
| 1 à 4 | le choix de ce rang, quand la carte montre ses choix |
| V | Autre, micro allumé ; maintenue, V est un talkie-walkie |
| ← → | question précédente, suivante (passer) |
| ↑ ↓ | lignes du récapitulatif ; défilement du détail ; choix au-dessus du champ d'Autre |
| D | détail |
| Entrée | récapitulatif : envoyer ; question déjà répondue : suivante. Sans réponse, rien : Entrée ne dit jamais oui |
| M | conversation du maître, et retour |
| Échap | referme le champ, puis le détail, puis la ligne du récapitulatif |

Une touche tenue enfoncée ne répond qu'à une question, et ce qui vient d'apparaître n'accepte de réponse qu'après
300 ms : un second appui, ou un double clic, visait ce qui était là avant.

### Dictée

La même que celle du composer (`src/renderer/dictation.ts` : moteur, réglages, micro). Entrée pendant l'écoute termine
la parole et ne valide rien : on relit, puis Entrée valide. Rien ne bouge sous une dictée en cours : ce qu'on demande la
termine d'abord. Dictée coupée ou déjà prise ailleurs : la vue le dit.

## Les réponses, jusqu'à l'envoi

Elles vivent dans le `localStorage` de la fenêtre (`speedrunDrafts`), avec les mots en cours de frappe : quitter le mode,
fermer l'app ou la voir planter ne perd rien. Chaque réponse garde **la question à laquelle elle a été donnée**
(`askedOf` : date de création, texte, choix). Si la carte est retirée ou change :

- la question en vue reste affichée et le dit, sans se remplacer sous les yeux ;
- une réponse déjà donnée apparaît « retirée » au récapitulatif, avec la raison, et n'est jamais envoyée ;
- une question à laquelle une autre réponse a été donnée depuis le téléphone apparaît « déjà répondue » ;
- les mots de l'utilisateur, validés ou en cours de frappe, restent affichés à côté, pour être repris ailleurs.

Des mots écrits au récapitulatif sans être validés ne partent pas au premier « Envoyer » : ils rejoignent leur ligne, et
la vue le dit. Ce qui part est toujours ce qui s'y lisait.

Une nouvelle carte arrive à la fin de la file, sans déplacer celle qu'on lit.

## L'envoi

`decisions:submit` porte toutes les réponses d'un coup. `DecisionDesk` (`src/main/decisionDesk.ts`) les vérifie une par
une (carte ouverte, même question, réponse possible, pas une permission) et c'est **tout ou rien** :

- une seule a changé entre-temps : rien ne part (`changed`), le récapitulatif se met à jour et on relit ;
- le maître est arrêté ou l'envoi échoue : rien ne part (`failed`), rien n'est marqué tranché, les réponses restent ;
- un double clic : la vue n'envoie qu'une fois, et un second envoi trouverait les cartes déjà tranchées.

Le maître reçoit un message de l'utilisateur :

```
[Décisions] Réponses de l'utilisateur (3), relues et envoyées ensemble. Applique chaque ligne sans redemander.
#12 Fusionner la branche de recherche ? → OUI · sujet « Recherche » (recherche) · worker hub-recherche
#13 Effacer les anciens journaux ? → OUI · définitif, confirmé · sujet « Entretien » (entretien)
#14 Mettre en ligne les corrections ? → AUTRE : « Demain matin. » · sujet « Export » (export)
```

- Les cartes passent à `decided`, et chaque sujet reçoit une `decision` dans sa mémoire : le choix, jamais le texte libre
  de l'utilisateur (il n'est pas garanti anonymisé).
- Un bloc `<hub-topics>`, invisible pour l'utilisateur, nomme les sujets : leurs badges s'éteignent, aussi quand la
  conversation est relue après un redémarrage. Un sujet dont la propre question a été passée garde le sien.
- La réponse à la question d'un worker passe par le maître, qui la lui transmet.

## D'où viennent les questions

`source` dit d'où vient une carte, `ref` nomme l'objet d'origine.

| Source | Carte | Dans la vue |
| --- | --- | --- |
| `master` | `ask_decision` du maître | oui |
| `topic` | sujet en `awaiting_user`, tant que son badge est allumé et qu'aucune carte du maître n'est ouverte dessus | oui |
| `permission` | demande de permission d'une session | non : une ligne dit qu'elle attend et y mène ; elle se tranche dans sa conversation, ou depuis le téléphone (`pending_confirmations`) |

`ask_decision` refuse, avec la raison, ce qui ne se lit pas d'un coup d'œil : titre de 80 caractères au plus, une seule
question, à laquelle oui ou non répond (sinon des choix), une ligne de contexte de 100 caractères ; tout le reste va dans
`detail`. `final` dit qu'un oui ne se rattrape pas. Un doublon rend « carte #N déjà ouverte » ; au plus 20 cartes du
maître ouvertes. `withdraw_decision` retire une carte devenue sans objet. Les cartes plus anciennes, écrites avant ces
limites, restent lisibles : leur question longue est écrite plus petit, leur contexte entier est dans le détail.

Le maître connaît le mode par son prompt de lancement (`src/main/decisionPrompt.ts`) et par une note du hub quand
l'utilisateur l'allume ou l'éteint. `ask_decision` lui est donné dans les deux cas ; mode éteint, une carte créée laisse
une ligne dans la conversation.

## Stockage

Table `decisions` dans `context-memory.sqlite`, tenue par `DecisionStore` (`src/main/decisions.ts`) sur sa propre
connexion : `kind`, `source`, `ref`, `status` (`open`, `decided`, `expired`), `topic`, `worker`, `dedupe`, `risk`, et le
reste de la carte en JSON dans `body`.

`src/main/topicMemory.ts` refuse une base dont `user_version` dépasse 2. Toute évolution est donc **additive**, sans toucher à
`user_version` : nouvelle table en `IF NOT EXISTS`, nouvelle colonne nullable ou avec défaut, nouveaux champs dans le JSON.
Jamais de colonne renommée ou supprimée : une ancienne version de l'app rouvre la base sans dommage. Une carte
`deferred` (reportée, dans l'ancienne version) se lit comme ouverte. Base illisible ou absente : la file vit en mémoire
et le reste de l'app continue. Les cartes fermées depuis plus de 90 jours sont purgées au démarrage.

Une permission ne survit pas au programme qui l'attend : au démarrage, ses cartes sont périmées.

## Vérification

- `src/shared/decisions.test.ts` : ce que l'outil accepte, la forme des cartes, les touches, les réponses gardées.
- `src/main/decisions.test.ts`, `src/main/decisionDesk.test.ts` : base, message unique, tout ou rien, mémoire, sujets.
- `src/renderer/speedrun.test.ts` : l'app construite, isolée, au clavier et à la souris : un seul envoi, double clic,
  échec, carte retirée, reprise après fermeture.

À l'œil, dans l'instance isolée, sur un dossier de données d'essai (questions de chaque forme) :

```
node scripts/ui-fixtures/speedrun-seed.mjs
npm run ui -- --data "<le dossier affiché>" press Escape + shot /tmp/question.png
```

« Envoyer au maître » s'y essaie sans risque : le maître de l'instance isolée est un faux programme
(`scripts/stand-in-claude.mjs`) qui répond une phrase fixe. Avec `--real-agents`, c'est le vrai, sur le compte de
l'utilisateur : les réponses d'essai partiraient pour de bon.
