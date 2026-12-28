# Fichiers liés dans les réponses finales

Les réponses restent des messages assistant ordinaires : aucune migration des conversations ni dépendance à un fournisseur.
Le problème initial était l’envoi de tous les liens Markdown à `open-external`, limité à HTTP(S).

## Utilisation

Les fichiers générés doivent être enregistrés dans le workspace de la session, par exemple dans `outputs/`,
puis liés dans la réponse finale : `[Correction](outputs/TD01-correction.md)`. Le Bureau ne doit pas servir
de destination de sortie. Un clic ouvre le fichier local ; Alt-clic le révèle dans le gestionnaire de fichiers.

## Fonctionnement

Le renderer réécrit les destinations locales en ancres internes avant assainissement du Markdown. Une réponse terminée
rend également cliquables les chemins absolus et `./…` ou `../…` en code en ligne ou texte seul. Pour un nom avec
espaces, employer `[rapport](<docs/mon rapport.pdf>)` ou un chemin en code en ligne. Les chemins relatifs des liens
Markdown partent du workspace de la conversation ; le survol et le nom accessible indiquent le chemin complet.
Les suffixes de source `:ligne`, `:ligne:colonne` et `#Lligne` sont retirés. Les blocs de code restent du code.

Un clic ouvre avec l’application par défaut ce qui n’exécute rien (dossier, document) ; Alt-clic révèle l’élément dans le
gestionnaire de fichiers. Le second clic d’un double-clic est ignoré : rien ne s’ouvre deux fois.
`session:open-file(sessionId, path, open|reveal|edit|run[, digest])` est un invoke du preload typé, enregistré via le wrapper IPC existant
qui vérifie le webContents et la page émettrice. Le renderer ne fournit jamais la racine autorisée : main la retrouve
dans l’état de la session. Chaque clic refait la validation, sans cache d’autorisation.

Main exige un chemin local, contrôle l’appartenance lexicale puis les chemins réels (racine et cible), et refuse :

- chemins hors workspace, préfixes voisins, liens symboliques sortants ;
- URL, chemins réseau UNC, lecteurs relatifs, caractères de contrôle et encodages ambigus.

Puis il classe le chemin (`classifyLocalFile`) :

- dossier ordinaire, document texte/Markdown/CSV/JSON/PDF, image raster, média courant : ouvert au clic ;
- exécutable ou script (`.cmd`, `.bat`, `.ps1`, `.exe`, `.sh`, `.vbs`, `.lnk`, `.reg`, paquet `.app`…, ou sans extension
  avec le bit d’exécution sous POSIX) : rien ne s’ouvre, main renvoie `choose` avec le chemin, les actions permises et,
  pour du texte, les 200 premières lignes (16 Kio au plus) ;
- autre type (HTML, SVG, YAML…) : `choose` aussi, « Ouvrir » le passe à l’application par défaut sur demande ;
- protégé : chemin caché, nom usuel de secret ou de clé (`.env`, `.ssh`, `id_rsa`, `*.pem`…), contenu d’un paquet, fichier
  spécial, ou exécutable ou type inconnu situé dans un dossier système (Windows, Program Files, ProgramData ; `/usr`, `/etc`…) : ni lu
  ni exécuté, seulement « Ouvrir le dossier » et « Copier le chemin ».

