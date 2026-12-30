import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CodexClient } from './client';

/** `node`: the same server for Windows, which cannot run a shell script: node runs it as `app-server`, the client's first argument. */
function fake(script: string, run: (client: CodexClient, exits: number[]) => Promise<void>, node?: string) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-client-'));
    const windows = process.platform === 'win32' && node !== undefined;
    const executable = windows ? process.execPath : join(dir, 'codex');
    if (windows) writeFileSync(join(dir, 'app-server'), node);
    else {
      writeFileSync(executable, `#!/bin/sh\n${script}\n`);
      chmodSync(executable, 0o755);
    }
    const client = new CodexClient({ executable, cwd: dir, env: { PATH: process.env.PATH ?? '' }, version: 'test' });
    const exits: number[] = [];
    client.onExit = () => exits.push(1);
    const uncaught: Error[] = [];
    const onUncaught = (e: Error) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      await run(client, exits);
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(uncaught, [], 'no uncaught exception');
    } finally {
      process.off('uncaughtException', onUncaught);
      client.close();
      // Windows: the killed server holds its folder until it has exited. rmSync's own retries do not cover the EPERM
      // it then throws on every Node version, so wait here, up to 5 s.
      for (let i = 0; ; i++) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch (e) {
          if (i >= 50) throw e;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  };
}

test('a server that exits before the handshake rejects start() with its message', fake('echo "not signed in" >&2; exit 1', async (client, exits) => {
  await assert.rejects(client.start(), /not signed in/);
  assert.equal(exits.length, 1);
}, "process.stderr.write('not signed in\\n'); process.exit(1);"));

test('a broken pipe under a write rejects start() instead of an uncaught EPIPE', fake('cat >/dev/null', async (client, exits) => {
  const started = client.start();
  const stdin = (client as unknown as { child: { stdin: NodeJS.WritableStream } }).child.stdin;
  stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  await assert.rejects(started, /EPIPE/);
  assert.equal(exits.length, 1);
  await assert.rejects(client.request('x'), /closed/);
}, 'process.stdin.resume();'));

/** A server that answers the handshake, and says in `starts` how it was started. */
const server = (refuses: string) => `
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(1).join(' ');
appendFileSync('starts', args + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method !== 'initialize') return;
  if (${refuses}) { process.stderr.write('unexpected option'); process.exit(2); }
  appendFileSync('starts', JSON.stringify(m.params.capabilities ?? null) + '\\n');
  process.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\\n');
});`;
/** Its starts, in the folder it runs in. */
const phoneStart = (refuses: string, check: (starts: string[]) => void) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-phone-'));
  const windows = process.platform === 'win32';
  const executable = windows ? process.execPath : join(dir, 'codex');
  writeFileSync(join(dir, windows ? 'app-server' : 'server.cjs'), server(refuses));
  if (!windows) {
    writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'server.cjs')}" "$@"\n`);
    chmodSync(executable, 0o755);
  }
  const exits: number[] = [];
  const client = new CodexClient({ executable, cwd: dir, env: { PATH: process.env.PATH ?? '' }, version: 'test', phone: true });
  client.onExit = () => exits.push(1);
  try {
    await client.start();
    check(readFileSync(join(dir, 'starts'), 'utf8').trim().split('\n'));
    assert.deepEqual(exits, [], 'a start that did not take is not the end of the session');
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  }
};

test('the master starts able to take Remote Control', phoneStart('false', (starts) => {
  assert.match(starts[0], /thread_unload_delay_secs=0/);
  assert.match(starts[0], /agents\.enabled=false/, 'the model could write in its own conversation what passes for the phone\'s');
  assert.equal(starts[1], '{"experimentalApi":true}');
  assert.equal(starts.length, 2);
}));

test('a future Codex that refuses to start that way: the master starts all the same, without', phoneStart('m.params.capabilities', (starts) => {
  assert.equal(starts.length, 3, starts.join(' | '));
  assert.doesNotMatch(starts[1], /thread_unload_delay_secs|agents/);
  assert.equal(starts[2], 'null');
}));

/** Deterministic pipe fixture: no executable, wall-clock timeout or real provider. */
function pipeClient() {
  const client = new CodexClient({ executable: '', env: {}, version: 'test' });
  const writes: string[] = [];
  const stdin = { writable: true, destroyed: false, writableEnded: false, write: (message: string) => { writes.push(message); return true; } };
  let killed = 0;
  const internals = client as unknown as { child: unknown; receive(line: string): void; waiting: Map<number, unknown> };
  internals.child = { stdin, kill: () => killed++ };
  return { client, stdin, writes, internals, killed: () => killed };
}

test('RPC timeout rejects and removes its pending request, ignoring its late reply', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = pipeClient();
  const request = f.client.request('turn/start', {}, { timeoutMs: 100 });
  const rejection = assert.rejects(request, /turn\/start timed out/);
  t.mock.timers.tick(100);
  await rejection;
  assert.equal(f.internals.waiting.size, 0);
  f.internals.receive(JSON.stringify({ id: 1, result: { late: true } }));
  assert.equal(f.internals.waiting.size, 0);
  f.client.close();
});

test('abort rejects once, cleans the pending entry, and an already aborted request is not sent', async () => {
  const f = pipeClient();
  const controller = new AbortController();
  const request = f.client.request('turn/start', {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(request, /aborted/);
  await assert.rejects(f.client.request('turn/start', {}, { signal: controller.signal }), /aborted/);
  assert.equal(f.internals.waiting.size, 0);
  assert.equal(f.writes.length, 1);
  f.client.close();
});

test('a non-writable or ended pipe rejects immediately instead of dropping its RPC', async () => {
  const f = pipeClient();
  f.stdin.writable = false;
  await assert.rejects(f.client.request('turn/start'), /not writable/);
  assert.equal(f.internals.waiting.size, 0);
  f.stdin.writable = true;
  f.stdin.writableEnded = true;
  await assert.rejects(f.client.request('thread/read'), /not writable/);
  assert.equal(f.internals.waiting.size, 0);
  f.client.close();
});

test('close immediately rejects pending RPCs and ignores old process callbacks', async () => {
  const f = pipeClient();
  const request = f.client.request('thread/read');
  let notifications = 0;
  f.client.onNotification = () => notifications++;
  f.client.close();
  f.client.close();
  await assert.rejects(request, /closed/);
  assert.equal(f.internals.waiting.size, 0);
  assert.equal(f.killed(), 1);
  f.internals.receive(JSON.stringify({ method: 'turn/completed', params: {} }));
  assert.equal(notifications, 0);
});

test('a delayed server request answer after closure cannot write to the old pipe', async () => {
  const f = pipeClient();
  let resolve!: (value: unknown) => void;
  f.client.onRequest = () => new Promise((yes) => { resolve = yes; });
  f.internals.receive(JSON.stringify({ id: 'approval', method: 'request', params: {} }));
  await Promise.resolve();
  f.client.close();
  resolve({ accepted: true });
  await new Promise((yes) => setImmediate(yes));
  assert.equal(f.writes.length, 0);
});

test('closure before a queued request callback prevents invoking the old adapter', async () => {
  const f = pipeClient();
  let asks = 0;
  f.client.onRequest = async () => { asks++; return {}; };
  f.internals.receive(JSON.stringify({ id: 'approval', method: 'request', params: {} }));
  f.client.close();
  await new Promise((yes) => setImmediate(yes));
  assert.equal(asks, 0);
  assert.equal(f.writes.length, 0);
});
