# Gouvernance des plugins

Dans le panneau **Skills**, un plugin déplié dit à qui il sert et pour qui un de ses skills est **permanent** (actif dès
le début de la session, sans le taper). Tout se règle depuis l'app, session par session : `~/.claude` n'est jamais
modifié, et le hook « always-on » d'un plugin comme short-answers reste inerte (le hub ne crée jamais
`~/.claude/.short-answers-always`).

## Maquette

```
 Skills                                                     [ Rechercher…        ]
 ┌──────────────────────────────────────────────────────────────────────────────┐
 │ ▾ short-answers     1 skill                                            [●──] │
 │   Disponible pour   [Tous] (Maître) (Ponctuels) (Front) (Back) (fix-42)     │
 │                     Les sessions ouvertes appliquent un changement à leur    │
 │                     prochain message, les nouvelles dès leur démarrage.      │
 │   short-answers     Shape output for a reader in a hurry…                    │
 │   Permanent pour    [Maître] (Ponctuels) [Front] (Back) (fix-42)            │
 │                     ≈ 2k tokens par session, en cache                        │
 │                     ⚠ Injectent aussi des consignes au démarrage de ces      │
 │                       sessions : explanatory-output-style, superpowers. …    │
 │ ▸ brainstorm        1 skill                                            [●──] │
 └──────────────────────────────────────────────────────────────────────────────┘
   [x] = pastille enfoncée   (x) = relâchée   (Back) grisée : tourne sur Codex (infobulle)
   un worker actif a une bordure en pointillés : il disparaît avec sa session
```

