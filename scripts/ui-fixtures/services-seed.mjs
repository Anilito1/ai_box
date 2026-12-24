// The Services panel with something in it (scripts/test-instance.mjs --services): the registry src/main/services.ts reads
// at start, written before the app opens. Its agents are stand-ins, which start nothing: the queue does. Within seconds
// a server and a long job run (small real programs, written in the sandbox), a job waits behind each ("Start now" starts
// it for real), and three are over, with their logs. All of it ends with the test instance.
//   node scripts/ui-fixtures/services-seed.mjs <data folder> <sandbox folder>
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [data, sandbox] = process.argv.slice(2);
if (!data || !sandbox) {
  console.error('usage: services-seed.mjs <data folder> <sandbox folder>');
  process.exit(1);
}
const dir = join(data, 'services');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
mkdirSync(sandbox, { recursive: true });

const serverFile = join(sandbox, 'demo-server.mjs');
const jobFile = join(sandbox, 'demo-job.mjs');
writeFileSync(serverFile, `import { createServer } from 'node:http';
createServer((q, r) => (console.log(q.method, q.url), r.setHeader('content-type', 'text/html; charset=utf-8'), r.end('<h1>Serveur de démo</h1>')))
  .listen(Number(process.env.PORT), () => console.log('listening on', process.env.PORT));
`);
writeFileSync(jobFile, `let n = 0;
const step = () => {
  console.log(\`fichier \${++n} sur 600\`);
  if (n === 600) process.exit(0);
};
step();
setInterval(step, 2000);
`);

const MIN = 60_000;
const now = Date.now();
const service = (id, name, owner, over) => ({
  id, name, owner, command: `node "${jobFile}"`, cwd: sandbox, kind: 'job', heavy: null, long: false, low: false, threads: null, needRamGb: null, needVramGb: null,
  port: null, url: null, keep: false, pid: null, createdAt: now, startedAt: null, endsAt: null, state: 'queued', life: null, ...over,
});
const over = (ago, code, why = 'exited') => ({ state: 'ended', createdAt: now - ago - 12 * MIN, startedAt: now - ago - 12 * MIN, end: { why, code, at: now - ago } });
const behind = (kind, detail) => ({ why: `${kind}-lock`, detail });
const services = [
  service('demo0001', 'apercu-site', 'hub-front', { command: `node "${serverFile}"`, kind: 'server', heavy: 'gpu', low: true, port: 47350, url: 'http://localhost:47350', life: '2h' }),
  service('demo0002', 'scan-photos', 'hub-back', { heavy: 'cpu', low: true, long: true }),
  service('demo0003', 'test-modele', 'hub-back', { heavy: 'gpu', low: true, needRamGb: 2, needVramGb: 2, waiting: behind('gpu', 'apercu-site (hub-front)') }),
  service('demo0004', 'index-documents', 'hub-front', { heavy: 'cpu', low: true, waiting: behind('cpu', 'scan-photos (hub-back)') }),
  service('demo0005', 'export-video', 'hub-back', over(9 * MIN, 0)),
  service('demo0006', 'mesure-modele', 'hub-back', { heavy: 'gpu', low: true, ...over(47 * MIN, 1) }),
  service('demo0007', 'maquette', 'hub-front', { kind: 'server', port: 47351, url: 'http://localhost:47351', life: '30m', ...over(95 * MIN, null, 'expired') }),
];
const logs = {
  demo0005: ['lecture de 214 images', 'encodage : 100 %', 'écrit : sortie/export.mp4'],
  demo0006: ['chargement du modèle…', 'mémoire de la carte pleine : 7,9 Go sur 8', 'arrêt'],
  demo0007: ['listening on 47351', 'GET /'],
};
for (const [id, lines] of Object.entries(logs)) writeFileSync(join(dir, `${id}.log`), `${lines.join('\n')}\n`);
writeFileSync(join(dir, 'registry.json'), JSON.stringify({ version: 1, services }, null, 1));
console.log(`services: ${dir} (2 that start by themselves, 2 behind them, 3 over)`);
