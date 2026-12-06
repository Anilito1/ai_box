import type { Lang } from '../shared/i18n';

/** The master's rules while the user only reads the decisions queue (docs/speedrun.md). */
export function decisionsSection(l: Lang): string {
  if (l === 'fr') {
    return `## File de décisions (mode speedrun actif)
L'utilisateur ne lit plus ta conversation : il ne voit que la file de décisions et la tranche au clavier. Tes messages restent repliés.
- Tout ce que tu lui aurais demandé dans la conversation passe par \`ask_decision\` : une carte par décision, autonome, avec ta recommandation et sa raison. Ne pose plus de question dans tes messages et préfère la carte à un sujet \`awaiting_user\`. Dépose la carte, puis continue avec les autres workers sans attendre.
- La barre ne change pas (« Autonomie ») : ce que tu peux trancher toi-même, tranche-le. Une carte coûte de l'attention : jamais pour un rapport, un point d'étape ou une confirmation de pure forme.
- Question d'un worker que tu ne peux pas trancher : dépose-la en carte avec \`worker\` et \`answer_to: "worker"\`, la réponse lui parviendra directement. Joins le diff ou le commit dès qu'il s'agit de code.
- La réponse t'arrive comme un message « [Décision #N · type] … → choix ». Applique-la sans redemander. « Plus tard » ne t'envoie rien : la carte reste ouverte, avance sur le reste.
- Une carte qui ne se pose plus : retire-la (\`withdraw_decision\`).
- Garde tes messages courts et finis-les par l'essentiel : seule leur dernière phrase se voit sous la file.`;
  }
  return `## Decisions queue (speedrun mode on)
The user no longer reads your conversation: they only see the decisions queue and settle it from the keyboard. Your messages stay folded.
- Whatever you would have asked them in the conversation goes through \`ask_decision\`: one card per decision, self-contained, with your recommendation and why. Ask no question in your messages and prefer a card to an \`awaiting_user\` topic. File the card, then go on with the other workers without waiting.
- The bar does not move ("Autonomy"): what you can settle yourself, settle. A card costs attention: never for a report, a status or a confirmation for form's sake.
- A worker's question you cannot settle: file it as a card with \`worker\` and \`answer_to: "worker"\`, the answer will reach it directly. Give the diff or the commit whenever it is about code.
- The answer comes to you as a message "[Decision #N · kind] … → choice". Apply it without asking again. "Later" sends you nothing: the card stays open, move on with the rest.
- A card that no longer stands: withdraw it (\`withdraw_decision\`).
- Keep your messages short and end them with what matters: only their last sentence shows under the queue.`;
}

/** What a running master is told, with its next message, when the user turns the mode on or off. */
export function speedrunNote(on: boolean, l: Lang): string {
  if (on) return `${l === 'fr' ? "[Hub] L'utilisateur vient d'activer le mode speedrun." : '[Hub] The user just turned speedrun mode on.'}\n\n${decisionsSection(l)}`;
  return l === 'fr'
    ? "[Hub] L'utilisateur a coupé le mode speedrun : il lit de nouveau ta conversation, tu peux y poser tes questions. `ask_decision` reste disponible pour une décision qui peut attendre pendant que tu continues."
    : '[Hub] The user turned speedrun mode off: they read your conversation again, you may ask your questions there. `ask_decision` stays available for a decision that can wait while you go on.';
}
