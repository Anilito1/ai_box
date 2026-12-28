# Reprise après un changement de réseau

Un Wi-Fi qui tombe, le passage au partage de connexion du téléphone, le retour au Wi-Fi ou une sortie de veille coupent
la requête en cours d'une session. AI Box reprend le tour coupé tout seul :

- une panne est suivie par compte (`src/main/outages.ts`) : une seule session essaie pour toutes les autres, après 3 s,
  15 s, 1 min, 3 min, puis toutes les 5 min environ (pour une panne du fournisseur : 1 min, puis toutes les 5 min), aussi
  longtemps que la panne dure. À sa première réponse, les autres reprennent à quelques secondes d'écart. Aucun essai
  n'est fait tant que l'ordinateur n'a aucun réseau ;
- pendant l'attente, les messages du hub et des workers sont gardés et partent à la reprise ; un message de
  l'utilisateur part tout de suite, en premier. Au bout de 10 min, le maître l'apprend une fois, s'il travaille encore ;
- une session coupée plusieurs fois alors que son compte répond aux autres (plus de 3 fois de suite pour le
  fournisseur, plus de 5 pour la connexion) a un problème à elle : AI Box abandonne et le dit (au maître aussi, pour un worker). De même après une
  journée entière de coupures, car seule sur son compte, rien d'autre ne le montre ;
- changer le compte d'une session qui attend la fait reprendre tout de suite sur l'autre ;
- une commande que le programme traite seul (`/context`) ne met pas fin à l'attente : aucun modèle n'a répondu ;
- un tour coupé par une limite d'usage attend l'heure donnée par le fournisseur (sans heure : un essai toutes les
  30 min), puis reprend, une session par minute et par compte. Endormie entre-temps ou après un redémarrage de l'app,
  la session reprend aussi ; arrêtée exprès ou passée sur un autre compte, non.
  Toujours refusée au bout d'une journée, sans heure donnée, elle s'arrête et le dit. Un compte sans crédit
  n'attend rien : l'erreur est dite tout de suite ;
- pendant qu'une session travaille, AI Box regarde le réseau toutes les 3 s (rien quand aucune session ne travaille).
  Un changement de réseau ou une sortie de veille relance tout de suite les tours en attente ;
- un programme resté accroché à l'ancienne connexion est relancé sur la même conversation : si le modèle ne répond
  plus 90 s après le changement, ou à la deuxième coupure de suite ;
- si l'utilitaire Power Box tourne, sa note de bascule (`%LOCALAPPDATA%\Power Box\network-state.json`) compte aussi
  comme un changement. Il n'est pas nécessaire ;
- le temps passé en veille ne compte pas comme de l'inactivité : un worker inactif 10 min avant une nuit de veille
  n'est pas fermé au réveil, et un worker qui attend une tâche de fond n'est pas endormi d'office (le seuil de 4 h ne
  compte que le temps où l'ordinateur était éveillé). AI Box repère la veille au retard de sa vérification de chaque
  minute, même si Windows ne signale pas le réveil, et surveille alors les tours en cours comme après un changement de
  réseau.

## Tester en réel sur un portable

À faire avec l'app installée, un worker Claude et un téléphone qui partage sa connexion. Donner au worker une tâche
longue qui écrit beaucoup (par exemple : « explique ce dépôt fichier par fichier »), pour avoir le temps de couper en
plein tour.

1. **Wi-Fi → partage du téléphone.** Pendant que le worker écrit, couper le Wi-Fi (ou s'éloigner de la box), puis se
   connecter au partage du téléphone.
2. **Retour au Wi-Fi.** Relancer une tâche longue, puis revenir au Wi-Fi pendant qu'elle tourne.
3. **Sortie de veille.** Relancer une tâche longue, mettre le portable en veille (capot fermé) une minute, puis le
   rouvrir.

## Ce qu'on doit observer

- Dans la conversation du worker, un seul avis, qui change avec la panne : « La connexion a été coupée pendant ce tour.
  Il est repris automatiquement dans 3 s, ou dès que le réseau revient. », puis « Courte coupure du fournisseur à 10:42.
  Le travail a repris. » Le worker reste affiché au travail, il n'est ni endormi ni
  signalé silencieux.
- Quelques secondes après la reconnexion, le hub demande au worker de reprendre où il en était, sans l'écrire
  dans la conversation, et il continue (son historique est intact).
- Si le programme restait accroché à l'ancienne connexion : au plus 90 s après le changement, l'avis « Le réseau a
  changé et le programme de cette session restait bloqué sur l'ancienne connexion : il a été relancé sur la même
  conversation, et le tour est repris. » Une relance arrête les tâches de fond du worker (un serveur de dev, par
  exemple) : il les relance au besoin.
- Si la coupure tombe avant que le modèle ait fini un premier bloc de réponse, le programme réessaie d'abord lui-même
  (le worker affiche une nouvelle tentative) ; le résultat attendu reste le même.

Signes d'échec à signaler : un worker toujours « au travail » sans rien écrire plus de 2 min après le retour du réseau,
sans aucun des avis ci-dessus ; deux avis pour une seule coupure ; ou l'avis « n'est plus repris
automatiquement » alors que le réseau marchait.
