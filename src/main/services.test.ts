import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GB, type MachineView, type ServiceView } from '../shared/services';
import type { TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { busyShare, parseNvidiaSmi } from './machine';
import type { McpHub } from './mcpHub';
import { logLines, portAnswers, SERVICE_LIFE_MS, ServiceError, Services } from './services';
import { SessionManager } from './sessions';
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
  } finally {
    for (const v of s.active()) await s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a server ends at the end of its life, the hub open or closed; one without an end stays', async () => {
  const dir = folder();
  const lives = { '30m': 4000, '2h': 60_000, stop: null }; // Counted from the start: longer than node takes to listen on a busy machine.
  const first = services(dir, { lives, lifeGraceMs: 1000 });
  let last = first;
  try {
    const [short, kept, closed] = [await freePort(), await freePort(), await freePort()];
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: kept, life: 'stop' });
    await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: short, life: '30m' });
    await until(() => first.ended.length === 1);
    assert.deepEqual([first.ended[0].end?.why, first.ended[0].port], ['expired', short]);
    await until(async () => !(await portAnswers(short)));

    const r = await first.s.start({ command: web, cwd: dir, owner: 'hub-a', port: closed, life: '30m' });
    first.s.close();
    // The hub is closed: the runner ends it.
    await until(() => !alive(r.service.pid as number));
    assert.equal(await portAnswers(closed), false);
    last = services(dir, { lives });
    await last.s.attach();
    assert.equal(last.s.list().find((v) => v.port === closed)?.end?.why, 'expired');
    assert.deepEqual(last.s.active().map((v) => v.port), [kept]);
    assert.equal(await portAnswers(kept), true);
  } finally {
    for (const v of last.s.active()) await last.s.stop(v.id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('a test instance ends its services with it', async () => {
  const dir = folder();
  try {
    const { s } = services(dir);
    const port = await freePort();
    await s.start({ command: web, cwd: dir, owner: 'hub-a', port, life: 'stop' });
    s.close(true);
    await until(async () => !(await portAnswers(port)));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});

test('one heavy GPU job at a time: the next one waits its turn and starts when the first ends, or is refused', async () => {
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
    await assert.rejects(s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-c', heavy: 'gpu', queue: false }), (err: unknown) => err instanceof ServiceError && err.problem === 'refused');
    // A heavy CPU job is another lock.
    assert.equal((await s.start({ command: `${node} -e "0"`, cwd: dir, owner: 'hub-c', heavy: 'cpu' })).outcome !== 'queued', true);
    await until(() => started.length === 1);
    assert.equal(started[0].id, second.service.id);
    await until(() => s.active().length === 0);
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
    before.s.close();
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

test('a session starts services with the tool; they outlive the hub, and the next one takes them up', async () => {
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
    serviceStart(s: unknown, a: { command: string; port?: number; life?: string }): Promise<string>;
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

    m.killAll();
    assert.ok(await portAnswers(first), 'the server outlives the hub');
    // Its worker is gone meanwhile: the service stays, and says so.
    cfg.team = [];
    next = manager();
    const again = next;
    await until(() => again.snapshot().services.some((v) => v.port === first && v.state === 'running'));
    assert.equal(again.snapshot().services.find((v) => v.port === first)?.ownerClosed, true);
    assert.match(await again.stopService(String(first)), /^Stopped: /);
    await until(async () => !(await portAnswers(first)));
  } finally {
    for (const v of (next ?? m).snapshot().services.filter((v) => v.state !== 'ended')) await (next ?? m).stopService(v.id).catch(() => undefined);
    if (next) next.killAll();
    else m.killAll();
    rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
});
