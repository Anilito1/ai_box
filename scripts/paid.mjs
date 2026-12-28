// The passes that run real models spend the user's plan: a mistyped option never starts one, and none starts before its
// size is said and `--paid` agrees to it.

/** What is wrong with the command line, or '': an option the script does not know would be ignored, and all of it run. */
export function unknownOptions(args, known) {
  const unknown = args.filter((a) => a.startsWith('--') && !known.includes(a.slice(2)));
  return unknown.length > 0 ? `Unknown option: ${unknown.join(' ')}. Known: ${known.map((o) => `--${o}`).join(' ')}.` : '';
}

const usd = (n) => `$${n < 10 ? n.toFixed(2) : Math.round(n)}`;

/** `each`: what a run costs on average, where it was measured; `most`: what the whole pass stops at, where it does. */
export function passSize({ runs, each = 0, most = Infinity }) {
  const about = each > 0 ? `about ${usd(Math.min(runs * each, most))}` : '';
  const limit = Number.isFinite(most) ? `${usd(most)} at most` : '';
  return `${runs} runs of real models, on the user's plan: ${[about, limit].filter(Boolean).join(', ') || 'cost unknown'}, at API prices.`;
}

const refuse = (why) => {
  console.error(`${why} Nothing was run.`);
  process.exit(2);
};

export function checkOptions(known, args = process.argv.slice(2)) {
  const why = unknownOptions(args, known);
  if (why) refuse(why);
}

export function agreed(size, args = process.argv.slice(2)) {
  console.log(passSize(size));
  if (!args.includes('--paid')) refuse('Ask the user first, then add --paid.');
}
