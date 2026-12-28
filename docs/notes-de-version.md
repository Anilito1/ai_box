# Notes de version

Ce que l'app montre au lancement quand elle a changé depuis le dernier lancement (nouvelle version, ou build après un
`git pull`). Chaque ligne n'est montrée qu'une fois ; celles des builds sautés s'additionnent ; une nouvelle installation
ne montre rien.

Écrire : en haut du fichier, sous `## AAAA-MM-JJ`, des sections `### Ajouté`, `### Modifié`, `### Supprimé`, une ligne
`- …` courte par changement, en français, vue par l'utilisateur (pas de nom de fichier, de commit ni de jargon). Ne pas
réécrire une ligne déjà publiée : modifiée, elle serait montrée à nouveau. Un changement invisible pour l'utilisateur
n'a pas de ligne. `npm run notes` propose un brouillon tiré des commits depuis la dernière modification de ce fichier ;
`npm test` vérifie sa forme.

## 2026-12-28

### Ajouté

- Une nouvelle conversation propose trois exemples de demandes : un clic les écrit dans ta zone de message.
- « À valider », en bas de l'app, est cliquable : il ouvre un par un les workers qui attendent ton accord.
- Dans un sujet, chaque question du maître a son bouton « Répondre », juste au-dessus de la zone de message.
- Quand tu lis plus haut, un bouton ramène à la fin et signale les nouveaux messages.
- L'app te prévient quand il reste moins de 10 Go sur le disque.
- Quand tu retires un worker, l'app dit la place que prend encore son brouillon et propose de le mettre à la corbeille. Rien ne part sans ton accord.
- Réglages › Équipe, « Quel modèle pour quel travail » : écris ta règle en une phrase, le maître la suit pour chaque mission. Vide, rien ne change.
- Le menu du modèle dit qui l'a choisi, ainsi que l'effort : toi, le poste, le maître ou tes réglages. Un clic revient au réglage habituel, aussi depuis Réglages › Équipe.
- Fichiers éphémères : « Dossiers de travail » liste les copies de projets laissées par des workers partis, avec leur taille et ce qui les retient. Elles sont revérifiées chaque jour, et celles des versions précédentes ne partent qu'avec ton accord, dans la corbeille.
- En remontant dans une conversation, les messages plus anciens reviennent, même après un redémarrage. Un sujet retrouve aussi les siens.
- Coûts : un clic sur une mission dit aussi où elle en était à son dernier rapport (tests, types, build), d'après ce que l'app a vu passer. « Aucun contrôle vu » ne veut pas dire qu'il n'y en a pas eu.
- Quand la conversation d'un worker est résumée pour gagner de la place, ses interdits, sa mission et les consignes reçues depuis lui sont redonnés mot pour mot (workers Claude, DeepSeek et Qwen par Claude Code).
- Quand un worker rend son travail alors que ses derniers tests vus ont échoué, ou qu'il a changé des fichiers après eux, le maître le lit sous le rapport.
- « En attente » s'affiche sous ton message tant que l'agent ne l'a pas lu.
- Ctrl+F cherche dans la conversation, y compris dans ce qui est replié et dans les messages anciens.
- « Décisions passées » (Ctrl+K, ou en haut du mode Speedrun) : tes réponses des 90 derniers jours, avec une recherche.
- Ctrl+K ouvre aussi un sujet, le mode Speedrun, un croquis ou la dictée.
- Limite d'usage atteinte : le travail coupé reprend tout seul à la réouverture, même si l'app a redémarré entre-temps.
- Un message que l'arrêt de l'app a pu perdre est affiché avec un bouton « Renvoyer ».
- Réponse du maître coupée par la fermeture de l'app : un bouton « Reprendre » la fait terminer au lancement suivant.
- Quand le modèle ne donne plus signe depuis 10 minutes, la conversation le dit et propose de le relancer.

### Modifié

