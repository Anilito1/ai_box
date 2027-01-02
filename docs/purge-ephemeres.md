# Fichiers éphémères : brouillon des workers et purge par projet

Les agents créent beaucoup de fichiers qui ne servent qu'une fois : captures, frames extraites, planches de contrôle,
rendus d'essai, aperçus vidéo, logs, scripts d'essai. Ils restent ensuite au milieu des vrais livrables et encombrent
la machine. AI Box règle cela en deux temps : il **prévient** (chaque worker a un dossier de brouillon), puis il
**purge** en sécurité, projet par projet, ce qui est déjà éparpillé.

Exigence de départ : ne jamais supprimer le mauvais fichier. Tout le reste en découle : la purge ne fait que
**proposer**, elle ne coche d'avance que ce qui est sûr, elle n'efface jamais définitivement, et elle refuse en bloc
toute une liste de cas (fichier suivi par git, livrable cité, fichier retouché par l'utilisateur…).

## 1. Prévention : un dossier de brouillon par worker

À chaque lancement d'un worker local, le hub crée son dossier de brouillon et le lui donne :

- `<dossier du worker>/.aibox/scratch/<nom de session>/` quand le worker travaille dans un projet ;
- `<données de l'app>/scratch/<nom de session>/` quand son dossier est trop large pour être un projet (dossier
  personnel, racine d'un disque, dossier de travail qui contient les repos, comme le Bureau).

`.aibox/` reçoit un `.gitignore` qui contient `*` : git ignore le brouillon sans qu'on touche au `.gitignore` du
projet ni au réglage global de l'utilisateur. Dans un worktree, le brouillon vit dans le worktree. Quand le
hub supprime ce worktree, il déplace d'abord le brouillon (s'il contient un fichier) dans
`<dossier principal du repo>/.aibox/scratch/<nom du worktree>/`, par un simple renommage qui n'écrase rien ; si le
déplacement échoue, le worktree est gardé. À la fermeture d'un worker, ce qui n'existe que dans ses `out/`, `build/` et
fichiers `.log` part de la même façon dans `<nom du worktree>-results/` : c'est une sortie de build, ou le résultat demandé.

Un worktree verrouillé (`git worktree lock`) n'est jamais supprimé par le hub. Le verrou n'est plus nécessaire pour
protéger un brouillon. Pour le lever sans rien toucher d'autre, depuis n'importe quel dossier :

```
git -C <dossier principal du repo> worktree list             # les verrouillés portent « locked »
git -C <dossier principal du repo> worktree unlock <chemin du worktree>
```

Le hub refait ensuite son contrôle au prochain démarrage de l'app puis une fois par jour, à la prochaine fermeture du worker, ou quand on retire
de la liste un worker déjà fermé : il supprime le worktree si rien ne s'y perd, brouillon déplacé d'abord. Au démarrage, un
fichier ignoré par git qui n'existe que là suffit à le garder, même une sortie de build ou un log (seuls les dépendances et
les caches ne comptent pas) ; le maître l'apprend une fois. Le dossier d'un worker actif dans les dernières heures
(« Veille forcée après », Réglages, 4 h par défaut), coupé en plein travail par l'arrêt, ou en échec depuis moins de
trois jours, n'est pas examiné : son prochain message le reprend là. Ne pas lancer `git worktree remove` à la main : git
y efface sans prévenir les fichiers ignorés, donc le brouillon.

**Copies de projets** (`src/main/oldTrees.ts`, première entrée de la fenêtre). Quand un worker quitte la liste, ses
worktrees restants passent dans `<données de l'app>/old-worktrees.json` avec son nom. Une fois par jour, et au démarrage,
le hub les examine un par un avec le même contrôle qu'à la fermeture d'un worker (`retireTree`, jamais forcé) et supprime
ceux où rien ne se perd ; les autres restent affichés avec leur raison. En plus de ce contrôle, un worktree de la liste
n'est jamais touché tant que l'un de ces cas est vrai (`treeHold`, `foldersInUse`, `touchedAt`) :

