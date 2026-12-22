import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ServerView, TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { portAnswers, SERVE_LIFE_MS, ServeError, Servers } from './serve';
import { SessionManager } from './sessions';

// Demo servers held by the hub: real processes on real ports of this machine, each test on ports of its own.

const listening = (port = 0) => new Promise<Server>((done, fail) => {
  const s = createServer().once('error', fail);
  s.listen(port, '127.0.0.1', () => done(s));
});
const closed = (s: Server) => new Promise<void>((done) => s.close(() => done()));
/** A port nothing listens on, as the system just gave it. */
async function freePort(): Promise<number> {
  const s = await listening();
  const { port } = s.address() as AddressInfo;
  await closed(s);
  return port;
}
/** A web server on $PORT, as `npm run dev` would be: the shell starts node, which listens. */
const web = `"${process.execPath}" -e "require('http').createServer((q,r)=>r.end('demo')).listen(process.env.PORT)"`;
async function until(what: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}
const problemOf = (err: unknown) => (err instanceof ServeError ? err.problem : `not a ServeError: ${String(err)}`);

function servers(lives = SERVE_LIFE_MS) {
  const ended: { server: ServerView; why: string }[] = [];
  let changes = 0;
  const all = new Servers({ env: () => ({ ...process.env }) as Record<string, string>, changed: () => changes++, ended: (server, why) => ended.push({ server, why }), readyMs: 10_000, lives });
  return { all, ended, changes: () => changes };
}

test('serve starts the command on its port, lists it, and stops it with everything it started', async () => {
  const { all, ended, changes } = servers();
  const port = await freePort();
  try {
    const before = Date.now();
    const r = await all.start({ command: web, cwd: tmpdir(), port, life: '2h', owner: 'hub-front' });
    assert.equal(r.listening, true);
    assert.equal(r.server.url, `http://localhost:${port}`);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'demo', 'PORT reached the command');
    const [listed] = all.list();
    assert.deepEqual([listed.port, listed.owner, listed.command, listed.cwd], [port, 'hub-front', web, tmpdir()]);
    assert.ok(listed.endsAt !== null && listed.endsAt - before >= SERVE_LIFE_MS['2h']!, 'two hours ahead');
    assert.equal(all.stop(String(port)).id, listed.id, 'stopped by its port');
    await until(() => ended.length === 1);
    assert.equal(ended[0].why, 'stop');
    assert.deepEqual(all.list(), []);
    await until(async () => !(await portAnswers(port)));
    assert.ok(changes() >= 2, 'the windows heard of the start and of the end');
    assert.equal(problemOf(await Promise.resolve().then(() => all.stop(String(port))).catch((e) => e)), 'unknown');
  } finally {
    all.stopAll();
  }
});

test('a port already taken is refused, by another program or by one of the hub servers, and nothing is started', async () => {
  const { all } = servers();
  const other = await listening();
  const taken = (other.address() as AddressInfo).port;
  const port = await freePort();
  try {
    assert.equal(problemOf(await all.start({ command: web, cwd: tmpdir(), port: taken, life: '30m', owner: 'a' }).catch((e) => e)), 'busy');
    assert.deepEqual(all.list(), []);
    await all.start({ command: web, cwd: tmpdir(), port, life: 'stop', owner: 'a' });
    assert.equal(all.list()[0].endsAt, null, 'until stopped');
    const again = await all.start({ command: web, cwd: tmpdir(), port, life: '30m', owner: 'b' }).catch((e) => e);
    assert.equal(problemOf(again), 'ours');
    assert.equal((again as ServeError).detail, 'a', 'names who holds it');
    assert.equal(all.list().length, 1);
    assert.equal(problemOf(await all.start({ command: web, cwd: tmpdir(), port: 80, life: '30m', owner: 'a' }).catch((e) => e)), 'port');
    assert.equal(problemOf(await all.start({ command: web, cwd: join(tmpdir(), 'no-such-folder-of-the-hub'), port: await freePort(), life: '30m', owner: 'a' }).catch((e) => e)), 'dir');
  } finally {
    all.stopAll();
    await closed(other);
  }
});

test('a command that ends before it listens is an error with its output, and leaves nothing behind', async () => {
  const { all, ended } = servers();
  const port = await freePort();
  const err = await all.start({ command: `"${process.execPath}" -e "console.error('no such script');process.exit(3)"`, cwd: tmpdir(), port, life: '30m', owner: 'a' }).catch((e) => e);
  assert.equal(problemOf(err), 'exited');
  assert.match((err as ServeError).detail, /no such script/);
  assert.deepEqual(all.list(), []);
  assert.deepEqual(ended, [], 'the error of the start says it: no second notice');
});

test('a server ends by itself at the end of its life; one without an end stays', async () => {
  const { all, ended } = servers({ '30m': 3000, '2h': 60_000, stop: null }); // Counted from the start: longer than node takes to listen on a busy machine.
  const [short, kept] = [await freePort(), await freePort()];
  try {
    await all.start({ command: web, cwd: tmpdir(), port: short, life: '30m', owner: 'a' });
    await all.start({ command: web, cwd: tmpdir(), port: kept, life: 'stop', owner: 'a' });
    await until(() => ended.length === 1);
    assert.deepEqual([ended[0].why, ended[0].server.port], ['expired', short]);
    await until(async () => !(await portAnswers(short)));
    assert.deepEqual(all.list().map((v) => v.port), [kept]);
    assert.equal(await portAnswers(kept), true);
  } finally {
    all.stopAll();
  }
});

test('the hub closing stops every server: a session starts one with the tool, killAll ends it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-serve-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  const m = new SessionManager({ cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub, sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0 } as unknown as CostLog, capabilities: async () => '' });
  const inner = m as unknown as {
    sessions: Map<string, { name: string; cwd: string }>;
    createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
    serveStart(s: unknown, a: { command: string; port: number; dir?: string; life?: string }): Promise<string>;
    teamStatus(): string;
  };
  const [first, second] = [await freePort(), await freePort()];
  let killed = false;
  try {
    await inner.createRole({ name: 'front', description: 'ui', folders: [work] }, new AbortController().signal);
    const s = inner.sessions.get((cfg.team[0] as TeamRole).id);
    assert.match(await inner.serveStart(s, { command: web, port: first }), new RegExp(`Listening: http://localhost:${first}, for 2 hours`));
    await inner.serveStart(s, { command: web, port: second, life: 'stop' });
    assert.deepEqual(m.snapshot().servers.map((v) => [v.port, v.owner, v.cwd]), [[first, 'hub-front', work], [second, 'hub-front', work]]);
    assert.match(inner.teamStatus(), new RegExp(`Demo servers \\(2\\):\\n- http://localhost:${first} .* hub-front · \\d+ min left\\n- http://localhost:${second} .* until stopped`));
    await assert.rejects(inner.serveStart(s, { command: web, port: first }), /already has a demo server of the hub, started by hub-front/);
    assert.match(m.stopServer(String(second)), /^Stopped: /);
    await until(async () => !(await portAnswers(second)));
    m.killAll();
    killed = true;
    await until(async () => !(await portAnswers(first)));
  } finally {
    if (!killed) m.killAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