- Les petits boutons (git, coûts, skills, dossiers) sont plus faciles à viser, et la séparation avec un worker se règle aussi aux flèches du clavier.
- Réglages › Équipe : supprimer un groupe demande une confirmation.
- Le texte des rondes du maître suit la langue de l'app, sauf si tu l'as écrit toi-même.
- L'app s'ouvre plus vite : elle n'attend plus la réponse de ton terminal, sauf au tout premier lancement.
- Réglages : des noms plus clairs, comme « Dictée », « Compte de secours » ou « Garder le maître prêt pendant une pause ».
- Réglages : « au prochain lancement » n'est plus écrit partout, seulement sous les réglages concernés.
- Réglages : une valeur refusée dit pourquoi, sous son champ, et rappelle que l'ancienne est gardée.
- Forum : une erreur du serveur s'affiche avec un bouton « Réessayer », au lieu d'un écran gris sans fin.
- Panneau git : un clic sur un fichier modifié l'ouvre, au clavier aussi. Alt + clic le montre dans son dossier.
- Avec une couleur de fond choisie, les coches, menus et textes de couleur restent lisibles, quel que soit le thème de ton ordinateur.
- Un message non envoyé ne fait plus abandonner la mise à jour automatique : elle réessaie plus tard et dit ce qu'elle attend.
- Un fichier trop lourd (plus de 50 Mo) est refusé dès que tu l'ajoutes, et l'app te dit quoi faire à la place.
- Sur Mac, la mémoire affichée ne compte plus comme occupée celle que le système rend à la demande.
- Réglages, règle « données clients » : désactivée sur une nouvelle installation, et OpenAI doit être connecté pour l'activer. La tienne ne change pas, et tu peux toujours la désactiver.
- Longues conversations : l'app travaille bien moins au repos et répond plus vite quand tu écris.
- En changeant de sujet ou de conversation, tu retrouves l'endroit où tu lisais.
- Chaque sujet garde le message que tu es en train d'y écrire, avec ses fichiers.
- Les étapes terminées se rangent sur une ligne (« 14 étapes ») : un clic les montre, une erreur reste toujours visible.
- Les longs rapports des workers montrent leurs premières lignes ; ceux qui posent une question ou signalent un problème restent entiers.
- Les rondes de contrôle tiennent sur une ligne et ne passent plus pour tes messages.
- Les sujets et le bouton Speedrun affichent maintenant le même nombre de questions en attente.
- Écrire dans un sujet n'efface plus sa question : elle reste affichée jusqu'à ce que le maître ait ta réponse.
- Alertes : l'app te prévient quand le maître te pose une question, et seulement quand il répond à un de tes messages. Un clic ouvre le bon sujet.
- Premier lancement en trois écrans : langue, fournisseurs et dossier de travail. Le reste t'attend dans Réglages. Le dossier proposé est ton vrai Bureau, quel que soit son nom.
- « Quoi de neuf » montre les cinq nouveautés les plus récentes ; « Tout voir » affiche les autres.
- Quand un programme n'a pas accès à ton compte, le message a un bouton qui ouvre la page Fournisseurs.
- Fichiers éphémères : tu peux changer de projet pendant une analyse sans que l'écran reste bloqué, et l'analyse donne aussi le poids des dossiers qu'elle n'ouvre pas.
- Fichiers éphémères : une règle comme « livraison/ » protège ce dossier où qu'il soit dans le projet, plus seulement à la racine.
- Fichiers éphémères : après un redémarrage, l'analyse ne relit que les conversations qui ont changé.
- Un worker lancé dans sa propre copie d'un projet démarre plus vite : ses dépendances sont copiées de ton dossier en une seconde, sans prendre de place, quand le disque le permet.
- Fermer un worker ne perd plus les résultats qu'il avait rangés dans « out », « build » ou un fichier log : ils vont dans les brouillons du projet.
- « Mettre à jour quand elles auront fini » ne couvre plus l'app : tu continues à travailler, et seul le bouton « Annuler » arrête l'attente.
- Réglages : les champs et les listes retrouvent leur vrai dessin.
- Connexion d'un compte : l'état est relu à chaque retour sur l'écran, et après cinq minutes d'attente l'app vérifie une dernière fois puis propose de recommencer.
- Premier lancement : sans compte connecté, le bouton « Lancer quand même » apparaît enfin sur l'écran des fournisseurs, et l'avertissement disparaît dès qu'un compte est connecté.
- Un poste laissé en Auto suit le modèle et l'effort par défaut des workers dès son prochain réveil, au lieu de garder ceux de sa création.
- Rondes automatiques : quand rien ne change dans l'équipe, elles s'espacent (40 puis 60 minutes), et aucune ne part hors ligne ; la prod reste contrôlée.
- Un worker ponctuel retiré de la liste peut être rouvert par le maître, qui lui écrit par son nom : il reprend sa conversation, sauf si son worktree a été supprimé.
- Recherche web : les fournisseurs ajoutés (dont DeepSeek par un autre service) et OpenAI par clé API répondaient de mémoire ; ils cherchent maintenant avec ton compte Claude, environ 1 à 2 centimes la recherche (maximum réglable).
- Déplacer la séparation entre les deux volets suit la souris sans à-coups.
- Après un clic sur un sujet, tu peux écrire tout de suite : le curseur est déjà dans la zone de message.
- Un worker dont le poste a un modèle ou un effort réglé monte lui aussi d'un cran quand son travail est refusé ; il reprend le réglage du poste à la mission suivante.
- L'exploration rapide du code ne s'arrête plus en route avec les modèles d'autres fournisseurs.
- Changer l'effort du maître dans les réglages ne remplace plus le modèle choisi dans sa conversation.
- Une conversation vidée avec /clear pendant un passage sur un autre compte ne réapparaît plus au retour sur son compte.
- Coûts : le maintien du cache comptait parfois une conversation entière une seconde fois. C'est corrigé, et les anciennes lignes fausses ne sont plus additionnées : tes totaux passés baissent.
- Au lancement, le maître et les longues conversations s'ouvrent beaucoup plus vite, avec bien moins de mémoire.
- Si tu redémarres ou mets à jour l'app pendant qu'un worker attend le retour de son fournisseur, il reprend son travail au lancement au lieu de rester arrêté sur une erreur.
- Si l'app s'arrête pendant une réponse du maître, il le sait au lancement suivant et vérifie où il en était avant de continuer.
- Une session qui attend le retour de son fournisseur, du réseau ou de son quota l'affiche, avec l'heure prévue (« reprise à 7:34 », « quota, rouvre à 15:00 »), au lieu de « prêt ».
- Un worker qui attend la fin d'un job n'est plus fermé pour inactivité ; s'il l'a été quand même (longue attente, app redémarrée), la fin du job le réveille avec le résultat.
- Si un autre programme ou le système arrête plusieurs sessions d'un coup, chacune le dit en une ligne, avec la cause, et toutes reprennent seules où elles en étaient.
- Une copie du dossier de données de l'app, ouverte ailleurs, n'arrête plus les sessions en cours.
- Quand un fournisseur ou la connexion tombe, l'app réessaie aussi longtemps qu'il le faut : une seule session essaie, les autres reprennent dès qu'il répond, même après des heures.
- Une panne tient en une seule ligne dans la conversation, et ton message part en premier, avant ceux des workers.
- Disque plein ou dossier de l'app protégé : tes messages partent quand même, et une carte te dit que plus rien n'est enregistré.
- Un enregistrement abîmé ne vide plus la liste des sessions : tout revient, et l'app dit ce qui a pu manquer.
- Le mode choisi à la main pour une session (« Manuel », par exemple) reste le sien après son sommeil et un redémarrage.
- Changer le compte d'un worker pendant une panne de son fournisseur le remet au travail tout de suite.

## 2026-12-24

### Ajouté

- Services : un nouveau panneau montre la charge de l'ordinateur (processeur, mémoire, carte graphique) et tout ce que les workers font tourner en fond, avec son lien, son journal et un bouton Arrêter.
- Les tâches lourdes des workers passent une à la fois et attendent qu'il reste assez de mémoire, en priorité basse. Le bouton « Lancer maintenant » du panneau Services les démarre sans attendre.
- Une tâche longue continue quand tu fermes l'app ; à la réouverture, le worker apprend comment elle a fini. Tant que l'app est ouverte, elle empêche l'ordinateur de se mettre en veille.
- Réglages › Général, « Garder le PC éveillé » : ni les écrans ni l'ordinateur ne se mettent en veille tant que l'app est ouverte, même sans tâche en cours. Désactivé par défaut.