- **Disponible pour** : « Tous » enfoncé = la règle d'aujourd'hui (l'interrupteur global décide). Cliquer une autre
  pastille passe en liste choisie ; aucune pastille = personne. L'interrupteur reste le maître-bouton : éteint, le
  plugin ne sert à personne et une note remplace ses choix.
- **Permanent pour** : par skill du plugin. Une cible pour qui le plugin n'est pas disponible est grisée.
- Cibles : le maître, les **postes** (par id, donc un renommage ne casse rien ; une instance suit son poste), les
  **ponctuels** (workers sans poste, et conversations ouvertes à la main), et chaque **worker actif** sans poste.
- Une cible qui tourne sur Codex ou Gemini est grisée : « ce programme ne charge pas les plugins de Claude Code ».
  Une pastille grisée mais enfoncée (règle écrite avant un changement de compte) peut toujours être relâchée.

## Modèle de réglages

Dans `config.json` du hub (pas dans `~/.claude`), écrit seulement par le processus principal :

```jsonc
"pluginRules": {
  "short-answers@short-answers": {
    "available": null,                       // null = tous ; sinon une audience
    "permanent": {                           // nom du skill (sans "plugin:") -> audience
      "short-answers": { "master": true, "oneOffs": false, "posts": ["r-ab12cd34"], "workers": [] }
    }
  },
  "brainstorm@brainstorm": {
    "available": { "master": true, "oneOffs": false, "posts": [], "workers": ["hub-fix-42"] },
    "permanent": {}
  }
}
```

Une session est dans une audience si : maître → `master` ; sinon son id est dans `workers`, ou son poste (le sien ou
celui dont elle est l'instance) est dans `posts`, ou elle n'a pas de poste et `oneOffs` est vrai.

Pour une session Claude, la résolution donne :

- `plugins` : `{ id: disponible }` pour chaque plugin installé, allumé globalement et doté d'une audience
  `available` ; un plugin sans règle n'y figure pas (les réglages de l'utilisateur décident, comme avant) ;
- `permanent` : les skills permanents pour elle, d'un plugin disponible pour elle, dont le SKILL.md existe.

Une session Codex ou Gemini ne reçoit rien.

## Mécanisme retenu

**Disponibilité : réglages de niveau « flag » du SDK.** Au lancement, l'option `settings` de `query()` porte
`enabledPlugins: { "<id>": true|false }`. Ce niveau passe devant `~/.claude/settings.json` et les réglages du dépôt
(user < project < local < flag < policy). Il éteint donc le plugin entier (skills, hooks, agents, serveurs MCP) pour
cette session seulement ; il n'allume jamais un plugin que l'interrupteur global de l'utilisateur laisse éteint.

**Permanent : injection dans les consignes de la session.** Le corps du SKILL.md (sans son en-tête YAML) est ajouté à
`systemPrompt.append`, sous un court chapeau : appliquer dès le premier message comme si l'utilisateur avait tapé la
commande, s'arrêter si l'utilisateur le coupe comme le skill le prévoit (« stop short answers »), et passer devant un style
de sortie ou une autre consigne de forme. Ni tour visible ni appel au modèle : le texte fait partie du préfixe mis en
cache, et il survit à la compaction (les consignes système ne sont jamais résumées).

**Au prochain message, comme les changements d'équipe.** Une clé par session (plugins résolus et skills permanents)
est comparée à chaque message envoyé à une session ouverte :

- disponibilité changée : `applyFlagSettings({ enabledPlugins })` puis `reloadPlugins()` sur le processus vivant.
  L'adaptateur Claude retient le message jusqu'à la fin de ce rechargement, pour que le message le voie ;
- permanents changés : le message porte un bloc du hub, « désormais permanent : <SKILL.md> » ou « n'est plus
  permanent : arrête de l'appliquer ».
- une commande (`/brainstorm`…) reçoit les bascules de plugins (elle appelle peut-être celui qu'on vient de rendre
  disponible) mais pas de texte : le bloc des permanents attend le message suivant.

Une session lancée ou relancée (réveil, reprise, changement de compte) calcule tout à neuf depuis les réglages. Une
conversation reprise à qui un skill avait été rendu permanent par message, et qui ne l'a plus, lit dans ses consignes
qu'il ne l'est plus (sinon le bloc resté dans l'historique continuerait de s'appliquer).

Code : `src/shared/pluginGovernance.ts` (modèle, résolution, élagage), `src/main/pluginGovernance.ts` (lecture des
plugins, textes, état par session), l'adaptateur Claude (`settings.enabledPlugins`, `setPlugins`), deux points
d'accroche dans `sessions.ts` (lancement, message suivant) et le panneau `src/renderer/capabilities.ts`.

## Alternatives écartées

| Piste | Pourquoi non |
|---|---|
| Écrire `enabledPlugins` dans `~/.claude/settings.json` | Global : touche aussi le terminal et toutes les sessions à la fois. |
| Créer `~/.claude/.short-answers-always` | Global, propre à un plugin, et interdit par la demande. |
| Option `plugins` (`--plugin-dir`) | Ne fait qu'ajouter un dossier ; ne peut pas retirer un plugin installé, et en chargerait un second exemplaire. |
| Option `skills` (liste blanche) | Ne masque que des skills, pas les hooks ni les serveurs MCP ; et une liste blanche cacherait tous les autres skills. |
| `settingSources: []` | Coupe tout, y compris CLAUDE.md, les hooks et les autres plugins. |
| Envoyer `/short-answers` en tête de session | Un tour visible et facturé, à refaire après chaque reprise ; impossible d'ailleurs pour un skill que seul l'utilisateur peut lancer. |
| Hook SessionStart ajouté par session | Un processus par démarrage, et le texte entre dans la conversation (répété à chaque reprise ou compaction) au lieu du préfixe en cache. |

## Cas limites

- **Plugin désinstallé** : sa règle reste dans `config.json`, inerte ; elle revient s'il est réinstallé. Un skill
  disparu d'une mise à jour du plugin n'est plus injecté.
- **Poste renommé** : rien à faire, la règle désigne le poste par son id. **Poste supprimé** : son id est ignoré, puis
  retiré au prochain enregistrement des règles.
- **Worker fermé** : son id est ignoré (pas de session), puis retiré au prochain enregistrement ; une instance ou un
  ponctuel relancé sous un autre nom n'hérite pas de la règle d'un worker précis.
- **Style de sortie global** (« explanatory ») : il peut venir d'un plugin comme
  `explanatory-output-style`, qui injecte ses consignes par un hook SessionStart. Le chapeau dit que le skill
  permanent passe devant ; le panneau liste les autres plugins à hook SessionStart encore disponibles pour ces
  sessions, pour qu'on les rende indisponibles si besoin (la gouvernance elle-même règle le conflit). Un `outputStyle`
  posé dans `settings.json` est signalé de même.
- **Coût en tokens** : le corps de short-answers fait environ 6,9 Ko, soit environ 1,7 k tokens (« ≈ 2k » dans le
  panneau). Il est écrit une fois dans le cache par session (×1,25), puis relu à environ 0,1× à chaque tour : environ
  170 tokens équivalents par tour. Au-delà de 24 Ko, un skill ne peut pas être rendu permanent : ses pastilles sont
  grisées et il n'est jamais injecté.
- **Changement en direct** : un rechargement de plugins change la liste d'outils, donc le prochain tour relit le
  préfixe une fois sans cache. Un skill devenu permanent en cours de route arrive par le message (dans l'historique)
  et rejoint les consignes système au lancement suivant.
- **Fournisseurs non Claude** : Codex et Gemini ne chargent pas les plugins de Claude Code ; leurs cibles sont grisées
  et la résolution ne leur donne rien. Un worker passé sur un tel compte par repli ne reçoit rien jusqu'à son retour.
- **Plugin éteint globalement** : personne ne l'a ; une note remplace ses choix, qui sont conservés.

## Vérifier dans l'app

Instance isolée (dossier de données temporaire ; `~/.claude` est seulement lu), avec des cibles factices dont un poste
sur Codex :

```
npm run ui -- mock plugins:governance @scripts/ui-fixtures/plugin-governance.json + reload + click ".ph-cap[title=Skills]" + click "[data-focus='p:short-answers@short-answers']" + shot <scratch>/gouvernance.png --selector .caps-card --width 1200 --height 800
```

Parcours réel (règles enregistrées dans le `config.json` temporaire) :

```
npm run ui -- click ".ph-cap[title=Skills]" + click "[data-focus='p:short-answers@short-answers']" + click "[data-focus='perm:short-answers@short-answers:short-answers:master:']" + eval "hub.pluginGovernance().then((g) => JSON.stringify(g.rules))"
```
