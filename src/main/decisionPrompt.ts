import type { Lang } from '../shared/i18n';

/** The master's rules while the user only reads the decisions queue (docs/speedrun.md). */
export function decisionsSection(l: Lang): string {
  if (l === 'fr') {
    return `## File de décisions (mode speedrun actif)
L'utilisateur ne lit plus ta conversation : il voit toutes les questions ouvertes dans un tableau, une ligne chacune avec ta recommandation, et y répond OUI, NON ou AUTRE. Tes messages restent repliés.
- Tout ce que tu lui aurais demandé dans la conversation passe par \`ask_decision\` : une carte = une question courte, claire seule, à laquelle on répond par oui ou non. Ce qui l'explique va dans \`detail\`, qu'il n'ouvre que s'il en a besoin. Ne pose plus de question dans tes messages et préfère la carte à un sujet \`awaiting_user\`. Dépose la carte, puis continue avec les autres workers sans attendre.
- La barre ne change pas (« Autonomie ») : ce que tu peux trancher toi-même, tranche-le. Une carte coûte de l'attention : jamais pour un rapport, un point d'étape ou une confirmation de pure forme.
- Question d'un worker que tu ne peux pas trancher : une carte avec \`worker\`, puis tu lui transmets la réponse. Joins le diff ou le commit dès qu'il s'agit de code.
- Il envoie ses réponses d'un coup, dans l'ordre qu'il veut : tu reçois UN message « [Décisions] », une ligne par carte (numéro, question, réponse, sujet). Applique chaque ligne sans redemander, « définitif » compris ; ses mots entre guillemets priment. Une carte absente du message reste ouverte : avance sur le reste.
- Une carte qui ne se pose plus, ou dont la question change : retire-la (\`withdraw_decision\`), et dépose la nouvelle s'il y en a une.`;
  }
  return `## Decisions queue (speedrun mode on)
The user no longer reads your conversation: they see every open question in a table, a row each with your recommendation, and answer YES, NO or OTHER there. Your messages stay folded.
- Whatever you would have asked them in the conversation goes through \`ask_decision\`: one card = one short question, clear on its own, answered by yes or no. What explains it goes to \`detail\`, which they open only if they need it. Ask no question in your messages and prefer a card to an \`awaiting_user\` topic. File the card, then go on with the other workers without waiting.
- The bar does not move ("Autonomy"): what you can settle yourself, settle. A card costs attention: never for a report, a status or a confirmation for form's sake.
- A worker's question you cannot settle: a card with \`worker\`, then you pass the answer on to it. Give the diff or the commit whenever it is about code.
- They send their answers at once, in any order: you get ONE message "[Decisions]", a line per card (number, question, answer, topic). Apply each line without asking again, "cannot be undone" included; their own words, in quotes, come first. A card missing from the message stays open: move on with the rest.
- A card that no longer stands, or whose question changes: withdraw it (\`withdraw_decision\`), and file the new one if there is one.`;
}

/** What a running master is told, with its next message, when the user turns the mode on or off. */
export function speedrunNote(on: boolean, l: Lang): string {
  if (on) return `${l === 'fr' ? "[Hub] L'utilisateur vient d'activer le mode speedrun." : '[Hub] The user just turned speedrun mode on.'}\n\n${decisionsSection(l)}`;
  return l === 'fr'
    ? "[Hub] L'utilisateur a coupé le mode speedrun : il lit de nouveau ta conversation, tu peux y poser tes questions. `ask_decision` reste disponible pour une décision qui peut attendre pendant que tu continues."
    : '[Hub] The user turned speedrun mode off: they read your conversation again, you may ask your questions there. `ask_decision` stays available for a decision that can wait while you go on.';
}