### Modifié

- Speedrun : plus de limite au nombre de questions. Elles sont rangées par sujet, et toutes tes réponses partent d'un coup, même avec cent questions et de longues réponses.
- Une question du maître reste affichée tant que tu n'y as pas répondu. Avant, elle pouvait disparaître quand il passait à autre chose ou changeait de conversation.
- Linux : les programmes lancés par les workers ne laissent plus de gros fichiers quand ils plantent. Pour analyser un plantage : Réglages › Sessions, « Garder les fichiers de plantage des workers ».
- L'app demande moins au processeur quand plusieurs sessions travaillent, et écrit beaucoup moins sur le disque. Les mascottes bougent comme avant.
- Speedrun : une longue réponse dictée part en entier, sans être coupée. Si elle est vraiment trop longue, l'app le dit et garde ton texte.
- Un worker qui laisse du travail non commité n'est plus fermé ni endormi en silence : il reste ouvert et le maître est prévenu avec la liste des fichiers. Pour le fermer quand même, le maître doit forcer.
- Après un redémarrage, le maître apprend quels workers arrêtés ont laissé du travail non commité.
- La veille de l'ordinateur ne compte plus comme de l'inactivité : les workers ne sont plus fermés ni endormis au réveil.
- La mémoire des sujets enregistre les passations et les décisions même quand d'autres workers y écrivent en même temps.
- Serveurs de démo : une mise à jour ou un redémarrage de l'app ne les coupe plus. Ils s'arrêtent toujours quand tu fermes l'app, sauf si tu demandes d'en garder un.
- Speedrun : toutes les questions sont maintenant visibles d'un coup, dans un tableau, avec les réponses dans chaque ligne. Réponds dans l'ordre que tu veux, puis envoie tout avec un seul bouton. Au clavier : ↑ ↓ pour changer de ligne, Entrée pour aller à l'envoi puis envoyer.
- Speedrun : avant de partir, une réponse définitive est rappelée et demande une confirmation.

## 2026-12-23

### Modifié

- Speedrun refait : une seule question à la fois, en grand, avec Oui, Non ou Autre (touches O, N, A). Tu relis tes réponses à la fin et un seul bouton les envoie au maître, en un message.
- Speedrun : rien ne part avant la fin. Tes réponses sont gardées si tu quittes le mode ou si l'app se ferme.
- Quand Codex refuse une demande par sécurité, la conversation le dit clairement, et le maître apprend que le worker a été coupé au lieu de le croire fini.

## 2026-12-22

### Ajouté

- Un message en cours d'écriture est gardé quand l'app redémarre ou se met à jour (à partir de la prochaine mise à jour).
- Si l'affichage de l'app plante, il se recharge tout seul avec la conversation ouverte et le texte en cours d'écriture, sans toucher aux workers. Au troisième plantage en cinq minutes, l'app s'arrête de recharger et te le dit.
- Réglages › Équipe : « Illimité » au bout des deux listes, pour le nombre d'instances par poste et le nombre de workers actifs.

### Modifié

- Le maître reçoit toujours la dernière passation d'un sujet : le résumé qu'une note a suivi est signalé comme périmé, et le suivant lui est transmis.
- Au lancement, l'app ne touche plus au dossier isolé d'un worker actif il y a moins de 4 heures ou coupé en plein travail : il reprend là où il en était.
- La ronde automatique saute son tour quand une tâche planifiée du maître vient déjà de faire le tour des workers (moins de 15 minutes).
- Quand un worker s'endort avec des rappels programmés, le maître l'apprend : ils ne peuvent pas sonner tant qu'il dort.
- Le dossier isolé d'un worker fermé, gardé parce qu'il y restait du travail, est réexaminé à chaque lancement et supprimé quand plus rien ne peut s'y perdre.
- La conversation du maître grossit bien moins vite : l'app ne lui répète plus la mémoire d'un sujet ni toute l'équipe quand rien n'a changé.
- Linux : quand la mémoire manque, l'ordinateur arrête d'abord un programme lancé par un worker, avant l'affichage de l'app, et le reste du worker continue.
- Un fournisseur qui répond à tes agents n'est plus annoncé « non connecté » quand une simple vérification échoue.
- L'app redessine beaucoup moins : personnages, neige et texte qui s'écrit bougent au même rythme. L'ordinateur travaille moins et la conversation reste fluide pendant les longues réponses.
- La neige et les petits gestes des personnages au repos s'arrêtent après une minute sans toucher à la fenêtre, et sur batterie. Ils reprennent dès que tu bouges la souris. Les personnages au travail continuent de bouger.
- Un worker garde le sujet de sa mission en cours. Il peut aussi écrire une note dans un autre sujet qui le nomme en le précisant.
- Au démarrage, seuls les workers interrompus en plein travail récemment repartent. Le maître reçoit le bilan des reprises et des arrêts.
- La barre Linux garde les quotas à jour même quand ils ne changent pas, et DeepSeek réessaie plus vite après une coupure.
- En « Tout autoriser », plus aucune carte de permission à valider : ni pour une commande que Claude Code juge douteuse, ni pour un hook, ni pour un dossier hors de l'espace de travail. La conversation dit ce qui a été autorisé et pourquoi.
- En « Tout autoriser », l'app refuse d'office quelques commandes irréparables : supprimer le dossier personnel, le Bureau ou un dépôt entier, formater un disque, éteindre l'ordinateur.
- Les modèles s'affichent de nouveau avec leur version (Opus 5.6, Sonnet 5.6), même quand Claude Code ne donne que leur nom.
- Un sujet garde tous ses workers, au lieu des 12 derniers.
- Quand le worktree d'un worker est supprimé, son brouillon est conservé dans le dossier principal du projet.
- Une session qui change de fournisseur ne repart plus de zéro : elle reçoit sa mission, les consignes d'après, son dernier message et l'état de ses fichiers.
- Le maître voit l'état réel de chaque fournisseur, et l'heure à laquelle une limite atteinte se lève.
- Au redémarrage, les rappels programmés dont l'heure est passée pendant l'arrêt sont cités dans le bilan, avec leur texte, au lieu de disparaître.
- Un worktree qui contient des fichiers locaux absents du dossier principal (comme un `.env`) est gardé, et l'app le dit.

