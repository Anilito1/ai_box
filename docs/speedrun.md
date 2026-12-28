# Mode speedrun : toutes les questions dans un tableau

Le maître travaille en continu avec ses workers ; l'utilisateur, lui, n'a qu'une chose à faire : trancher. Le mode
speedrun remplace la conversation du maître par un tableau des questions qui l'attendent : une ligne chacune, avec ses
réponses dans la ligne, **Oui**, **Non** ou **Autre**. Rien ne part en cours de route : un seul bouton envoie les réponses
prêtes, et le maître reçoit **un seul message**. Il ne s'arrête jamais pour attendre : il continue avec les autres
workers.

## La vue

L'interrupteur est dans l'en-tête du maître (`aria-pressed`), avec le nombre de ce qui attend, mode allumé ou non : les
questions et les permissions que le maître demande lui-même. La colonne des sujets compte les mêmes cartes, chacune sous
son sujet (`waitingOf`, `src/shared/decisions.ts`) ; la permission d'un worker se voit sur ce worker. Allumé,
la conversation, le composer et la colonne des sujets sont masqués ; le panneau d'un worker s'ouvre toujours à côté.

```
5 questions                                                                 Conversation [M]

Sujet        Question                                             Réponse
Recherche    Fusionner la branche de recherche dans main ?        [Oui O] [Non N] [Autre A]
             Tout est vert ; la fusion déclenche le déploiement.
             Conseillé : Oui   Détail [D]
Entretien    Effacer les anciens journaux du serveur ?            [Oui]   [Non]   [Autre]
             Conseillé : Oui   définitif   Détail

2 réponses sur 5                                                         [Envoyer au maître ↵]
```

- **Une ligne** : le sujet, la question, une ligne de contexte au plus, le choix conseillé, et toutes les réponses de la
  carte, choix nommés compris. La réponse donnée est remplie et se change d'un clic ; les mots de l'utilisateur sont
  écrits en entier dans la ligne. Étroite (un worker ouvert à côté), la ligne s'empile : sujet, question, réponses.
- **Détail** s'ouvre sous sa ligne, autant à la fois qu'on veut : texte long, raison du conseil, `git diff --stat` ou
  commit, lien vers le rapport du worker, numéro de la carte.
- **Autre** ouvre un champ sous la question, au clavier ou au micro.
- **La ligne en cours** porte les touches. Répondre au clavier passe à la question suivante sans réponse, puis au bouton
  d'envoi ; répondre à la souris laisse la ligne où elle est. Une question sans réponse reste dans la file.
- **Définitif** : dit dans la ligne dès que la réponse engage quelque chose d'irréversible. « Envoyer » rappelle alors ces
  questions et demande une confirmation ; changer une réponse entre-temps l'annule.
- **M** montre la vraie conversation du maître, avec son composer, sans quitter le mode ; M de nouveau revient.

### Rien ne bouge sous la main

- Les questions sont rangées par sujet, dans l'ordre où elles ont été déposées (`byGroup`) ; à défaut de sujet, par repo.
  Une nouvelle question arrive en dernière ligne de son sujet, un nouveau sujet à la fin. Un sujet garde sa place tant
  qu'il lui reste une ligne. Au clavier, une question arrivée plus haut est proposée avant le bouton d'envoi.
- Une question retirée garde sa ligne et sa hauteur, barrée, avec la raison. Elle s'en va avec « Compris », au prochain
  envoi, ou quand l'utilisateur quitte la fenêtre ou la vue. Tant qu'elle porte des mots de l'utilisateur, elle reste.
- Seule la ligne qui change est redessinée : le champ ouvert n'est jamais sorti de la page (curseur, accent en cours de
  composition et dictée intacts), même quand sa propre question est retirée. La ligne en cours reste à la même hauteur
  de l'écran quand ce qui est au-dessus change ; si le tableau est trop court pour défiler, elle bouge, et un clic déjà
  parti n'est pas pris (300 ms).
- Le titre, l'en-tête du tableau, le compteur et le bouton d'envoi restent visibles, quel que soit le nombre de lignes.