La fenêtre d’actions (`src/renderer/fileActions.ts`) montre le chemin complet et l’aperçu, puis propose Exécuter, Ouvrir
le dossier, Voir dans l’éditeur, Copier le chemin et Annuler (focus initial). Chaque action repasse par main, qui refait
la validation et refuse une action non permise pour ce type ; « Exécuter » n’est proposé que si un programme sait lancer le
fichier. « Exécuter » ne lance que le contenu montré : main joint à l’aperçu l’empreinte SHA-256 du fichier, tirée de la
même lecture, et la recalcule au clic ; si le fichier a changé, rien ne s’exécute et la fenêtre réaffiche son nouveau
contenu. Le programme lancé relit ensuite le fichier par son chemin (limite TOCTOU ci-dessous). Un `.bat` ou un `.cmd`
est montré octet par octet, comme `cmd` le lit, jamais décodé en UTF-16. Pendant 500 ms après l’ouverture, ses boutons et son fond ignorent les clics : le second clic d’un
double-clic sur le lien ne lance ni ne ferme rien. Un script est toujours montré en texte (un NUL y devient une marque),
et le nom et le chemin affichés rendent visibles les caractères invisibles ou bidirectionnels. L’aperçu rend visibles les caractères de contrôle, un retour
chariot isolé et les caractères invisibles ou bidirectionnels : ce qui est montré est ce qui s’exécuterait. « Exécuter »
lance le fichier depuis son propre dossier, comme un double-clic dans l’explorateur : sous Windows `cmd /c start` (un
`.ps1` passe par PowerShell, dont l’action par défaut serait de l’éditer), chaque programme nommé par son chemin complet ;
un chemin réel contenant `%` n’est pas exécuté. « Voir dans l’éditeur » ouvre le fichier dans le Bloc-notes (Windows),
`open -t` (macOS) ou une copie `.txt` en lecture seule (Linux). Seul l’aperçu d’un fichier non protégé est lu et
envoyé au renderer ; rien n’est téléversé.
Les résultats d’erreur sont des codes fixes (invalide, hors périmètre, absent, action refusée, échec d’ouverture) traduits
dans l’interface ; les exceptions et messages système ne traversent pas l’IPC.
Cette règle ne peut pas reconnaître tous les secrets dans un document ordinaire : elle évite les emplacements
sensibles usuels et n’en lit jamais le contenu. Elle n’est pas un scanner de documents.

## Vérification et limites

`src/main/localFiles.test.ts` teste les cinq catégories, révélation, disparition, erreurs système, traversées,
préfixes voisins, symlinks sortants, URL, UNC, NUL, secrets et paquets exécutables ; aucun appel shell sur les refus.
Il teste aussi le classement (dossier, document, exécutable, autre, protégé, dossiers système), les actions permises
par type, l’aperçu assaini et les commandes Exécuter / Voir dans l’éditeur par plateforme, sans rien lancer.
`src/renderer/localFiles.test.ts` lance Electron avec profil/HOME temporaires : clics sur les cinq liens, Alt-clic,
chemins avec espaces, code en ligne, chemin absolu, vrais invoke IPC et refus d’émetteur étranger.
Une correction Markdown synthétique dans un dossier `Desktop` vérifie aussi le clic et Alt-clic ; les tests main
acceptent ce même chemin absolu avec le workspace parent ou avec `Desktop` comme workspace. Le lanceur `scripts/ui-entry.cjs` désactive safeStorage avant de charger l’app : aucun accès au trousseau système
n’est nécessaire dans les tests UI (y compris le test de dictée existant et `npm run ui`). Les appels shell
sont espionnés et remplacés ; les fichiers sont des fixtures synthétiques, aucun lecteur externe n’est lancé.

La fixture visuelle est reproductible avec un dossier `/tmp/ai-box-files-fixture` qui contient `read me.md`, `image.png`,
`paper.pdf`, `video.mp4` et un dossier `samples/` :

```sh
npm run ui -- --config '{"version":2,"workspaces":["/tmp/ai-box-files-fixture"],"claudePath":"/usr/bin/false"}' scripts/ui-fixtures/generated-files.steps.json
```

Elle contrôle les cinq destinations et simule uniquement la réponse « absent » pour le clic. Ce contrôle est isolé,
indépendant du Bureau, des samples réels et de l’application installée.

Sur macOS, révéler utilise Finder ; sous Windows, Explorer ; sous Linux, le gestionnaire installé.
L’ouverture dépend des associations de fichiers et codecs de l’OS ; une erreur d’association reste affichée dans
l’interface. La validation native a été exécutée sur macOS ; Windows/Linux ne sont pas exécutés ici.
Les partages réseau sont volontairement refusés. Les noms contenant `%`, `#`, `?` ou des contrôles sont refusés.
Les artefacts exportés sur le Bureau hors workspace restent refusés : les enregistrer ou les copier dans le
workspace de la session avant de les lier. Aucun accès au Bureau n’est accordé implicitement.
La validation précède immédiatement l’appel shell, mais une application externe reçoit un chemin, pas un descripteur :
un processus local concurrent peut remplacer un fichier après validation, y compris entre l’empreinte vérifiée et le
lancement d’« Exécuter » (limite TOCTOU de l’API shell Electron).