## 2026-12-21

### Ajouté

- Serveurs de démo : un worker lance son localhost par le hub, qui le garde en vie après sa fermeture (30 min, 2 h ou jusqu'à l'arrêt) ; le lien et un bouton Stop sont dans la barre latérale, et le maître peut les lister ou les arrêter depuis le téléphone.
- Réglages › Sessions : les durées de veille (poste, worker ponctuel, veille forcée) et le nombre de pings qui gardent le cache chaud se règlent ; le maître peut n'être gardé chaud que si vous avez écrit dans l'heure.
- Réglages › Équipe : un poste peut avoir sa propre durée avant la veille.

### Modifié

- Un commit déjà sur le dépôt distant après un rebase ou un squash, ou qu'un worker annonce comme local, n'est plus signalé « non poussé », et son dossier de travail n'est plus gardé pour rien.
- La passation d'un worker s'enregistre dans la mémoire du sujet même quand d'autres workers du sujet travaillent en même temps.
- Un worker qui finit sans rapport est d'abord relancé une fois par le hub ; le maître n'est prévenu que s'il reste silencieux.

## 2026-12-17

### Ajouté

- Réglages › Fournisseurs : la fiche Alibaba montre le vrai quota du forfait Token Plan.
- Les sessions Claude pilotent votre Chrome avec l'extension Claude in Chrome (réglable dans Réglages › Sessions).

### Modifié

- L'app ne se fige plus par moments quand plusieurs workers tournent : la sauvegarde et le suivi des dépôts se font en arrière-plan, et les dépôts sont relus moins souvent quand la fenêtre n'est pas au premier plan.

## 2026-12-16

### Modifié

- Un worker garde son modèle après un redémarrage, même si son fournisseur répond en retard ; un modèle qui n'est plus proposé l'arrête avec un message clair, sans en lancer un autre.
- Réglages : « Modèles que le maître peut choisir » ne liste plus que les modèles de Claude.
- Les workers DeepSeek réfléchissent vraiment au maximum en effort très élevé ou maximal, avec assez de place pour répondre après.

## 2026-12-15

### Ajouté

- Un bouton « Autonomie » à droite du « / » dans la zone de saisie du maître : activé, le maître reçoit tout seul une ronde de contrôle régulière pour s'occuper des workers et de la prod ; l'intervalle et le texte se règlent dans Réglages › Sessions.
- Un crayon à côté du trombone ouvre un croquis : dessine à la souris (flèches, formes, couleurs, ou par-dessus une capture collée) et l'image se joint au message.
- Le croquis reprend tout seul la capture d'écran que tu viens de copier, à sa taille réelle ; un point signale une nouvelle capture, et des boutons rechargent le presse-papiers, capturent une zone de l'écran ou repartent d'un fond blanc.
- L'AI Box enregistre tes quotas (Claude, ChatGPT, Alibaba) dans un fichier local, lisible par d'autres outils ; les réglages d'un forfait acceptent sa date de fin.
- Réglages › Général : une option, coupée par défaut, joue un son doux quand une session attend ton autorisation ou que le maître répond, et peut aussi afficher une notification.
- Réglages › Sessions : une option, coupée par défaut, laisse les workers lire et écrire les pages Notion, et plus seulement le maître.

### Modifié

- L'équipe peut maintenant compter jusqu'à 100 postes au lieu de 12.
- L'estimation du quota Alibaba compte les tokens en cache au prix réduit que le forfait leur applique, et se cale dès deux relevés de la console, même proches.

## 2026-12-14

### Modifié

- Quand la connexion à ChatGPT a expiré, OpenAI apparaît « non connecté » avec un bouton pour se reconnecter, au lieu d'une erreur sans issue.

## 2026-12-12

### Ajouté

- Une croix à droite du compteur « Terminés » efface d'un coup toutes les sessions terminées, après confirmation.

## 2026-12-09

### Ajouté

- Depuis ton téléphone, demande au maître d'accepter ou de refuser une demande en attente d'un worker : l'app Claude te fait confirmer chaque réponse, et la demande disparaît aussi sur l'ordinateur.
- En décembre, quelques flocons tombent en haut de la fenêtre, la neige se pose sur la zone de saisie du maître et un bonhomme de neige garde le bas des sujets. Réglages › Général › Décor de saison pour l'enlever.

### Modifié

- Les boutons en haut de la fenêtre (Speedrun, Réglages…) répondent de nouveau au clic pendant la neige de décembre.
- Le bouton « À distance » reste dans la barre du message : gris quand le contrôle à distance est coupé, bleu quand il est actif ; un clic l'allume ou l'éteint.
- Le contrôle à distance n'est plus activé par défaut : pour garder le maître joignable depuis le téléphone, Réglages › Sessions.
- La neige de décembre tombe par courtes averses, de temps en temps, pour ne presque rien coûter à l'ordinateur.
- La neige de décembre ne tombe plus par averses mais sans interruption, en coûtant peu à l'ordinateur ; elle se fige quand la fenêtre n'est pas au premier plan.

## 2026-12-06

### Ajouté

- Quand un modèle lit une image, tu la vois en vignette dans l'étape au lieu de « [image] » ; un clic (ou Entrée) l'ouvre en grand.
- Mode Speedrun : un bouton à gauche de l'en-tête du maître ne garde que les décisions à prendre, tranchées au clavier (O oui, N non, L plus tard, R répondre).
- Speedrun : réponds à une carte à la voix. V ouvre la réponse micro allumé (maintiens V pour parler), tes mots restent modifiables, Entrée envoie, Échap annule. Sur une carte à choix, une option peut partir avec ton texte.
- Skills : en dépliant un plugin, choisis qui l'a (le maître, des postes, les ponctuels, un worker) et pour qui un de ses skills est actif d'office, sans le taper ; les sessions ouvertes suivent dès leur prochain message.
- Un clic sur le chemin d'un script ou d'un programme dans un message ouvre une petite fenêtre : son contenu, et le choix de l'exécuter, d'ouvrir son dossier, de le lire dans l'éditeur ou de copier son chemin.
- Le maître reste joignable depuis l'app Claude sur ton téléphone, même après un redémarrage (Réglages › Sessions).
- Un maître arrêté par erreur redémarre tout seul avec sa conversation.
- Demande « état » au maître : un résumé court de l'équipe, lisible sur un téléphone.