- il est le dossier d'une session ou d'un poste, ou un service y tourne ;
- un worker du même repo est ouvert, ou a travaillé depuis moins de 24 h, même si son propre dossier est ailleurs ;
- son dossier racine, ou ce que git en note (`HEAD`, `index`, journal), a changé depuis moins de 24 h ;
- un processus de l'ordinateur y a son dossier courant ou un fichier ouvert (Linux par `/proc`, macOS par `lsof` ; Windows
  refuse lui-même de déplacer un dossier utilisé). Sans réponse du système, le dossier est considéré comme utilisé.

Les versions précédentes ne tenaient pas de liste. Leurs worktrees sont cherchés une seule fois : à côté de leur repo, nommés
d'après lui, sur une branche `hub/…` ou `<poste>/…`. Certains ont pu être créés à la main : **aucun ne part avant que
l'utilisateur ait vu la liste et dit oui**. La fenêtre s'ouvre une fois d'elle-même, hors de tout autre dialogue et de tout
message en cours ; la fermer vaut « Plus tard », et la liste reste là. Ce que l'utilisateur coche va à la corbeille ; ce
qu'il décoche, ou protège avec « Ne jamais y toucher », n'est plus jamais supprimé sauf s'il le reprend. La taille affichée
compte en entier les fichiers que le système partage entre copies.

Le chemin est donné de trois façons, pour tous les fournisseurs :

