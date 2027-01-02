// A made-up quarter of an hour of a computer, for the curves of the Services panel: a file for
// `npm run ui -- click … + send hub:machine-history @<file>` (the panel open). The instance goes on with the real
// readings of this computer: read or capture within two seconds of `send`.
//
//   node scripts/ui-fixtures/machine-history.mjs <file>              → one card, drives, network, paging, a gap (a sleep)
//   … --bare                                                         → the cores and the RAM alone (what macOS gives)
//   … --cards 2                                                      → two cards
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--cards');
if (!file) {
  console.error('usage: machine-history.mjs <file> [--bare] [--cards N]');
  process.exit(1);
}
const bare = args.includes('--bare');
const cards = bare ? 0 : Number(args[args.indexOf('--cards') + 1]) || 1;
const [GB, MB, MBIT] = [1024 ** 3, 1024 ** 2, 1e6 / 8];
const [EVERY, COUNT, NOW] = [2_000, 451, Date.now()];

const points = [];
let ram = 0;
for (let i = 0; i < COUNT; i++) {
  // The computer slept there.
  if (i > 395 && i < 410) continue;
  const wave = (period, shift = 0) => (Math.sin((i + shift) / period) + 1) / 2;
  const busy = i > 300 && i < 380 ? 1 : 0;
  const was = ram;
  ram = (9 + 3 * wave(70) + busy * 11 * Math.min(1, (i - 300) / 12)) * GB;
  const resumed = i === 0 || i === 410;
  const io = bare || resumed;
  points.push({
    at: NOW - (COUNT - 1 - i) * EVERY,
    cpu: 0.06 + 0.1 * wave(5) + 0.06 * wave(1.7) + busy * 0.68 * wave(9, 4),
    ram,
    ramRate: resumed ? null : (ram - was) / (EVERY / 1000),
    gpus: cards ? Array.from({ length: cards }, (_, n) => ({ load: 0.03 + 0.05 * wave(3) + (busy && n === 0 ? 0.85 : 0), vram: (0.9 + (busy && n === 0 ? 5.4 : 0) + 0.2 * wave(20)) * GB })) : null,
    disk: io ? null : [(0.2 + (i % 47 === 0 ? 90 : 0) + busy * 320 * wave(6)) * MB, (0.4 + (i % 31 === 0 ? 35 : 0) + busy * 60 * wave(4)) * MB],
    net: io ? null : [(0.3 + 45 * wave(40) * wave(2)) * MBIT, (0.1 + 6 * wave(25)) * MBIT],
    paging: io ? null : [(i % 53 === 0 ? 4 : 0.02) * MB, 0],
  });
}
const names = ['NVIDIA GeForce RTX 4090', 'NVIDIA GeForce GTX 1070'];
const view = { reset: true, points, ramTotal: 31.9 * GB, cards: Array.from({ length: cards }, (_, n) => ({ name: names[n % 2], vramTotal: (n % 2 ? 8 : 24) * GB })) };
writeFileSync(file, JSON.stringify([view]));
console.log(`${file}: ${points.length} readings, ${cards} card(s)`);