### Modifié

- Un worker OpenAI dont la conversation a disparu repart dans une nouvelle, avec les consignes de son poste, sa note de passation et le message en attente, au lieu de s'arrêter en erreur à chaque relance.
- Un double-clic sur un lien ne l'ouvre plus deux fois.
- Sous Linux, chaque session a sa propre limite de mémoire : un worker qui en prend trop est freiné, puis arrêté seul, sans faire tomber l'app ni les autres workers.
- Les scripts qu'un worker laisse tourner seuls comptent comme du travail en cours : une mise à jour automatique attend leur fin, et fermer l'app demande confirmation.

## 2026-12-01

### Modifié

- Une mise à jour dont un programme nécessaire n'est pas encore installé s'installe maintenant correctement : l'app le détecte et installe ce qui manque au lieu de rester sur l'ancienne version.
- Les workers consomment nettement moins de tokens : leur contexte se compacte à 300k (au lieu de 1M), et après une vraie mission ils repartent sur une conversation neuve avec leur note de passation — comme les permanents. Ta propre conversation et le maître gardent leur fenêtre entière.
- La mémoire d'un sujet n'est plus renvoyée à chaque message : une fois par conversation, puis seulement ce qui a changé.
- Un worker qu'aucun message n'a visité depuis 4 h s'endort même s'il reste une tâche de fond oubliée ou un contrôle à distance actif ; un message le réveille.
- Les petits appels internes sur deepseek et glm ne reviennent plus vides : leur budget de réponse laisse maintenant de la place au raisonnement.
- Un fournisseur ajouté n'est plus annoncé « non connecté » sur un simple incident réseau : sa connexion est revérifiée, et tant que son compte est bien configuré, lancer ou déplacer un worker dessus reste possible.

### Ajouté

- Pour un forfait dont l'app ne peut pas lire le quota (Token Plan d'Alibaba) : colle le pourcentage affiché dans sa console (Réglages › Fournisseurs › Quota du forfait), et la jauge « Mois » l'affiche avec sa date, les tokens consommés depuis et le jour de remise à zéro. Un clic ouvre la console pour le chiffre exact ; l'app ne calcule jamais de pourcentage elle-même.

### Ajouté

- Avec un compte Qwen (Alibaba Cloud), la barre du bas affiche « Mois » : les tokens et les tours réellement consommés ce mois-ci, lus dans le journal de l'app. Le détail au survol précise les tokens de cache et renvoie à la console du fournisseur pour le quota exact du forfait — l'app n'invente aucun pourcentage.
- Réglages › Fournisseurs : un fournisseur ajouté peut avoir un « modèle léger » — les petits appels internes et les sous-agents tournent dessus (par exemple un modèle rapide et économique), pendant que la conversation garde le modèle principal.

## 2026-11-29

### Modifié

- Les sous-agents listés sous la carte d'un worker sont plus lisibles : celui qui travaille s'éclaire d'une lueur bleue, un échec se repère d'un coup d'œil et le nombre de terminés tient dans un petit badge.

## 2026-11-25

### Ajouté

- `/remote-control` (ou `/rc`) dans une conversation Claude : après confirmation, elle se pilote aussi depuis claude.ai ou l'app Claude sur votre téléphone. Le lien, son QR code et l'état de la connexion s'affichent, avec un bouton Arrêter ; un témoin « À distance » reste visible tant que c'est actif.

## 2026-11-24

### Ajouté

- Réglages › Espace de travail : « Autoriser tous les dossiers sans confirmation » laisse le maître faire travailler ses workers dans n'importe quel dossier de l'ordinateur, sans vous demander votre accord à chaque fois.

### Modifié

- L'app consomme beaucoup moins de batterie : quand sa fenêtre n'est pas au premier plan, les mascottes s'arrêtent de bouger et les réponses en cours s'affichent une fois par seconde ; sur batterie, les mascottes bougent moins vite.

### Supprimé

- Le serveur distant et le bouton « Je m'absente » sont retirés, avec leur page des Réglages : vos workers tournent uniquement sur votre ordinateur, et l'app ne se connecte plus à aucun serveur pour eux.

## 2026-11-22

### Ajouté

- Modèles favoris : dans Réglages › Fournisseurs, marquez d'une étoile les modèles que vous utilisez, chez chaque fournisseur. Dans une conversation, l'onglet ★ du menu de modèle (ou Ctrl+Shift+M) les réunit, rangés par fournisseur : tapez quelques lettres, Entrée, et la conversation passe sur ce modèle, même chez un autre fournisseur, sans rien perdre.
- Le maître connaît vos modèles favoris et peut lancer un worker sur l'un d'eux.

### Modifié

- La liste des modèles d'un fournisseur ajouté (Venice…) reste en mémoire : elle s'affiche tout de suite dans ses réglages, avec un champ pour chercher quand elle est longue.
- Le menu de modèle s'élargit pour montrer tous vos fournisseurs, même quand vous en avez ajouté.
- Sous Linux, vos clés et jetons s'enregistrent dans le trousseau du système sur tous les bureaux (Hyprland, Sway…) ; sans trousseau, l'app le dit et n'enregistre rien.
- Sous Linux, « Se connecter » ouvre votre terminal habituel (kitty, foot, alacritty…).
- Sous Linux, fermer une session ou quitter l'app arrête aussi ce qu'elle avait lancé (serveurs, commandes en arrière-plan), comme sous Windows.
- Sous Linux, la fenêtre garde les boutons de votre bureau (réduire, agrandir, fermer) : plus de bouton fermer en double.

## 2026-11-21

### Ajouté