### Ce que valent Oui et Non

`answersOf` (`src/shared/decisions.ts`) décide de la forme d'une carte :

| Forme | Quand | Ce qui s'affiche |
| --- | --- | --- |
| `yes-no` | oui/non du maître ; choix nommés dont un seul refuse et un accepte en clair (« Oui… », « Toutes », ou le verbe qui ouvre la question : « Fusionner… ? », « Fusionner ») ; s'ils sont plusieurs à accepter, le recommandé | Oui, Non, Autre ; le choix derrière Oui et Non écrit dessous, les autres choix en toutes lettres à côté |
| `choices` | choix nommés qui ne se réduisent pas à oui/non (« Quel nom… ? », « A ou B ? ») | les choix tels quels (1 à 4), et Autre |
| `todo` | sujet en attente dont le texte ne pose pas de question : une action à faire | C'est fait, Autre |
| `open` | sujet en attente auquel seuls des mots répondent, ou dont la question a été coupée | « Écrire une réponse », qui ouvre le champ |

Dans le doute, les choix sont montrés tels quels : jamais de Oui dont le sens serait deviné (un « Attendre demain »
recommandé n'est pas un oui).

### Clavier

Actif quand le mode est allumé, hors champ de saisie, fenêtre ou palette. Lettres lues par caractère (AZERTY et QWERTY
pareils), chiffres par position.

| Touche | Effet |
| --- | --- |
| O, N | Oui (ou C'est fait), Non |
| A | Autre : ouvre le champ ; Entrée valide, Échap referme |
| 1 à 4 | le choix nommé de ce rang |
| V | Autre, micro allumé ; maintenue, V est un talkie-walkie |
| ↑ ↓ | ligne précédente, suivante ; après la dernière, le bouton d'envoi |
| D | détail de la ligne |
| Entrée | va au bouton d'envoi, puis envoie (et confirme). Elle ne répond jamais à une question |
| M | conversation du maître, et retour |
| Échap | referme la confirmation, puis le champ, puis le détail de la ligne |

Une touche tenue enfoncée ne répond qu'une fois. Ce qui vient de bouger (un champ refermé, le bouton d'envoi atteint, la
confirmation) n'accepte de clic ou d'Entrée qu'après 300 ms : un second appui visait ce qui était là avant.

### Dictée

La même que celle du composer (`src/renderer/dictation.ts` : moteur, réglages, micro). Entrée pendant l'écoute termine
la parole et ne valide rien : on relit, puis Entrée valide. Rien ne bouge sous une dictée en cours : ce qu'on demande la
termine d'abord. Dictée coupée ou déjà prise ailleurs : la vue le dit.

## Les réponses, jusqu'à l'envoi

Elles vivent dans le `localStorage` de la fenêtre (`speedrunDrafts`), avec les mots en cours de frappe : quitter le mode,
fermer l'app ou la voir planter ne perd rien. Chaque réponse garde **la question à laquelle elle a été donnée**
(`askedOf` : date de création, texte, choix). Si la carte est retirée ou change :

- sa ligne le dit, « retirée » ou « déjà répondue » (depuis le téléphone), et sa réponse n'est jamais envoyée ;
- les mots de l'utilisateur, validés ou en cours de frappe, y restent affichés, pour être repris ailleurs.

Aller répondre ailleurs valide les mots du champ ouvert, qui se lisent alors dans leur ligne ; Échap les abandonne sans
toucher à la réponse d'avant. Des mots pas encore validés ne partent pas au premier « Envoyer » : ils rejoignent leur
ligne, et la vue le dit. Ce qui part est toujours ce qui s'y lisait.

## L'envoi

`decisions:submit` porte toutes les réponses d'un coup. `DecisionDesk` (`src/main/decisionDesk.ts`) les vérifie une par
une (carte ouverte, même question, réponse possible, pas une permission) et c'est **tout ou rien** :

- une seule a changé entre-temps : rien ne part (`changed`), le tableau se met à jour et on relit ;
- le maître est arrêté ou l'envoi échoue : rien ne part (`failed`), rien n'est marqué tranché, les réponses restent ;
- un double clic : la vue n'envoie qu'une fois, et un second envoi trouverait les cartes déjà tranchées.

Le maître reçoit un message de l'utilisateur :

```
[Décisions] Réponses de l'utilisateur (3), relues et envoyées ensemble. Applique chaque ligne sans redemander.
#12 Fusionner la branche de recherche ? → OUI · sujet « Recherche » (recherche) · worker hub-recherche
#13 Effacer les anciens journaux ? → OUI · définitif, confirmé · sujet « Entretien » (entretien)
#14 Mettre en ligne les corrections ? → AUTRE : « Demain matin. » · sujet « Export » (export)
```

- Le nombre de réponses n'est pas limité. Au-delà de 100 000 caractères (`LONG_ANSWERS`), un message pourrait dépasser ce
  que le modèle lit d'un coup : les réponses de plus de 300 caractères partent alors entières dans un fichier joint, sous
  leur numéro, et leur ligne en donne le début et le dit ; si cela ne suffit pas, toutes les lignes vont dans le fichier. Si le fichier ne peut pas être enregistré, rien ne part.
- Les cartes passent à `decided`, et chaque sujet reçoit une `decision` dans sa mémoire, une seule par envoi : les choix,
  jamais le texte libre de l'utilisateur (il n'est pas garanti anonymisé). Cette mémoire est petite : au-delà de
  1 200 caractères, les choix suivants y sont seulement comptés, comme un titre qu'elle refuserait (une adresse, un secret).