1. **Les instructions du worker** (section « Fichiers jetables » de `workerPrompt`). Le hub les passe par le champ
   commun `instructions` de `adapter.start` : `systemPrompt.append` pour Claude Code (et donc DeepSeek, OpenAI et
   les serveurs compatibles, qui passent par Claude Code), `developerInstructions` pour Codex, le préambule du premier
   message pour Gemini (ACP n'a pas de champ système). Un nouveau fournisseur branché sur `adapter.start` l'a d'office.
2. **La variable d'environnement `AIBOX_SCRATCH_DIR`**, pour les scripts et outils qui la liraient.
3. **Les dossiers autorisés** : le brouillon hors du dossier du worker est ajouté à `extraDirs` (dossiers
   additionnels de Claude Code, `writable_roots` du bac à sable Codex, `--include-directories` de Gemini).

La consigne : captures, frames, planches, rendus d'essai, aperçus, logs, scripts d'essai et sorties de debug vont
dans le brouillon, jamais dans le projet, `/tmp` ou le Bureau ; ailleurs, seulement les livrables. Un brouillon qui
devient un livrable est déplacé à sa place définitive, et c'est ce chemin-là que le rapport cite.

Pas de brouillon pour le maître (il ne produit rien) ni pour un worker en lecture seule.

## 2. Purge par projet

### Ce qu'est un projet

La liste à gauche de la vue « Fichiers éphémères » réunit, sans doublon : les repos suivis (`mainRepos`), les
dossiers des sessions du hub (ouvertes, fermées, et celles du journal d'activité), les dossiers ajoutés à la main, et
des **suggestions** : les sous-dossiers directs d'un dossier large (le Bureau) où des agents ont écrit. Un dossier
système, le dossier personnel, la racine d'un disque, les dossiers standard (Bureau, Documents, Téléchargements) et
les données de l'app ne sont jamais un projet. « Brouillons hors projet » regroupe les brouillons rangés dans l'app.

### Sources de vérité

1. **Le brouillon** (`.aibox/scratch/`) : son contenu est jetable par contrat.
2. **La provenance**, lue dans les transcripts des agents par un adaptateur par format :
   - Claude Code : `<config>/projects/**/*.jsonl` (comptes compris) ; `Write` avec résultat `create`, `Edit`,
     `NotebookEdit`, et les commandes `Bash`/`PowerShell` avec leur `cwd`, l'heure d'appel et l'heure du résultat ;
   - Codex : `$CODEX_HOME/sessions/**/rollout-*.jsonl` (et les dossiers de comptes) ; `apply_patch` (`Add File`),
     appels `shell`/`exec_command` avec `workdir` ;
   - Gemini CLI : `<GEMINI_CLI_HOME>/.gemini/tmp/*/chats/*.json` ; `write_file`, `replace`, `run_shell_command` ;
   - **repli générique** pour tout autre fournisseur : le hub journalise lui-même les fenêtres d'activité de chaque
     session (début et fin de chaque tour, dossier, fournisseur), dans `<données>/purge/activity.jsonl`.

   Pour une commande, un fichier est **créé par la commande** si un chemin, un motif (`frame_%04d.png`, `*.png`) ou
   un dossier parent cité dans la commande le désigne et si sa date de création tombe entre l'appel et le résultat
   (redirections `>`, `-o`, `--output`, `Out-File`, `ffmpeg … sortie`, `mkdir`, `screenshot --path`…). Un fichier
   né pendant une commande ou un tour d'agent, sans être cité, est **né pendant une session** : provenance faible.
   C'est le diff d'arborescence sans son coût : la date de création du fichier fait office de photo « avant ».
3. **Git** : `git ls-files` de chaque repo trouvé sous la racine (repos imbriqués compris) ; un repo illisible
   protège tout son contenu.
4. **Les citations** : chemins et noms de fichiers repérés dans les messages de l'utilisateur, les missions du
   maître, les rapports (`message_master`, `SendMessage`) et les réponses des agents. Les commandes et les résultats
   d'outils ne comptent pas (une commande cite forcément ce qu'elle produit).
5. **Les dates** : création et modification du fichier, comparées aux fenêtres d'activité des agents.

L'index des transcripts est lu en flux, ligne par ligne, avec un cache par fichier (taille et date) : seule la
partie nouvelle d'une conversation est relue, même après un redémarrage (`<données>/purge-index.jsonl`, effaçable sans
perte : l'analyse suivante le refait). L'arborescence est parcourue en asynchrone, sans suivre aucun lien,
avec une limite de fichiers (le résultat dit alors qu'il est partiel).

### Protections dures (jamais proposé)

| Cas | Règle |
| --- | --- |
| Hors de la racine | chemin lexical **et** chemin réel dans la racine ; aucun lien symbolique ni jonction suivi ou proposé |
| Dossiers exclus du scan | `.git`, `node_modules`, `.hg`, `.svn`, environnements Python ; le reste de `.aibox` |
| Suivi par git | tout fichier de `git ls-files` ; repo illisible = tout protégé |
| Cité | un fichier, ou un dossier parent, cité par l'utilisateur, le maître ou un rapport (hors brouillon) |
| Retouché | modifié en dehors de toute fenêtre d'activité d'agent, après sa création par l'agent |
| Livrable | dossier ou nom `final`, `livrable`, `deliverable`, `livraison`, `export`, `release`, `dist`, `rendu final`… |
| Document | `.md`, `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.odt`, `.csv`, archives (`.zip`, `.7z`, `.rar`, `.tar.gz`…) hors brouillon |
| Secret | `.env*`, clés (`.pem`, `.key`, `.p12`, `id_rsa`…), coffres |
| Récent | arrivé (créé, copié, extrait, déplacé) ou modifié depuis moins de 10 minutes, ou brouillon d'une session au travail |
| Exclusions | motifs du projet (`renders/final/**`, `*.blend`…), modifiables dans la vue ; comme dans un `.gitignore`, `livraison/` vaut à toute profondeur, `/livraison/` seulement à la racine |

### Classement

- **Sûr** (coché d'avance) : tout fichier d'un brouillon `.aibox/scratch` ; ou un fichier créé explicitement par
  un agent (outil d'écriture ou sortie d'une commande qui le nomme), jamais retouché, non cité, non suivi, qui est
  à la fois **un fichier à regarder une fois** (image, vidéo, log, sortie d'outil de test) **et rangé ou nommé comme
  un jetable** (dossier `tmp`, `qc`, `debug`, `_travail`, `frames-…`, `captures`, `test-results`…, nom `capture`,
  `screenshot`, `planche`, `frame`, `dbg`, `apercu`, `essai`…).
- **Probable** (non coché) : créé par un agent dans un dossier jetable mais d'un autre type (un modèle téléchargé,
  un fichier de données) ; né pendant le travail d'un agent avec une allure jetable ; caches d'outils connus
  (`test-results`, `playwright-report`, `coverage`, `__pycache__`…) même sans provenance.
- **À vérifier** (non coché) : image ou vidéo créée par un agent sans autre indice (c'est souvent le rendu
  demandé) ; scripts et données écrits par un agent hors brouillon ; allure jetable sans aucune provenance ;
  fichier de brouillon cité ou retouché.
- **Protégé** : affiché avec sa raison, jamais sélectionnable.

Les heuristiques seules ne donnent jamais « sûr ». Un fichier sans aucun signal n'apparaît pas.

Une citation protège le fichier par son chemin complet, une fin de chemin (`qc/planche.png`) ou son nom ; un dossier
cité ne protège que les fichiers qu'il contient directement, et seulement s'il est nommé par deux niveaux au moins
(`audit/qc/`) ou par son chemin complet sous la racine : un nom seul comme `gen/` ou le nom du projet ne désignent
rien de précis. Les conversations lues sont celles des sessions qui ont travaillé dans le projet ou au-dessus
(le maître), plus tout chemin complet vers le projet cité ailleurs.

### Envoi à la corbeille

- La vue ne transmet que des identifiants de la dernière analyse, jamais un chemin : le processus principal retrouve
  le fichier dans son propre rapport.
- Juste avant de déplacer, tout est revérifié : chemin réel dans la racine, pas de lien, même taille et même date
  qu'à l'analyse, toujours non suivi par git. Un écart = fichier laissé en place et signalé.
- Un dossier entièrement sélectionné (relu sur le disque : rien d'autre dedans) part en un seul élément.
- `shell.trashItem` d'Electron : Corbeille de Windows, Corbeille de macOS, corbeille freedesktop sous Linux. Si elle
  échoue (volume réseau, droits, pas de corbeille), le fichier part en **quarantaine** dans
  `<données>/purge/quarantine/<purge>/`, restaurable d'un clic pendant 30 jours ; ensuite il rejoint la corbeille du
  système. Jamais d'effacement définitif.
- Chaque purge est écrite dans `<données>/purge/log.jsonl` : date, projet, fichiers, tailles, destination.
  L'historique de la vue en découle ; « Restaurer » remet un fichier en quarantaine à sa place (s'il n'y en a pas un
  autre) ; un fichier envoyé à la corbeille se restaure depuis la corbeille du système (« Remettre »).

### Tri par un agent

« Faire trier par un agent » (en tête de la vue, sur une catégorie, sur un dossier, et de même pour les copies de projets)
lance un worker de plus, qui donne un avis sur chaque élément : **supprimable**, **à garder** ou **à vérifier**, avec une
raison d'une ligne. Quand tout un groupe est supprimable, « Tout supprimer » l'envoie à la corbeille en une fois, après
une confirmation qui dit le nombre d'éléments et la taille totale.

Le code vérifie, l'agent juge (`src/main/purgeTriage.ts`, règles dans `src/shared/triage.ts`) :

| | Faits vérifiés par le code | Ce que l'agent apprécie |
| --- | --- | --- |
| Fichier d'un repo | taille, date, état git (nouveau, ignoré), lien avec un worker encore dans la liste, cité dans une conversation | à quoi il sert, résultat jamais récupéré |
| Fichier hors git | taille, date, lien avec un worker encore dans la liste, cité dans une conversation ; **rien ne dit si une autre copie existe** | tout le reste : son avis est le seul |
| Copie de projet | encore enregistrée, verrou, opération git en cours, non commité, non poussé, fusion dans la branche principale, fichiers qui n'existent que là, et les protections de la section 1 | à quoi elle servait, résultat jamais récupéré |

Règles, dans l'ordre :

1. **L'agent ne supprime rien.** Il n'a que Read, Grep et Glob, et trois outils du hub : la liste des workers, les éléments à trier,
   ses verdicts. Chaque appel est contrôlé avant toute règle de permission (`src/main/providers/claude/look.ts`) :
   - seuls les dossiers du tri lui sont ouverts (le projet, ou les repos et leurs copies). Un lien est jugé là où il mène. Une autre
     machine (`\\hôte\partage`) est refusée sans être contactée, par son adresse comme par un lien du projet. Exception : un lecteur
     réseau monté sous une lettre (`Z:`) a l'air d'un disque local ;
   - Read refuse un fichier dont le nom ou le dossier annonce des secrets (`SECRET_NAME`, `SECRET_EXT` et `SECRET_DIR` dans
     `src/shared/purge.ts`) : `.env`, `.npmrc`, `auth.json`, clés, `.git/`… Un secret rangé sous un nom ordinaire n'est pas reconnu ;
   - Grep ne rend que des noms de fichiers, jamais de lignes. Un « glob » passe outre `.gitignore` : il n'est accepté que s'il
     finit par une terminaison connue (`GLOB_ENDINGS` dans `look.ts` : code, notes, journaux, tableaux, images) ou s'il est l'un des noms
     de `GLOB_NAMES` (`package.json`…). Tout le reste est refusé (`*`, `*.json`, `*.yaml`, `*.txt`, `*.production`…), comme un dossier ou un
     nom qui annonce des secrets. Un secret rangé sous une terminaison permise (`config.js`) n'est pas écarté. **Ce n'est pas étanche** : sans glob, Grep cherche aussi dans un fichier
     de secrets que `.gitignore` n'écarte pas (toujours le cas hors git), et la réponse oui ou non à assez de motifs (« une ligne
     commence-t-elle par ceci ? ») permet d'en reconstituer le contenu. L'agent n'a aucun outil pour l'envoyer ailleurs que dans ses raisons.
2. **Un fait l'emporte sur l'avis.** Non commité, non poussé, git illisible, lien avec un worker encore dans la liste, nom cité dans une
   conversation, ou n'importe quelle raison de garder une copie : « supprimable » devient « à vérifier », et la raison s'affiche. « Non poussé » est plus strict
   ici que pour le nettoyage quotidien : un commit gardé par une autre branche locale reste non poussé.

   Pour le lien avec un worker, le doute retient le fichier. Toutes ses dates comptent : modification, création, et dernier changement
   de sa fiche (`ctime`), seule à dire l'arrivée d'un fichier déplacé. Il est retenu :
   - par un **worker de la liste**, même endormi (un message le réveille) : s'il est dans son brouillon, s'il vient de lui, ou s'il est
     arrivé ou a changé dans l'un de ses dossiers **depuis que ce worker existe**, quel qu'en soit l'auteur ;
   - par le **maître**, ou un worker dont le dossier contient tous les projets : s'il est arrivé ou a changé pendant l'un de ses temps de
     travail (tour, tâche de fond, service). La règle du worker retiendrait tout, pour toujours ;
   - par un **service qui tourne** : s'il est arrivé ou a changé dans son dossier depuis son démarrage, même si le worker qui l'a lancé est fermé.

   Si le disque met plus d'une seconde (`PLACE_MS`) à dire où mène un dossier de session, ou ne peut pas le dire (accès refusé, panne),
   ce dossier est tenu pour ce projet-ci : ses fichiers sont retenus en trop. Une réponse, erreur comprise, vaut 15 secondes (`LOOK_MS`),
   puis le disque est interrogé de nouveau, et le doute revient s'il tarde encore. Seul un dossier absent ne retient rien.

   Un fichier cité l'est quel que soit le moment : avant l'analyse, avant le tri ou après l'avis. En trop : une capture de brouillon
   qu'un worker a seulement nommée dans un compte rendu se supprime à la main.

   Les temps de travail sont relus dans le journal à chaque affichage et au moment de supprimer. Une conversation est rattachée à sa
   session par son identifiant, et non par le seul nom lu dans son texte.

   Ce que cette règle retient en trop : tout ce que l'utilisateur ou un worker fermé a fait dans le dossier d'un worker encore listé
   (un worker permanent retient ainsi tout depuis son arrivée), et ce qui est né par coïncidence pendant un tour du maître. Retirer le
   worker de la liste libère ses fichiers ; les autres se suppriment à la main, comme avant.
3. **Un avis se périme.** Il est gardé avec une empreinte de l'élément : taille, date et état git d'un fichier ; `HEAD`, branche,
   `git status` et dates des fichiers modifiés d'une copie. Si elle change, l'élément redevient « à vérifier ».
4. **« Tout supprimer » revérifie.** git est relu, et les conversations aussi : un fichier qu'un message déjà écrit dans l'une d'elles nomme
   (« publie les images de `out/frames/` ») reste, même s'il l'a été après l'analyse (voir les limites en section 6). L'empreinte et les règles repassent sur chaque élément ; ce qui tient encore
   suit le chemin habituel (`PurgeService.trash`, `OldTrees.clean`) avec toutes ses protections, le reste est laissé et compté.
5. **Ce que l'agent écrit est une donnée.** Il désigne un élément par l'identifiant reçu (`d3`, `f12`, `t1`), jamais par un chemin ;
   un identifiant inconnu, un verdict inventé ou une raison vide est refusé. La raison est réduite à une ligne de texte.

Sa conversation est reconnue à une marque dans son premier message : l'analyse n'y lit ni citation ni activité, sinon parler
d'un fichier suffirait à le protéger. Par défaut, il tourne sur le modèle le plus capable que les Réglages autorisent aux workers
(opus sur Claude), en effort `high` ou à l'effort maximum des workers s'il est plus bas. Il ne tourne que sous Claude Code : un tri
dont le compte passe à un autre programme en cours de route s'arrête, et ses avis déjà rendus restent. Il compte dans la limite de workers
et se ferme une fois ses verdicts rendus. Ses avis restent affichés jusqu'à la fermeture de l'app.

### Place sur le disque

- Au retrait d'un worker, `src/main/space.ts` pèse le brouillon qu'il laisse (celui de son dossier, ou celui déplacé
  avec sa copie de travail). À partir de 10 Mo, une carte propose de le mettre à la corbeille ; sans réponse, rien ne
  bouge. À l'accord, tout est revérifié : un vrai dossier de brouillon, qu'aucun worker gardé n'a repris et qu'aucun
  programme n'utilise.
- Après une analyse, la vue donne le poids des dossiers qu'elle n'ouvre pas (`node_modules`, `.git`…).
- Sous 10 Go libres, la vue le dit, et une carte le signale au lancement puis une fois par jour.

## 3. Interface

Bouton « Fichiers éphémères » de la barre du haut (à côté de MCP et Skills) et commande de la palette. La vue suit le modèle
des vues MCP/Skills : projets à gauche, puis pour le projet choisi :

- « Analyser » : totaux par catégorie (nombre, taille), puis groupes par dossier, avec les sessions d'origine et la
  raison de chaque fichier ;
- cases cochées d'avance pour « Sûr » seulement ; « Vider le brouillon » coche tout le brouillon (hors protégés) ;
- « Envoyer à la corbeille » avec confirmation (nombre et taille) ;
- onglets « Historique » (restauration) et « Règles » (motifs d'exclusion du projet) ;
- une courte aide « Comment ça marche ».

## 4. Multiplateforme

Chemins par `node:path` et `node:os` ; données de l'app par `app.getPath('userData')`. Les comparaisons de chemins
ignorent la casse sous Windows et macOS (systèmes de fichiers insensibles par défaut), pas sous Linux. Sous macOS,
AI Box ne lit que les dossiers des projets et les dossiers de conversations des CLI : pas besoin de l'accès complet
au disque. Les tests simulent les chemins des deux familles (`path.win32`, `path.posix`).

## 5. Inspirations

`git clean -n` (aperçu avant tout), `git clean -X` (seulement l'ignoré), npkill et `cargo clean` (caches connus),
la Corbeille plutôt que `rm`, le dossier `/tmp` par session de Claude Code. Claude Code n'a pas de convention de
dossier de brouillon dans le projet ; ses fichiers internes (`%TEMP%\claude`, `$TMPDIR/claude`) restent hors champ :
ils sont à lui et le système les nettoie.

## 6. Limites

- La date de création n'existe pas sur tous les systèmes de fichiers Linux : la date de modification la remplace,
  ce qui rend la provenance faible plus prudente (moins de fichiers proposés).
- Un fichier que l'utilisateur crée pendant qu'un agent travaille dans le même dossier peut passer pour né pendant
  la session : il ne monte jamais plus haut que « probable », donc jamais coché d'avance.
- Les transcripts d'un fournisseur inconnu ne sont pas lus : seul le journal d'activité du hub sert.
- Un fichier de la corbeille du système se restaure depuis elle : Electron ne sait pas l'en sortir.
- Le brouillon d'un worker distant n'existe pas encore.
- Avant la version qui a apporté le tri par un agent, le journal ne notait ni les tours du maître, ni les tâches de fond, ni les
  services : pour ces périodes, seules les transcriptions rattachent un fichier au maître. Un arrêt brutal de l'app en plein tour aussi.
- Le journal d'activité n'est relu que sur 120 jours (`ACTIVITY_DAYS`), et un temps de travail pendant lequel l'horloge du système a
  reculé avant son début n'y entre pas. Le maître ne retient alors un fichier que par ses transcriptions ; un worker garde la règle
  de ses dossiers, qui ne dépend pas du journal.
- Un script lancé par un worker et qui écrit dans un autre projet, que sa conversation ne nomme jamais, ne rattache rien à ce worker :
  ces fichiers ne sont pas retenus.
- Seul Claude Code dit quelles tâches de fond tournent encore. Celles d'un maître sous Codex ou Gemini ne sont plus suivies une fois
  son tour fini, et ce qu'elles écrivent ensuite n'est pas retenu ; de même pour un worker dont le dossier contient tous les projets.
- Un poste renommé laisse ses temps de travail à son ancien nom dans le journal : seules ses transcriptions, par l'identifiant de
  conversation, les lui rendent.
- Après un retour à une version plus ancienne de l'app, les temps de travail du maître, des tâches de fond et des services (`weak` dans
  le journal) y sont lus comme l'activité ordinaire d'un agent : des fichiers peuvent passer pour nés d'un agent, et donc être proposés.
- Une citation ne vaut que par un nom de fichier ou de dossier déjà écrit dans une conversation : « publie les images du rendu » ne
  retient rien. Pour une sélection faite à la main, les citations restent celles de l'analyse.
- Trois messages peuvent manquer à la relecture faite avant de supprimer : celui qui s'écrit alors qu'une relecture est déjà en cours
  (elle sert à tous ceux qui la demandent), celui qui attend encore dans la file d'un worker occupé, et une ligne de
  conversation de plus de 8 Mo (`LIMIT_PARSE`).
- Un tri porte sur 150 dossiers au plus : au-delà, les voisins sont regroupés, puis les plus petits attendent le tri suivant.
- Le tri par un agent ne marche qu'avec Claude Code : si le compte des workers utilise Codex ou Gemini, l'action est grisée et la vue
  le dit. Leur mode lecture seule ne permet pas au hub de contrôler chaque appel, et ne refuse pas les fichiers de secrets.