- Vidéos à partir de vos images : joignez-en une ou plusieurs à votre message avec votre demande, le modèle vidéo s'en sert dans l'ordre où vous les avez jointes (citez-les « @Image1 », « @Image2 »… dans votre demande). Une vidéo que vous donnez peut aussi être retravaillée.
- Les images et les vidéos dont parlent les messages s'affichent dans la conversation : la vidéo se lit sur place (pause, avance, plein écran, son), « Télécharger » en enregistre une copie où vous voulez et « Ouvrir le dossier » montre le fichier. Une image ou une vidéo d'un site web ne se charge que si vous cliquez sur « Afficher ici ».
- Coût API, en bas à droite : choisissez en haut « Total » ou un fournisseur (Anthropic, Venice, OpenAI…) pour voir ce que vous avez dépensé chez chacun, calculé à ses propres prix. Les vidéos générées y sont comptées, et un modèle dont le prix n'est pas connu montre ses tokens avec « prix inconnu » au lieu de 0 $.
- « Nouvelle conversation », sous la carte du maître (Ctrl+N) : parlez vous-même à un de vos modèles, dans le dossier de votre choix, sans passer par le maître. Elle s'endort quand elle ne sert plus et reprend avec toute sa conversation à votre message suivant.
- Génération de vidéos avec un fournisseur ajouté (Venice) : ses modèles vidéo sont trouvés tout seuls et listés dans Réglages › Comptes, sous « Vidéo », où vous pouvez aussi en ajouter un à la main. Demandez une vidéo au maître ou à un worker : il annonce le prix, la génère et vous donne un lien pour l'ouvrir ; elle est enregistrée dans votre dossier Vidéos › AI-Box. Ces modèles ne sont jamais proposés pour faire tourner une session.

### Modifié

- Dans les Réglages, la section « Comptes » s'appelle désormais « Fournisseurs ».
- Le panneau « Coût API » est plus compact : fournisseur et période dans un seul en-tête, une ligne par élément, et les longues listes repliées derrière « de plus ».
- Un changement de réseau (Wi-Fi qui tombe, passage au partage de connexion du téléphone, sortie de veille) ne laisse plus une session en panne : le tour coupé est repris tout seul en quelques secondes, dès que le réseau revient.

## 2026-11-20

### Ajouté

- Réglages › Énergie : le PC reste éveillé pendant que des workers travaillent, et peut continuer capot fermé ; une garde batterie le met en veille prolongée avant qu'il ne s'éteigne (avec une notification), et vos réglages d'alimentation reviennent à la fin. La barre d'état indique quand le PC est tenu éveillé.

### Supprimé

- Réglages › Énergie et son indicateur dans la barre d'état : le PC reste de nouveau simplement éveillé pendant que des workers travaillent, comme avant.

## 2026-11-18

### Ajouté

- Quand une livraison échoue, le maître la renvoie au worker et le hub le fait monter d'un cran tout seul : l'effort d'abord, puis le modèle, jusqu'à Fable. Le panneau des coûts compte ces relances après un échec.
- Quand le fournisseur coupe un tour (surcharge, panne passagère), la session le reprend toute seule un peu plus tard, jusqu'à trois fois, au lieu de rester arrêtée en plein travail.
- Les workers ont un outil d'exploration du code : un assistant rapide (Haiku) cherche et lit à leur place et leur répond en quelques lignes, ce qui allège leurs conversations. Son coût compte dans le panneau des coûts.

### Modifié

- Le maître délègue sur les modèles les plus puissants : tout ce qui écrit du code ou des fichiers part au moins en Opus, les gros chantiers en Fable, les recherches et les tests en Sonnet, les petits relevés en Haiku.
- Les renforts d'un poste suivent ce choix, même quand le poste a un modèle fixé.
- En mode « Tout autoriser », une commande en plusieurs parties passe aussi sans carte quand seule une règle de confirmation du projet l'arrêtait. Si l'une de ses parties déclenche un contrôle de sécurité, la carte reste.
- Quand l'un de tes hooks demande une confirmation, la carte s'affiche même en « Tout autoriser » : jusqu'ici, une règle de confirmation du projet sur la même commande la faisait passer sans te demander.
- Sous Windows, ce qu'un worker a lancé (serveur de dev, navigateur de test, calcul sur la carte graphique) s'arrête avec lui, et plus rien ne reste en marche après la fermeture de l'app.
- Une conversation au repos garde son cache plusieurs heures : le premier message après une longue pause coûte bien moins cher. Ces relances discrètes comptent dans le panneau des coûts.
- Les workers ne chargent plus Playwright : ils pilotent un navigateur en ligne de commande quand il le faut, ce qui allège chacun d'eux en mémoire et en tokens.

## 2026-11-17

### Ajouté

- Un avis prévient quand un hook de tes réglages Claude Code échoue sans cesse : jusqu'ici ces échecs ralentissaient les sessions sans que rien ne le dise.
- Le panneau des coûts montre les missions de la période : le worker, son modèle et qui l'a choisi, les relances, les erreurs et le temps de travail.
- Quand un worker annonce un commit poussé, le hub vérifie qu'il est bien sur le dépôt distant et prévient le maître sinon.

### Modifié

- En mode « Tout autoriser », une commande en plusieurs parties (une boucle de déploiements, par exemple) passe elle aussi quand seule une règle de confirmation du projet l'arrêtait.
- Les conversations ne repartent plus à neuf au changement de sujet ni après une heure de pause : le maître et les workers ponctuels ne repartent à neuf qu'à 90 % de leur contexte.
- Les sessions Fable gardent toute leur fenêtre de contexte (1M) : elles ne se compactent plus vers 170 K.
- Le maître confie les analyses et les rapports à des modèles plus économes, et range ses réponses par sujet sans requête de plus.
- Les workers démarrent plus légers : une liste de skills plus courte, et sans MasterTools, qu'ils n'utilisaient pas.
- La liste des workers que lit le maître tient en une ligne par worker ; le détail reste disponible sur demande.
- La mémoire des sujets fonctionne pour les workers : chacun sait à quel sujet il travaille, et ses notes ne sont plus refusées à tort.
- /clear n'est plus refusé à tort quand plusieurs messages sont arrivés pendant un tour. Si la session travaille vraiment, il dit ce qu'elle fait encore et propose « Effacer quand même ».
- En mode « Tout autoriser », les workers ne t'arrêtent plus pour une action qu'une règle d'un projet demande de confirmer (un déploiement, par exemple) : elle passe, et une ligne le signale dans la conversation.

