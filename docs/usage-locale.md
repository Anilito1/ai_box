# Usage de l'app : ce qui est compté, où, et comment le lire

AI Box compte ce qui sert dans l'app elle-même : les sections ouvertes, le temps passé dans chacune, les boutons cliqués
et quelques raccourcis. But : voir ce qui n'est (presque) jamais utilisé, pour l'améliorer ou l'enlever.

L'écran est dans Réglages › Usage : la mesure s'y active ou se coupe, s'exporte et s'efface.

## Ce qui n'est jamais compté

- Rien ne sort de l'ordinateur : ni envoi réseau, ni service, ni SDK tiers.
- Aucun contenu : ni message, ni texte saisi, ni titre de sujet, ni nom de fichier, de dossier, de repo ou de worker.
  Un élément est compté sous un nom **écrit dans le code**, jamais sous le texte qu'il affiche.
- Pas de journal : seulement des totaux par jour. On ne peut pas retrouver l'heure d'un clic, ni l'ordre de deux clics.

Trois barrières : la page ne lit d'un élément que son attribut `data-track`, sa zone, son rôle et sa classe
(`src/renderer/usageCount.ts`) ; le rendu des messages retire les attributs `data-*` et les classes qu'un agent écrirait
(`src/renderer/chat.ts`) ; le processus principal refuse tout identifiant hors des listes de `src/shared/uiUsage.ts`.

Un agent ne voit ces chiffres que si l'utilisateur les lui demande (outil `ui_usage` du maître) ou lui donne un export.
Ce qu'il lit part alors chez son fournisseur, comme le reste de la conversation.

## Où sont les données

`<données de l'app>/ui-usage/AAAA-MM-JJ.json`, un fichier par jour local, 400 jours gardés. Le dossier exact est
affiché dans Réglages › Usage. Mesure coupée : rien n'est écrit, et ce qui était compté reste jusqu'à « Tout effacer ».

```json
{
  "version": 1,
  "day": "2027-01-31",
  "launches": 1,
  "uses": { "nav.ideas": 2, "composer.send": 41, "skills:button:caps-chip": 3 },
  "views": { "master": { "opens": 1, "ms": 5400000 }, "ideas.list": { "opens": 2, "ms": 48000 } }
}
```

| Champ | Sens |
|---|---|
| `launches` | Lancements de l'app qui ont compté quelque chose ce jour-là. Une app laissée ouverte trois jours compte 1 chaque jour. |
| `uses` | Par identifiant, le nombre de clics ou d'usages au clavier. |
| `views` | Par section, le nombre d'ouvertures (`opens`) et le temps affiché en millisecondes (`ms`). |

Le temps ne compte que fenêtre au premier plan, et s'arrête environ 5 minutes après le dernier geste. Un panneau ouvert
par-dessus la conversation prend le temps à sa place ; la conversation n'est pas « ouverte » à nouveau quand il se ferme.
Le maître et un worker affichés côte à côte comptent tous les deux : la somme des sections peut dépasser le temps réel.

## Les identifiants

- `zone.action` (`ideas.vote`) : un élément nommé, par `data-track` dans la page. La liste complète est `USES`.
- `key.…` : un raccourci clavier. Envoyer avec Entrée compte `key.send`, avec le bouton `composer.send`.
- `zone:rôle` ou `zone:rôle:classe` (`skills:button:caps-chip`) : un élément que le code n'a pas nommé. Plusieurs
  boutons peuvent partager un tel identifiant, et il change si la classe change : à lire comme un indice.
- Une section est nommée par `data-view` (`VIEWS`).

Un identifiant retiré du code reste lisible dans les anciens jours. Un renommage casse la série : préférer garder le nom.

Nommer un nouvel élément : `mark(bouton, 'zone.action')` (`src/renderer/dom.ts`), ajouter l'identifiant à `USES`
(`src/shared/uiUsage.ts`) et son nom français et anglais dans `src/renderer/usageNames.ts`. Le typecheck et
`src/shared/uiUsage.test.ts` refusent un oubli, dans les deux sens.

## Lire un export

**JSON** : `format` (`ai-box-usage`), `version`, `exportedAt`, `known` et `days` (les fichiers des jours, à la suite).
`known.uses` et `known.views` donnent tous les identifiants de cette version de l'app : ce qui y figure et n'apparaît
dans aucun jour n'a **jamais** servi. C'est la liste la plus utile.

**CSV** : une ligne par jour et par identifiant, `day,kind,id,count,seconds`. `kind` vaut `launch`, `view` ou `use` ;
`seconds` n'est rempli que pour `view`. Les zéros n'y figurent pas : pour eux, prendre le JSON.

Sections jamais ouvertes, et dernière utilisation de chaque bouton, depuis un export JSON :

```js
const { known, days } = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
console.log('jamais ouvertes :', known.views.filter((id) => !days.some((d) => d.views[id])));
console.log(known.uses.map((id) => [id, days.filter((d) => d.uses[id]).at(-1)?.day ?? 'jamais']));
```

Dans le code, `usageHistory` (`src/shared/uiUsage.ts`) rend la même chose sans rien lire ni écrire : par identifiant,
le nombre d'usages par jour et la date du dernier.

## Avant de conclure

- Regarder d'abord depuis quand on compte (le premier jour de `days`) : une semaine de mesure ne dit rien d'un usage mensuel.
- Un identifiant ajouté récemment n'a pas de passé : zéro veut dire « pas depuis qu'il existe ».
- Certains boutons n'apparaissent que dans un cas précis (une mise à jour, une autorisation demandée) : zéro peut vouloir
  dire que le cas ne s'est pas présenté.
- Une même action a souvent plusieurs chemins (clic, raccourci, palette) : additionner `nav.settings`, `key.settings` et
  les ouvertures de `settings.…` avant de dire que personne ne va dans les réglages.
- Peu utilisé ne veut pas dire inutile. Un seul utilisateur est mesuré : les chiffres posent la question, lui y répond.