- Un bloc `<hub-topics>`, invisible pour l'utilisateur, nomme les sujets : leurs badges s'éteignent, aussi quand la
  conversation est relue après un redémarrage. Un sujet dont la propre question a été passée garde le sien.
- La réponse à la question d'un worker passe par le maître, qui la lui transmet.

## D'où viennent les questions

`source` dit d'où vient une carte, `ref` nomme l'objet d'origine.

| Source | Carte | Dans la vue |
| --- | --- | --- |
| `master` | `ask_decision` du maître | oui |
| `topic` | sujet en `awaiting_user`, tant que sa question attend et qu'aucune carte du maître n'est ouverte dessus | oui |
| `permission` | demande de permission d'une session | non : une ligne dit qu'elle attend et y mène ; elle se tranche dans sa conversation, ou depuis le téléphone (`pending_confirmations`) |

`ask_decision` refuse, avec la raison, ce qui ne se lit pas d'un coup d'œil : titre de 80 caractères au plus, une seule
question, à laquelle oui ou non répond (sinon des choix), une ligne de contexte de 100 caractères ; tout le reste va dans
`detail`. `final` dit qu'un oui ne se rattrape pas. Un doublon rend « carte #N déjà ouverte » : c'est la
seule protection, le nombre de cartes ouvertes n'est pas limité. `withdraw_decision` retire une carte devenue sans objet. Les cartes plus anciennes, écrites avant ces
limites, restent lisibles : leur question longue est écrite plus petit, leur contexte entier est dans le détail.

Une question ouverte le reste : ni le temps, ni un redémarrage, ni une nouvelle conversation du maître ne la ferme. Celle
d'un sujet (`TopicTracker.waits`, `src/shared/topics.ts`) attend jusqu'à l'un de ces cas :