## 2026-11-16

### Modifié

- Les sessions tournent maintenant sur le Claude Code installé sur l'ordinateur quand il est plus récent que celui fourni avec l'app : un nouveau modèle est reconnu tout de suite, avec sa vraie fenêtre de contexte.
- La jauge « ctx » utilise la vraie fenêtre de contexte du modèle qui tourne, telle que l'outil la déclare : plus de pourcentage faux sur les modèles à grande fenêtre. Elle s'affiche avec un « ~ » quand le modèle passe par un autre fournisseur et que la fenêtre n'est qu'une estimation.
- Le bouton « Éphémères » s'appelle maintenant « Fichiers éphémères », et son écran est plus lisible : un récapitulatif sobre par catégorie, une liste aux colonnes alignées (dossier, origine, nombre, taille).

## 2026-11-15

### Ajouté

- Chaque worker range désormais ses captures, rendus d'essai et autres fichiers jetables dans son propre dossier de brouillon, à part des livrables.
- Le bouton « Éphémères » montre, projet par projet, les fichiers jetables laissés par les agents, et les envoie à la corbeille en un clic : seuls les plus sûrs sont cochés d'avance, et les livrables ne sont jamais proposés.
- Au survol de « signal il y a … » d'un worker, un bouton « Analyser » lance un court diagnostic qui explique pourquoi il ne donne plus de signal (tâche longue, validation en attente, process bloqué…) : le verdict s'affiche sous le worker, le détail se déplie, et le maître le reçoit aussi.

## 2026-11-13

### Ajouté

- Sur les abonnements Max et Ultra, la barre du bas affiche aussi l'utilisation hebdomadaire de Fable, avec son heure de réinitialisation.

### Modifié

- Les boutons « Redémarrer » indiquent combien de sessions au travail seront interrompues et redémarrent sans redemander ; la boîte de confirmation à la fermeture s’appelle désormais « AI Box ».
- Sur l'abonnement Ultra, la barre du bas n'affiche plus l'utilisation sur 5 heures : seules les limites hebdomadaires restent.
- La barre du bas n'affiche plus que les limites qui s'appliquent à ton compte et dont la valeur est connue : plus de « inconnu », plus de 5 heures sur un compte qui n'en a pas, et Fable seulement sur les comptes Claude concernés.

## 2026-11-12

### Ajouté

- Un clic sur « Mise à jour disponible » ouvre une fenêtre avec la nouvelle version et ses nouveautés : tu peux mettre à jour tout de suite, ou plus tard.
- Dictée vocale sur Windows : choisis un service de transcription (Groq, OpenAI, xAI ou une autre adresse compatible) et colle sa clé dans Réglages › Comptes › Modèle de dictée ; le bouton micro apparaît alors dans le champ du message.

### Modifié

- La fenêtre de mise à jour indique combien de sessions au travail seront interrompues, et le redémarrage ne redemande plus de confirmation.
- L'assistant du premier lancement suit l'ordre des réglages actuels : comptes, puis sessions, dossiers, GitHub et repos ; le maître démarre sur un fournisseur connecté.
- Les réglages de la dictée vocale sont passés dans Réglages › Comptes ; sur Mac, tu peux garder le modèle d’Apple ou passer par un service en ligne.

## 2026-11-10

### Modifié

- Les sessions reprennent plus sûrement leurs messages et leurs dossiers, et signalent les réglages de permissions refusés.

### Ajouté

