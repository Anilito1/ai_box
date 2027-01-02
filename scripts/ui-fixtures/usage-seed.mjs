// A month of made-up counts for Settings > Usage, up to today: the answer of `ui-usage:report`.
//   node scripts/ui-fixtures/usage-seed.mjs <file.json>
//   npm run ui -- mock ui-usage:report @<file.json> + click .settings-button + ...
import { writeFileSync } from 'node:fs';

const [out] = process.argv.slice(2);
if (!out) {
  console.error('usage: usage-seed.mjs <file.json>');
  process.exit(1);
}
const pad = (n) => String(n).padStart(2, '0');
const today = new Date();
const days = Array.from({ length: 30 }, (_, i) => {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29 + i, 12);
  // Quiet week-ends, and no two days alike.
  const n = d.getDay() % 6 === 0 ? i % 2 : 6 + ((i * 7) % 11);
  return {
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    launches: n ? 1 : 0,
    uses: n ? { 'composer.send': n * 2, 'key.send': n * 3, 'side.worker': n, 'nav.services': Math.ceil(n / 4), 'nav.settings': 1, 'composer.model': 2, 'skills:button:caps-chip': 1, ...(i === 20 ? { 'nav.ideas': 1, 'nav.purge': 2 } : {}) } : {},
    views: n ? { master: { opens: 1, ms: n * 600_000 }, worker: { opens: n, ms: n * 240_000 }, services: { opens: Math.ceil(n / 4), ms: n * 20_000 }, 'settings.general': { opens: 1, ms: 30_000 }, ...(i === 20 ? { 'ideas.list': { opens: 1, ms: 12_000 } } : {}) } : {},
  };
}).filter((d) => d.launches);
const last = (of) => Object.fromEntries(days.flatMap((d) => Object.keys(d[of]).map((id) => [id, d.day])));
writeFileSync(out, JSON.stringify({ on: true, dir: '/home/user/.config/ai-box/ui-usage', since: days[0].day, days, last: { uses: last('uses'), views: last('views') } }));
console.log(`${days.length} days in ${out}`);
