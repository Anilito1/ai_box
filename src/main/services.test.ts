import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GB, type MachineView, type ServiceView } from '../shared/services';
import type { TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { busyShare, MachineWatch, parseNvidiaSmi } from './machine';
import type { McpHub } from './mcpHub';
import { logLines, portAnswers, SERVICE_LIFE_MS, ServiceError, Services } from './services';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';
import { alive } from './updateExec';

// Services and jobs: real runners and real processes of this machine, in a folder of each test's own.

const node = `"${process.execPath}"`;
/** A web server on $PORT, as `npm run dev` would be: the shell starts node, which listens. */
const web = `${node} -e "require('http').createServer((q,r)=>r.end('demo')).listen(process.env.PORT)"`;
const sleeper = (ms: number) => `${node} -e "console.log('up');setTimeout(()=>{},${ms})"`;
async function until(what: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', () => ok()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}
const roomy: MachineView = { at: 0, cpu: 0.1, cores: 8, ramUsed: 4 * GB, ramTotal: 32 * GB, gpus: [{ name: 'GPU', load: 0, vramUsed: 1 * GB, vramTotal: 8 * GB }] };

function services(dir: string, extra: Partial<ConstructorParameters<typeof Services>[0]> = {}) {
  const ended: ServiceView[] = [];
  const started: ServiceView[] = [];
  const awake: boolean[] = [];
  let changes = 0;
  const s = new Services({
    dir,
    env: () => ({ ...(process.env as Record<string, string>) }),
    machine: { sample: async () => ({ ...roomy, at: Date.now() }) },
    changed: () => changes++,
    ended: (v) => ended.push(v),
    started: (v) => started.push(v),
    keepAwake: (on) => awake.push(on),
    pollMs: 100,
    ...extra,
  });
  return { s, ended, started, awake, changes: () => changes };
}
const problemOf = (start: Promise<unknown>) => start.then(() => 'started', (err: unknown) => (err instanceof ServiceError ? err.problem : `not a ServiceError: ${String(err)}`));
const folder = () => mkdtempSync(join(tmpdir(), 'hub-services-'));

test('a job runs to its end: its output in its log, its exit code kept, its owner told', async () => {
  const dir = folder();
  try {
    const { s, ended } = services(dir);
    const r = await s.start({ command: `${node} -e "console.log('one');console.error('two');setTimeout(()=>process.exit(3),1800)"`, cwd: dir, owner: 'hub-a' });
    assert.equal(r.service.kind, 'job');
    assert.equal(r.outcome, 'running');
    await until(() => ended.length === 1);
    const v = s.list()[0];
    assert.equal(v.state, 'ended');
    assert.deepEqual([v.end?.why, v.end?.code], ['exited', 3]);
    assert.deepEqual(s.logs(v.id).lines, ['one', 'two']);
    assert.deepEqual(s.logs(v.id, 10, 'TW').lines, ['two']);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a job that ends at once ends in its start: its output says why', async () => {
  const dir = folder();
  try {
    const { s, ended } = services(dir);
    const r = await s.start({ command: `${node} -e "console.log('nope');process.exit(2)"`, cwd: dir, owner: 'hub-a' });
    assert.equal(r.outcome, 'ended');
    assert.equal(r.output, 'nope');
    assert.deepEqual(ended, [], 'its start says it: no second message');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a server listens on its port; a stop ends its whole tree and frees the port', async () => {
  const dir = folder();
  try {
    const { s, ended, changes } = services(dir);
    const port = await freePort();
    const before = Date.now();
    const r = await s.start({ command: web, cwd: dir, owner: 'hub-a', port });
    assert.equal(r.outcome, 'listening');
    assert.equal(r.service.url, `http://localhost:${port}`);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'demo', 'PORT reached the command');
    assert.ok(r.service.endsAt !== null && r.service.endsAt - before >= SERVICE_LIFE_MS['2h']!, 'two hours when nothing else is asked');
    const tree = await s.tree(r.service.id);
    if (tree !== null) assert.ok(tree.length >= 2, `runner and what it started: ${tree}`);
    const v = await s.stop(String(port));
    assert.equal(v.state, 'ended');
    assert.equal(v.end?.why, 'stopped');
    await until(async () => !(await portAnswers(port)));
    await until(() => ended.length === 1);
    assert.ok(changes() >= 2, 'the windows heard of the start and of the end');
    assert.equal(await problemOf(s.stop(String(port))), 'unknown');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a port already taken is refused, by another program or by one of the hub services, and nothing is started', async () => {
  const dir = folder();
  const other = createServer();
  await new Promise<void>((ok) => other.listen(0, '127.0.0.1', () => ok()));
  const taken = (other.address() as AddressInfo).port;
  const { s } = services(dir);
  try {
    assert.equal(await problemOf(s.start({ command: web, cwd: dir, owner: 'hub-a', port: taken })), 'busy');
    assert.equal(await problemOf(s.start({ command: web, cwd: dir, owner: 'hub-a', url: `http://localhost:${taken}/app` })), 'busy', 'its port taken from the link too');
    assert.equal(await problemOf(s.start({ command: web, cwd: dir, owner: 'hub-a', port: 80 })), 'port');
    assert.equal(await problemOf(s.start({ command: web, cwd: dir, owner: 'hub-a', url: 'http://localhost/' })), 'port');
    assert.equal(await problemOf(s.start({ command: web, cwd: join(dir, 'none'), owner: 'hub-a', port: await freePort() })), 'dir');
    assert.deepEqual(s.list(), []);
    const port = await freePort();
    await s.start({ command: web, cwd: dir, owner: 'hub-a', port, life: 'stop' });
    assert.equal(s.list()[0].endsAt, null, 'until stopped');
    await assert.rejects(s.start({ command: web, cwd: dir, owner: 'hub-b', port }), (err: unknown) => err instanceof ServiceError && err.problem === 'ours' && /hub-a/.test(err.detail));
    assert.equal(s.list().length, 1);
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    await new Promise<void>((ok) => other.close(() => ok()));
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a server that ends before it listens is an error with its output, told once, and nothing runs on', async () => {
  const dir = folder();
  try {
    const { s, ended } = services(dir);
    const err = await s.start({ command: `${node} -e "console.error('no such script');process.exit(3)"`, cwd: dir, owner: 'hub-a', port: await freePort() }).catch((e: unknown) => e);
    assert.ok(err instanceof ServiceError);
    assert.deepEqual([err.problem, err.detail], ['exited', 'no such script']);
    assert.deepEqual(s.active(), []);
    assert.deepEqual(ended, [], 'the error of the start says it: no second notice');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('servers have a limit of their own: at the limit a server is refused, a job still starts', async () => {
  const dir = folder();
  const { s } = services(dir, { serversMax: 1 });
  try {
    await s.start({ command: web, cwd: dir, owner: 'hub-a', port: await freePort() });
    assert.equal(await problemOf(s.start({ command: web, cwd: dir, owner: 'hub-a', port: await freePort() })), 'full');
    assert.equal((await s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-a' })).service.kind, 'job');
    // On a busy machine it may outlast its start: it ends by itself first, not in the middle of the cleanup.
    await until(() => s.active().every((v) => v.kind === 'server'), 30_000);
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a server ends at the end of its life, the hub open or closed; one without an end stays', async () => {
  const dir = folder();
  const lives = { '30m': 4000, '2h': 60_000, stop: null };
  const first = services(dir, { lives, lifeGraceMs: 1000 });
  let last = first;
  try {
    const [short, kept, closed] = [await freePort(), await freePort(), await freePort()];
    const asked = Date.now();
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: kept, life: 'stop' });
    // Counted from the start: longer than node takes to listen, however busy this machine is now.
    lives['30m'] = Math.max(lives['30m'], 3 * (Date.now() - asked));
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: short, life: '30m' });
    // None of these servers ends by itself: the wait may be long without proving less.
    await until(() => first.ended.length === 1, 60_000);
    assert.deepEqual([first.ended[0].end?.why, first.ended[0].port], ['expired', short]);
    await until(async () => !(await portAnswers(short)));

    const r = await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: closed, life: '30m' });
    first.s.close('none');
    // The hub is closed: the runner ends it.
    await until(() => !alive(r.service.pid as number), 60_000);
    // Windows frees the port a moment after the runner has gone.
    await until(async () => !(await portAnswers(closed)));
    last = services(dir, { lives });
    await last.s.attach();
    assert.equal(last.s.list().find((v) => v.port === closed)?.end?.why, 'expired');
    assert.deepEqual(last.s.active().map((v) => v.port), [kept]);
    assert.equal(await portAnswers(kept), true);
  } finally {
    // A closed hub no longer hears its services end: its stop would fail, and hide what failed above.
    if (last === first) {
      first.s.close('none');
      last = services(dir, { lives });
      await last.s.attach();
    }
    for (const v of last.s.active()) await last.s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a test instance ends its services with it, those asked to stay too', async () => {
  const dir = folder();
  try {
    const { s } = services(dir);
    const port = await freePort();
    await s.start({ command: web, cwd: dir, owner: 'hub-a', port, life: 'stop', keep: true });
    const job = await s.start({ command: sleeper(30_000), cwd: dir, owner: 'hub-a' });
    s.close('all');
    await until(async () => !(await portAnswers(port)));
    await until(() => !alive(job.service.pid as number));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('the app closes: its demo servers end with it, the one asked to stay and the jobs go on, the queue is kept', async () => {
  const dir = folder();
  const first = services(dir);
  let last = first;
  try {
    const [demo, stays] = [await freePort(), await freePort()];
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: demo, life: 'stop' });
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: stays, life: 'stop', keep: true });
    const job = await first.s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', heavy: 'cpu', name: 'scan' });
    const waits = await first.s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', heavy: 'cpu', name: 'next-scan' });
    const queuedServer = await first.s.start({ command: web, cwd: dir, owner: 'hub-a', heavy: 'cpu', port: await freePort() });
    assert.deepEqual([waits.outcome, queuedServer.outcome], ['queued', 'queued']);
    first.s.close('servers');
    await until(async () => !(await portAnswers(demo)));
    assert.equal(await portAnswers(stays), true);
    assert.equal(alive(job.service.pid as number), true);
    await assert.rejects(first.s.start({ command: sleeper(1), cwd: dir, owner: 'hub-a' }), ServiceError, 'nothing starts any more');

    last = services(dir);
    await last.s.attach();
    // Its port closes a moment before its runner ends.
    await until(() => last.s.list().find((v) => v.port === demo)?.state === 'ended');
    const now = new Map(last.s.list().map((v) => [v.id, v]));
    assert.deepEqual(last.s.list().filter((v) => v.port === demo).map((v) => [v.state, v.end?.why]), [['ended', 'stopped']]);
    assert.equal(now.get(queuedServer.service.id)?.end?.why, 'cancelled');
    assert.deepEqual([now.get(job.service.id)?.state, now.get(waits.service.id)?.state], ['running', 'queued']);
    assert.equal(last.s.list().find((v) => v.port === stays)?.state, 'running');
  } finally {
    for (const v of last.s.active().sort((a) => (a.state === 'queued' ? -1 : 1))) await last.s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('the app opens again at once: every server stays, and one told to end that is still there ends then', async () => {
  const dir = folder();
  const first = services(dir);
  let last = first;
  try {
    const [stays, stubborn] = [await freePort(), await freePort()];
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: stays });
    const told = await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: stubborn });
    first.s.close('none');
    const file = join(dir, 'registry.json');
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { services: { id: string; stopping?: string }[] };
    for (const r of raw.services) if (r.id === told.service.id) r.stopping = 'stopped';
    writeFileSync(file, JSON.stringify(raw));
    last = services(dir);
    await last.s.attach();
    await until(async () => !(await portAnswers(stubborn)));
    await until(() => last.s.active().length === 1);
    assert.equal(last.s.active()[0].port, stays);
    assert.equal(await portAnswers(stays), true);
  } finally {
    for (const v of last.s.active()) await last.s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a program that got the PID of a runner of an earlier run is neither taken for it nor ended', async () => {
  const dir = folder();
  const other = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', detached: true });
  try {
    const before = services(dir);
    const { service } = await before.s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-a' });
    before.s.close('none');
    rmSync(join(dir, `${service.id}.exit`), { force: true });
    const file = join(dir, 'registry.json');
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { services: Record<string, unknown>[] };
    Object.assign(raw.services[0], { state: 'running', pid: other.pid, startedAt: Date.now() - 3_600_000, end: undefined });
    writeFileSync(file, JSON.stringify(raw));
    const after = services(dir);
    await after.s.attach();
    assert.deepEqual(after.s.list().map((v) => [v.state, v.end?.why]), [['ended', 'lost']]);
    assert.equal(alive(other.pid as number), true);
  } finally {
    other.kill();
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('Windows: a server its shell left behind ends too: at a stop, with its runner killed, at the start after the app closed', { skip: process.platform !== 'win32' }, async () => {
  const dir = folder();
  writeFileSync(join(dir, 'srv.js'), "require('http').createServer((q,r)=>r.end('demo')).listen(process.env.PORT);setTimeout(()=>process.exit(),60000)");
  const first = services(dir);
  let last = first;
  try {
    const left = async () => {
      const port = await freePort();
      // The shell ends at once: node has no living parent, and still holds the port.
      const { outcome, service } = await first.s.start({ command: 'start /b node srv.js', cwd: dir, owner: 'hub-a', port });
      assert.equal(outcome, 'listening');
      return { port, service };
    };
    const [a, b, c] = [await left(), await left(), await left()];
    assert.ok(((await first.s.tree(a.service.id)) ?? []).length > 1, 'its runner, and what it left');
    await first.s.stop(a.service.id);
    assert.equal(await portAnswers(a.port), false);

    process.kill(b.service.pid as number);
    await until(() => first.ended.some((v) => v.id === b.service.id));
    await until(async () => !(await portAnswers(b.port)));

    // The app closes: nothing can wait for it there, the next start ends what is left.
    first.s.close('servers');
    await until(() => !alive(c.service.pid as number));
    last = services(dir);
    await last.s.attach();
    await until(async () => !(await portAnswers(c.port)));
  } finally {
    for (const v of last.s.active()) await last.s.stop(v.id).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a stop that leaves the port answered says so', async () => {
  const dir = folder();
  const { s } = services(dir, { readyMs: 200 });
  const other = createServer();
  try {
    const port = await freePort();
    const { service } = await s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', port });
    // Another program takes the port its server never opened.
    await new Promise<void>((ok) => other.listen(port, '127.0.0.1', () => ok()));
    assert.equal(await problemOf(s.stop(service.id)), 'left');
    assert.equal(s.list()[0].end?.why, 'stopped');
  } finally {
    await new Promise<void>((ok) => other.close(() => ok()));
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('one name for two services: the queued one is started, no other is guessed, the last one over is read', async () => {
  const dir = folder();
  const { s } = services(dir);
  try {
    const heavy = () => s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', name: 'train', heavy: 'gpu' });
    const [runs, waits] = [await heavy(), await heavy()];
    assert.deepEqual([runs.outcome, waits.outcome], ['running', 'queued']);
    assert.equal(await problemOf(s.stop('train')), 'ambiguous');
    assert.equal((await s.startNow('train')).id, waits.service.id);
    await s.stop(runs.service.id);
    await s.stop('train');
    assert.deepEqual([s.active().length, s.logs('train').service.id], [0, waits.service.id]);
    assert.equal(await problemOf(s.stop('train')), 'over');
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a job that ends while the hub is closed is told once at the next start; a broken registry is set aside', async () => {
  const dir = folder();
  const before = services(dir);
  try {
    const { service } = await before.s.start({ command: `${node} -e "setTimeout(()=>{console.log('scan done');process.exit(3)},1800)"`, cwd: dir, owner: 'hub-a' });
    before.s.close('servers');
    await until(() => existsSync(join(dir, `${service.id}.exit`)));
    const after = services(dir);
    await after.s.attach();
    assert.deepEqual(after.s.endedAway().map((e) => [e.service.id, e.service.end?.why, e.service.end?.code, e.output]), [[service.id, 'exited', 3, 'scan done']]);
    assert.deepEqual(after.s.endedAway(), []);
    after.s.close('servers');

    writeFileSync(join(dir, 'registry.json'), '{"version":1,"services":[{"id":"abc');
    const broken = services(dir);
    // Closed before anything is read: what is on the disk stays there.
    void broken.s.attach();
    assert.equal(broken.s.list().length, 0);
    assert.match(readFileSync(join(dir, 'registry.json.corrupt'), 'utf8'), /"id":"abc$/);
  } finally {
    for (const v of before.s.active()) await before.s.stop(v.id).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('two starts at once: one heavy job takes the lock and the other waits, one server takes the port', async () => {
  const dir = folder();
  const { s } = services(dir);
  try {
    const port = await freePort();
    const heavy = () => s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', heavy: 'gpu' });
    const server = () => s.start({ command: web, cwd: dir, owner: 'hub-a', port }).then((r) => r.outcome, (err: ServiceError) => err.problem);
    const [a, b, c, d] = await Promise.all([heavy(), heavy(), server(), server()]);
    assert.deepEqual([a.outcome, b.outcome].sort(), ['queued', 'running']);
    assert.deepEqual([c, d].sort(), ['listening', 'ours']);
  } finally {
    for (const v of s.active().sort((a) => (a.state === 'queued' ? -1 : 1))) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a job taken out of the queue while the machine is measured never starts', async () => {
  const dir = folder();
  let measured: (() => void) | null = null;
  let full = true;
  const sample = async () => {
    if (!full) await new Promise<void>((ok) => (measured = ok));
    return { ...roomy, ramUsed: full ? 31 * GB : 4 * GB, at: Date.now() };
  };
  const { s, started } = services(dir, { machine: { sample }, pollMs: 20 });
  try {
    const r = await s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', heavy: 'cpu' });
    assert.equal(r.service.waiting?.why, 'ram');
    full = false;
    await until(() => measured !== null);
    await s.stop(r.service.id);
    measured!();
    await new Promise((ok) => setTimeout(ok, 200));
    assert.deepEqual([started.length, s.active().length, s.list()[0].end?.why], [0, 0, 'cancelled']);
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a queue that waits for memory neither tells the windows nor writes at each reading', async () => {
  const dir = folder();
  let readings = 0;
  // Never twice the same figure, never enough.
  const sample = async () => ({ ...roomy, cpu: 0.5 + (readings % 40) / 100, ramUsed: (28 + (readings++ % 30) / 10) * GB, at: Date.now() });
  const { s, changes } = services(dir, { machine: { sample }, pollMs: 10 });
  try {
    const r = await s.start({ command: sleeper(1), cwd: dir, owner: 'hub-a', heavy: 'cpu', needRamGb: 2 });
    assert.equal(r.service.waiting?.why, 'ram');
    const [told, seen, text] = [changes(), readings, JSON.stringify(s.list())];
    const file = join(dir, 'registry.json');
    // Written again, it would come back.
    rmSync(file);
    await until(() => readings > seen + 10);
    assert.equal(changes(), told, 'a reading sends the snapshot');
    assert.equal(existsSync(file), false, 'a reading writes the registry');
    assert.equal(JSON.stringify(s.list()), text);
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('the gauges are measured only while the panel is open, and sent only when one moved', async () => {
  let readings = 0;
  let cpu = 0.101;
  const sent: MachineView[] = [];
  const watch = new MachineWatch({ sample: async () => ({ ...roomy, at: ++readings, cpu }) }, (m) => sent.push(m), 10);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(readings, 0, 'the panel is closed');
  watch.set(true);
  await until(() => readings > 5);
  assert.equal(sent.length, 1, 'the same figures travel once');
  cpu = 0.104;
  let seen = readings;
  await until(() => readings > seen + 3);
  assert.equal(sent.length, 1, 'shown the same: 10 %');
  cpu = 0.42;
  await until(() => sent.length === 2);
  watch.set(false);
  await new Promise((ok) => setTimeout(ok, 30));
  seen = readings;
  cpu = 0.9;
  await new Promise((ok) => setTimeout(ok, 80));
  assert.deepEqual([readings, sent.length], [seen, 2]);
  watch.set(true);
  await until(() => sent.length === 3);
  watch.set(false);
});

test('a heavy job starts at once when asked, whatever the lock and the memory; a queued one too', async () => {
  const dir = folder();
  const { s, started } = services(dir);
  try {
    await s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-a', heavy: 'gpu', name: 'first' });
    const now = await s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-b', heavy: 'gpu', now: true, needRamGb: 500 });
    assert.equal(now.outcome, 'running');
    assert.equal(now.service.low, true, 'still below normal priority');
    const queued = await s.start({ command: sleeper(60_000), cwd: dir, owner: 'hub-c', heavy: 'gpu', name: 'third' });
    assert.equal(queued.outcome, 'queued');
    const v = await s.startNow('third');
    assert.deepEqual([v.id, v.state, v.waiting], [queued.service.id, 'running', undefined]);
    assert.deepEqual(started.map((x) => x.id), [v.id]);
    assert.equal(alive(v.pid as number), true);
    assert.equal(await problemOf(s.startNow('third')), 'notQueued');
    assert.equal(await problemOf(s.startNow('nobody')), 'unknown');
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('one heavy GPU job at a time: the next one waits its turn and starts when the first ends', async () => {
  const dir = folder();
  try {
    const { s, started } = services(dir);
    const first = await s.start({ command: `${node} -e "setTimeout(()=>{},2500)"`, cwd: dir, owner: 'hub-a', heavy: 'gpu', name: 'test-gpu' });
    assert.equal(first.outcome, 'running');
    assert.equal(first.service.low, true, 'a heavy job runs below normal priority unless asked otherwise');
    assert.equal(first.service.threads, 4, 'and with half the cores');
    const second = await s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-b', heavy: 'gpu' });
    assert.equal(second.outcome, 'queued');
    assert.equal(second.service.waiting?.why, 'gpu-lock');
    assert.match(second.service.waiting?.detail ?? '', /test-gpu \(hub-a\)/);
    // A heavy CPU job is another lock.
    assert.equal((await s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-c', heavy: 'cpu' })).outcome !== 'queued', true);
    // Below normal priority: on a machine with every core taken, their turn comes late.
    await until(() => started.length === 1, 60_000);
    assert.equal(started[0].id, second.service.id);
    await until(() => s.active().length === 0, 60_000);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a heavy job waits for the RAM it needs; a queued one leaves the queue on a stop', async () => {
  const dir = folder();
  try {
    const { s } = services(dir);
    const r = await s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-a', heavy: 'cpu', needRamGb: 30 });
    assert.equal(r.outcome, 'queued');
    assert.equal(r.service.waiting?.why, 'ram');
    const v = await s.stop(r.service.id);
    assert.equal(v.end?.why, 'cancelled');
    assert.equal(s.active().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a long job keeps the computer awake while it runs, and only then', async () => {
  const dir = folder();
  try {
    const { s, awake, ended } = services(dir);
    await s.start({ command: `${node} -e "setTimeout(()=>{},2000)"`, cwd: dir, owner: 'hub-a', long: true });
    assert.deepEqual(awake, [true]);
    await until(() => ended.length === 1);
    assert.deepEqual(awake, [true, false]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a hub started again takes up the services still running, and learns how the others ended', async () => {
  const dir = folder();
  try {
    const before = services(dir);
    const kept = await before.s.start({ command: sleeper(30_000), cwd: dir, owner: 'hub-a', long: true });
    const quick = await before.s.start({ command: `${node} -e "setTimeout(()=>process.exit(5),1500)"`, cwd: dir, owner: 'hub-a' });
    before.s.close('servers');
    // The hub is closed: the quick one ends meanwhile, on its own.
    await until(() => existsSync(join(dir, `${quick.service.id}.exit`)));
    const after = services(dir, { ownerOpen: (name) => name !== 'hub-a' });
    await after.s.attach();
    const [running, ended] = [after.s.list().find((v) => v.id === kept.service.id), after.s.list().find((v) => v.id === quick.service.id)];
    assert.equal(running?.state, 'running');
    assert.equal(running?.pid, kept.service.pid);
    assert.equal(running?.ownerClosed, true);
    assert.deepEqual([ended?.state, ended?.end?.why, ended?.end?.code], ['ended', 'exited', 5]);
    assert.deepEqual(after.awake, [true], 'a long one taken up keeps the computer awake again');
    assert.deepEqual(after.s.orphaned().map((v) => v.id), [kept.service.id]);
    assert.deepEqual(after.s.orphaned(), [], 'the master is told once');
    const pid = kept.service.pid as number;
    await after.s.stop(kept.service.id);
    await until(() => !alive(pid));
    assert.equal(after.s.list().find((v) => v.id === kept.service.id)?.end?.why, 'stopped');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a registry copied to another folder names services another hub holds: none is taken up, nor ended', async () => {
  const dir = folder();
  const copy = folder();
  try {
    const hub = services(dir);
    const { service } = await hub.s.start({ command: sleeper(30_000), cwd: dir, owner: 'hub-a' });
    cpSync(dir, copy, { recursive: true });
    const other = services(copy);
    await other.s.attach();
    assert.deepEqual(other.s.list(), []);
    other.s.close('all');
    assert.ok(alive(service.pid as number));
    const pid = service.pid as number;
    await hub.s.stop(service.id);
    await until(() => !alive(pid));
  } finally {
    for (const d of [dir, copy]) rmSync(d, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a log is read from its end, without colours, each line cut short', () => {
  assert.deepEqual(logLines('a\n\x1b[32mgreen\x1b[0m\r\nprogress\rdone\n\n', 10), ['a', 'green', 'progress', 'done']);
  assert.deepEqual(logLines('1\n2\n3\n', 2), ['2', '3']);
  assert.equal(logLines('x'.repeat(500), 1)[0].length, 401);
});

test('nvidia-smi: each card with its load and memory, the unreadable figures left out', () => {
  const gpus = parseNvidiaSmi('NVIDIA GeForce GTX 1070, 37, 2048, 8192\r\nTesla, [N/A], 0, 16384\n\n');
  assert.equal(gpus.length, 2);
  assert.deepEqual(gpus[0], { name: 'NVIDIA GeForce GTX 1070', load: 0.37, vramUsed: 2048 * 1024 ** 2, vramTotal: 8192 * 1024 ** 2 });
  assert.equal(gpus[1].load, null);
  assert.deepEqual(parseNvidiaSmi('No devices were found'), []);
  assert.equal(busyShare({ idle: 100, total: 200 }, { idle: 150, total: 400 }), 0.75);
  assert.equal(busyShare({ idle: 1, total: 2 }, { idle: 1, total: 2 }), null);
});

test('a session starts services with the tool; a restart of the hub keeps them, closing the app ends the servers', async () => {
  const dir = folder();
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const manager = () => new SessionManager({ cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub, sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '' });
  const m = manager();
  const inner = m as unknown as {
    sessions: Map<string, { name: string; cwd: string }>;
    createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
    serviceStart(s: unknown, a: { command?: string; port?: number; life?: string; heavy?: string; ram_gb?: number; now?: boolean; service?: string }): Promise<string>;
    teamStatus(): string;
  };
  const [first, second] = [await freePort(), await freePort()];
  let next: SessionManager | null = null;
  try {
    await inner.createRole({ name: 'front', description: 'ui', folders: [work] }, new AbortController().signal);
    const s = inner.sessions.get((cfg.team[0] as TeamRole).id);
    assert.match(await inner.serviceStart(s, { command: web, port: first }), new RegExp(`Listening: http://localhost:${first} \\(id \\w+\\), for 2 hours`));
    await inner.serviceStart(s, { command: web, port: second, life: 'stop' });
    assert.deepEqual(m.snapshot().services.map((v) => [v.port, v.owner, v.cwd, v.state]), [[first, 'hub-front', work, 'running'], [second, 'hub-front', work, 'running']]);
    assert.match(inner.teamStatus(), new RegExp(`Services \\(2\\):\\n- \\w+ · .* · http://localhost:${first} · running for \\d+ min, PID \\d+ · \\d+ min left · hub-front · server · `));
    await assert.rejects(inner.serviceStart(s, { command: web, port: first }), /already has a service of the hub/);
    assert.match(inner.teamStatus(), new RegExp(`localhost:${second} · running for \\d+ min, PID \\d+ · until stopped · hub-front`));
    (s as unknown as { mode: string }).mode = 'bypassPermissions';
    await assert.rejects(inner.serviceStart(s, { command: 'sudo reboot' }), /restart the computer/);
    assert.match(await m.stopService(String(second)), /^Stopped: /);
    await until(async () => !(await portAnswers(second)));

    await assert.rejects(inner.serviceStart(s, {}), /Give a command/);
    // More memory than any computer has: it waits, until someone starts it all the same.
    const id = /\(id (\w+)\)/.exec(await inner.serviceStart(s, { command: sleeper(60_000), heavy: 'cpu', ram_gb: 4096 }))?.[1] as string;
    assert.match(inner.teamStatus(), new RegExp(`- ${id} · .* · queued for \\d+ min, waits for \\d+\\.\\d GB of free RAM`));
    assert.match(await inner.serviceStart(s, { service: id }), /^Started at once: /);
    assert.match(await m.stopService(id, 'hub-front'), /^Stopped: /);
    await assert.rejects(m.stopService(id, 'hub-front'), /had already ended/);

    m.killAll(true);
    assert.ok(await portAnswers(first), 'the server outlives a restart of the hub');
    // Its worker is gone meanwhile: the service stays, and says so.
    cfg.team = [];
    next = manager();
    const again = next;
    await until(() => again.snapshot().services.some((v) => v.port === first && v.state === 'running'));
    assert.equal(again.snapshot().services.find((v) => v.port === first)?.ownerClosed, true);
    // The app closes for good: a demo server ends with it (once its PID was checked: before, at the next start).
    await (again as unknown as { services: Services }).services.ready;
    again.killAll();
    await until(async () => !(await portAnswers(first)));
  } finally {
    for (const v of (next ?? m).snapshot().services.filter((v) => v.state !== 'ended')) await (next ?? m).stopService(v.id).catch(() => undefined);
    if (next) next.killAll();
    else m.killAll();
    await dropFolder(dir); // Refused on Windows while a program of a stopped service still runs in it.
  }
});