- Serveur distant : « propriétaire/* » dans la liste des repos y met tous tes repos d’un compte, et chaque dossier du PC retrouve son repo sur le serveur, même sous un autre nom.
- Serveur distant (expérimental, désactivé par défaut) : un serveur à toi, loué chez un hébergeur, où tes workers continuent leur mission pendant que ton PC est éteint. Il est fait pour tes repos personnels.
- Serveur distant : il s’installe depuis Réglages › Serveur distant › Installer, étape par étape (louer le serveur, coller la clé, se connecter, connecter Claude, donner accès à GitHub), chaque étape cochée ou avec son erreur en clair ; « Copier le prompt d’installation » permet de le faire avec ton IA.
- Serveur distant : « Je m’absente » réveille le serveur si besoin, y copie ta configuration, fait enregistrer leur travail aux workers et les y envoie, puis te dit quand tu peux éteindre le PC.
- Serveur distant : PC éteint, les workers continuent : ils codent, testent, envoient leur travail sur GitHub et écrivent au maître ; ces messages l’attendent sur le serveur et ton téléphone peut te prévenir.
- Serveur distant : « Je suis de retour » rallume le serveur s’il dort, transmet au maître ce qui a été écrit pendant ton absence, met tes dossiers à jour, puis ramène les workers ici ou les laisse finir là-bas, au choix.
- Serveur distant : ce qui pilote ton PC (Blender, Unity, le navigateur que tu vois) n’y part pas : ces workers attendent ton retour. Le maître reste sur ton PC, donc rien de nouveau ne démarre pendant ton absence.
- Serveur distant : si le serveur redémarre pendant le travail d’un worker, sa mission est marquée interrompue, ton téléphone est prévenu, et « Reprendre » la relance à ton retour.
- Serveur distant : un même serveur ne fait tourner qu’un seul accès GitHub à la fois (tes repos, ou une organisation), car ses workers peuvent voir les accès les uns des autres.
- Serveur distant : environ 3 € par mois s’il se met en veille quand il ne sert pas (il peut s’éteindre tout seul, PC éteint), jusqu’à 20 € s’il reste allumé ; le réveiller prend environ 10 minutes.

## 2026-11-09

### Ajouté

- Serveur distant, expérimental et désactivé par défaut : tes workers y continuent pendant ton absence, avec « Je m’absente » et « Je suis de retour » ; il se configure depuis la palette de commandes (Serveur distant).
- Serveur distant : tes skills, plugins, consignes et mémoires y sont copiés pour que ses workers travaillent comme ici, sans ce qui relève de l’entreprise ou de ce PC (bouton « Synchroniser l’environnement », et à chaque absence).
- Serveur distant : ses workers n’utilisent que ton jeton GitHub fine-grained enregistré pour lui ; sans ce jeton, ils ne partent pas et l’app te dit pourquoi.
- Les fichiers et dossiers liés dans les réponses finales s’ouvrent localement, avec un contrôle du périmètre et un message s’ils sont indisponibles.
- Chaque sujet peut garder une mémoire courte pour reprendre le travail sans emporter toute la conversation.
- Un forum d’idées, ouvert par le bouton « Idées » : chacun peut proposer une idée, dire ce qu’il aime ou non, signaler un problème et soutenir les messages des autres d’un +1 ; les brouillons sont gardés sur l’ordinateur.

### Modifié

- Plus de message d’erreur au réveil de l’ordinateur quand un agent OpenAI ou Gemini ne peut pas démarrer.
- Les mascottes animées demandent nettement moins au processeur, surtout quand l’AI Box est en arrière-plan.
- Sous Windows, quand un worker s’arrête, les serveurs, navigateurs de test et outils qu’il avait lancés en arrière-plan s’arrêtent avec lui au lieu de continuer à tourner.

## 2026-11-06

### Ajouté

- Un sous-agent lancé en arrière-plan montre maintenant son activité en direct, et la fenêtre « Activité » se met à jour toute seule en défilant vers le bas ; après un redémarrage, ceux qui travaillent encore réapparaissent.
- Les sous-agents lancés par un worker ou par le maître apparaissent sous sa carte et dans sa conversation, avec leur état et leur dernière action ; un clic montre tout ce qu’ils ont fait.

### Modifié

- Une session dont le dossier a été supprimé ou déplacé le dit clairement, au lieu d'accuser le programme ou le compte.

## 2026-11-05

### Modifié

- Les tâches en arrière-plan s’affichent une par ligne avec un petit résumé ; pour un serveur local, un lien « localhost:8822 » l’ouvre dans le navigateur.
- Quand seules des tâches tournent en arrière-plan, l’animation s’arrête : elles s’affichent en liste fixe sous « En arrière-plan », et l’animation reste réservée à un tour en cours.

## 2026-11-04

### Ajouté

- Une règle « Données clients » tient les données de tes clients loin de Claude : seuls les workers OpenAI les lisent, et ils les anonymisent avant de les transmettre. Elle se voit et se désactive dans Réglages › Sessions.

## 2026-11-03

### Modifié

- L’icône macOS est plus discrète dans le Dock et le Finder, avec des marges mieux équilibrées.
- Les fichiers joints sont conservés dans une copie locale durable ; un plafond de stockage empêche leur accumulation excessive.
- Les coûts Codex et Gemini sont estimés aux tarifs API connus, et Gemini retrouve ses commandes et les consignes à la reprise.
- Le champ de clé API reçoit bien le curseur quand tu choisis ce mode de connexion.
- Les réglages des fournisseurs retrouvent leur fonctionnement précédent.
- Un compte Gemini que Google refuse n’apparaît plus « connecté » : Réglages › Comptes le dit et propose d’utiliser une clé API Gemini à la place.
- Claude reste affiché déconnecté même si ses réglages contiennent une clé API.
- Les postes Claude retrouvent des modèles compatibles par défaut.
- La déconnexion de Claude affiche son état réel et permet de réessayer en cas d’échec.
- La déconnexion de Claude Code retire bien son état connecté, même si le terminal fournit une clé API.
- Les modèles proposés au maître suivent les fournisseurs connectés.

### Ajouté

- Ajoute les consignes d’un fichier Markdown ou texte aux instructions du maître ou d’un poste depuis les réglages.
- Range les postes de l’Équipe dans des dossiers : bouton + à côté de « Équipe », glisser-déposer pour y mettre un poste ou réordonner, clic droit pour renommer, supprimer ou déplacer.
- Joins n’importe quel fichier à un message (PDF, Word, Excel, ZIP, audio, vidéo, photos HEIC…) avec le trombone, en le glissant ou en le collant : la session l’ouvre et le lit.

## 2026-10-30

### Ajouté

- La dictée vocale (bouton micro) est de retour dans le composeur.
- La ligne « Cogitation… » montre si la session vit vraiment : pastille de couleur, tokens reçus, outil en cours, tentatives et limites.

### Modifié

- Un fournisseur ajouté qui fait tourner DeepSeek affiche maintenant la mascotte DeepSeek.
- Le bouton micro n'apparaît plus sur les ordinateurs où la dictée vocale n'existe pas.
- Pendant une dictée, Entrée termine la dictée au lieu d'envoyer un texte incomplet : le texte attend dans le composeur.
- « Semble bloqué » ne s'affiche plus pour un modèle qui réfléchit sans donner de nouvelles (Codex, Gemini, serveurs compatibles) : la ligne dit seulement depuis quand rien n'est arrivé.
- La ligne d'activité reste exacte quand un sous-agent est arrêté par une limite, et après un changement de compte.

## 2026-10-29

### Modifié

- Les workers travaillent par défaut en effort moyen, et en Sonnet pour l'analyse et les rapports, pour économiser du quota.

## 2026-10-28

### Ajouté

- Couleur de fond de l'app au choix, dans Réglages › Général.
- Flèche ↑ / ↓ dans la zone de saisie : retrouver les messages déjà envoyés, comme dans un terminal.
- Les nouveautés s'affichent au lancement après une mise à jour.
- Fournisseurs compatibles OpenAI personnalisés, dans Réglages › Comptes.
- Les workers se regroupent sous un chef d'équipe qui rend compte au maître.
- Connexion en un clic à un serveur MCP depuis le panneau MCP.
- Les postes de l'équipe peuvent tourner sur n'importe quel fournisseur connecté.

### Modifié

- La barre d'état montre le coût API du jour, remis à zéro à minuit ; au clic, le détail se lit par repo.
- Le compteur d'usage de la barre d'état suit le bon compte, se met à jour tout seul et affiche « inconnu » plutôt qu'un faux 0 %.
- Nouvelle mascotte 3D pour DeepSeek.
- Les commandes propres au terminal ouvrent le panneau de l'app qui les remplace.
- La mise à jour en un clic des CLI fonctionne sous Windows.

### Supprimé

- Le coût par session sur les cartes et dans la zone de saisie.