- l'utilisateur répond à la carte ;
- il répond dans la conversation, dans le sujet ou dans « Tout », et le maître le dit dans sa réponse à ce message :
  `awaiting_user: false`. Un message seul ne ferme rien, il peut parler d'autre chose. Sans message de l'utilisateur à
  traiter (une commande `/…` ou la réponse à une carte n'en est pas un), ce `false` ne change rien ; omis,
  `awaiting_user` ne change jamais rien ;
- le maître la retire (`withdraw_decision`, comme pour ses cartes) ou en pose une autre sur le même sujet : l'outil lui
  rappelle alors celle qu'elle remplace ;
- l'utilisateur supprime le sujet.

Tant qu'elle attend, chaque appel de `topic` le redit au maître, avec le numéro de la carte. Un message écrit dans un
sujet lui donne les cartes ouvertes de ce sujet, les siennes comprises (`topicBlock`), et l'outil `topic` les lui rappelle
quand il répond à l'utilisateur : une question réglée dans la conversation se ferme avec `withdraw_decision`. Au démarrage, l'état
sauvegardé fait foi : la relecture de la conversation ne rouvre pas une question close.

Un envoi ne ferme que les questions répondues, quel que soit leur nombre. Posée aussi par `ask_decision` avec les mêmes
mots, la question d'un sujet se ferme avec la réponse à cette carte. Le hub garde 80 sujets au plus
(`TOPIC_LIMITS.topics`), sans compter ceux qui attendent l'utilisateur : aucun d'eux ne part, même après un redémarrage.

Le maître connaît le mode par son prompt de lancement (`src/main/decisionPrompt.ts`) et par une note du hub quand
l'utilisateur l'allume ou l'éteint. `ask_decision` lui est donné dans les deux cas ; mode éteint, une carte créée laisse
une ligne dans la conversation, avec un bouton « Répondre ». Dans un sujet, ses questions sont au-dessus de la zone de
message, avec le même bouton. Il ouvre le tableau sur leur ligne sans allumer le mode : la touche M ou l'envoi ramène à
la conversation.

## Stockage

Table `decisions` dans `context-memory.sqlite`, tenue par `DecisionStore` (`src/main/decisions.ts`) sur sa propre
connexion : `kind`, `source`, `ref`, `status` (`open`, `decided`, `expired`), `topic`, `worker`, `dedupe`, `risk`, et le
reste de la carte en JSON dans `body`.

`src/main/topicMemory.ts` refuse une base dont `user_version` dépasse 2. Toute évolution est donc **additive**, sans toucher à
`user_version` : nouvelle table en `IF NOT EXISTS`, nouvelle colonne nullable ou avec défaut, nouveaux champs dans le JSON.
Jamais de colonne renommée ou supprimée : une ancienne version de l'app rouvre la base sans dommage. Une carte
`deferred` (reportée, dans l'ancienne version) se lit comme ouverte. Base illisible ou absente : la file vit en mémoire
et le reste de l'app continue. Les cartes fermées depuis plus de 90 jours sont purgées au démarrage.

L'écran « Décisions passées » (`src/renderer/past.ts`, Ctrl+K ou haut du tableau) relit les cartes fermées gardées en
mémoire (les 500 dernières), sans les permissions : question, réponse, date, sujet.

Une permission ne survit pas au programme qui l'attend : au démarrage, ses cartes sont périmées.

## Vérification

- `src/main/openQuestions.test.ts` : ce qui ferme une question et ce qui ne la ferme pas, l'outil, les sujets et la file
  ensemble, redémarrage compris.
- `src/shared/decisions.test.ts` : ce que l'outil accepte, la forme des cartes, les touches, les réponses gardées.
- `src/main/decisions.test.ts`, `src/main/decisionDesk.test.ts` : base, message unique, tout ou rien, mémoire, sujets.
- `src/renderer/speedrun.test.ts` : l'app construite, isolée, au clavier et à la souris : un seul envoi, double clic,
  échec, carte définitive, carte qui arrive ou s'en va pendant la saisie, reprise après fermeture.

À l'œil, dans l'instance isolée, sur un dossier de données d'essai (questions de chaque forme) :

```
node scripts/ui-fixtures/speedrun-seed.mjs
npm run ui -- --data "<le dossier affiché>" press Escape + shot /tmp/question.png
```

« Envoyer au maître » s'y essaie sans risque : le maître de l'instance isolée est un faux programme
(`scripts/stand-in-claude.mjs`) qui répond une phrase fixe. Avec `--real-agents`, c'est le vrai, sur le compte de
l'utilisateur : les réponses d'essai partiraient pour de bon.
