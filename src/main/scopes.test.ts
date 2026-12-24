import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig } from './config';
import { inScope, isMemoryCaps, MEMORY_CAPS_DEFAULTS, noCoreFiles, scopeArgs, scopeName, SESSIONS_SLICE, sliceArgs, WORKER_OOM_SCORE, yieldMemory } from './scopes';

const GB = 1024 ** 3;

test('memory caps: whole percents of the memory, 0 for none; anything else keeps the defaults', () => {
  assert.equal(isMemoryCaps(MEMORY_CAPS_DEFAULTS), true);
  assert.equal(isMemoryCaps({ sessionHigh: 0, sessionMax: 0, allHigh: 0, allMax: 100 }), true);
  for (const bad of [null, [], {}, { ...MEMORY_CAPS_DEFAULTS, allMax: 101 }, { ...MEMORY_CAPS_DEFAULTS, sessionHigh: -1 }, { ...MEMORY_CAPS_DEFAULTS, sessionMax: 12.5 }, { ...MEMORY_CAPS_DEFAULTS, allHigh: '70' }]) {
    assert.equal(isMemoryCaps(bad), false, JSON.stringify(bad));
  }
  // On a 15 GB computer, a session's build is slowed past 6 GB and all of them past 10.5 GB: the desktop keeps 3 GB.
  const { sessionHigh, sessionMax, allHigh, allMax } = MEMORY_CAPS_DEFAULTS;
  assert.ok(sessionHigh <= sessionMax && sessionMax <= allMax && allHigh <= allMax && allMax <= 85);
});

test('scope: the running program moved by its PID into the sessions\' slice, with its caps in bytes', () => {
  const args = scopeArgs('aibox-42-x.scope', 42, MEMORY_CAPS_DEFAULTS, 10 * GB);
  assert.deepEqual(args.slice(0, 2), ['--user', 'call']);
  const props = args.slice(args.indexOf('StartTransientUnit') + 1);
  assert.deepEqual(props.slice(0, 4), ['ssa(sv)a(sa(sv))', 'aibox-42-x.scope', 'fail', '6']);
  // busctl's count of properties matches the properties given, and no auxiliary unit follows.
  assert.equal(props.at(-1), '0');
  const body = props.slice(4, -1).join(' ');
  assert.equal(body, `PIDs au 1 42 Slice s ${SESSIONS_SLICE} CollectMode s inactive-or-failed MemoryHigh t ${4 * GB} MemoryMax t ${5 * GB} OOMPolicy s continue`);
  // A systemd too old for OOMPolicy on scopes: the same without it.
  const old = scopeArgs('aibox-42-x.scope', 42, MEMORY_CAPS_DEFAULTS, 10 * GB, false);
  assert.equal(old[old.indexOf('fail') + 1], '5');
  assert.doesNotMatch(old.join(' '), /OOMPolicy/);
  // No cap: systemd's infinity, not 0 bytes (which would leave nothing).
  const open = scopeArgs('u.scope', 1, { ...MEMORY_CAPS_DEFAULTS, sessionHigh: 0 }, 10 * GB).join(' ');
  assert.match(open, /MemoryHigh t 18446744073709551615 /);
});

test('slice: both caps of all sessions, for this boot only', () => {
  const args = sliceArgs({ ...MEMORY_CAPS_DEFAULTS, allMax: 0 }, 10 * GB);
  const props = args.slice(args.indexOf('SetUnitProperties') + 1);
  assert.deepEqual(props, ['sba(sv)', SESSIONS_SLICE, 'true', '2', 'MemoryHigh', 't', String(7 * GB), 'MemoryMax', 't', '18446744073709551615']);
});

test('scope names are unique per program and found at the end of its control group', () => {
  const name = scopeName(4242, 1_700_000_000_000);
  assert.match(name, /^aibox-4242-[0-9a-z]+\.scope$/);
  assert.notEqual(name, scopeName(4242, 1_700_000_000_001));
  const cg = `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${SESSIONS_SLICE}/${name}\n`;
  assert.equal(inScope(cg, name), true);
  assert.equal(inScope(`0::/user.slice/app.slice/x-${name}\n`, name), false, 'only the whole last part');
  assert.equal(inScope('0::/user.slice/app-claude-hub-1.scope\n', name), false);
  assert.equal(inScope('', name), false);
});

test('a worker goes before the page when memory runs out; a process that is gone is no error', { skip: process.platform !== 'linux' }, async () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    await once(child, 'spawn');
    yieldMemory(child.pid as number);
    assert.equal(Number(readFileSync(`/proc/${child.pid}/oom_score_adj`, 'utf8')), WORKER_OOM_SCORE);
    assert.ok(WORKER_OOM_SCORE > 300, "above what Chromium gives the window's page");
  } finally {
    child.kill();
  }
  assert.doesNotThrow(() => yieldMemory(1, '/proc/0/oom_score_adj'));
});

test("what a worker's program starts leaves no crash file, and can still ask for one", { skip: process.platform !== 'linux' }, async () => {
  // The program waits for the limit, as an agent has started nothing yet, then starts another that reads its own; so
  // does one that raises it for itself.
  const child = spawn('sh', ['-c', `ulimit -S -c "$(ulimit -H -c)"; echo ready; read _; sh -c 'ulimit -S -c'; sh -c 'ulimit -S -c "$(ulimit -H -c)"; ulimit -S -c'; ulimit -H -c`], { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    await once(child.stdout, 'data');
    assert.equal(await noCoreFiles(child.pid as number), true);
    child.stdin.end('\n');
    await once(child, 'close');
    const [, inherited, raised, hard] = out.trim().split('\n');
    assert.equal(inherited, '0');
    assert.equal(raised, hard, 'the hard limit is as it was');
  } finally {
    child.kill();
  }
  assert.equal(await noCoreFiles(child.pid as number), false, 'a program that has ended is no error');
});

test('crash files are left alone elsewhere than on Linux', async () => {
  for (const platform of ['darwin', 'win32'] as const) assert.equal(await noCoreFiles(process.pid, platform), false);
});

test('the workers leave no crash file unless the user asks for them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-core-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.workerCoreFiles, false);
  assert.equal(applyPatch(cfg, { workerCoreFiles: 'yes' } as never), 'workerCoreFiles');
  assert.equal(applyPatch(cfg, { workerCoreFiles: true }), null);
  assert.equal(cfg.workerCoreFiles, true);
});
