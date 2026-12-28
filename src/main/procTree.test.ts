import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { cgroupOf, DETACHED_FRESH_MS, detachedBusy, detachedProcs, endJobs, JOB_ENV, jobOf, jobPids, leftBehind, markedProcs, parseProcs, parseStat, reapTrees, startedAfter, uptimeMs, type CliProc, type Proc } from './procTree';
import { alive } from './updateExec';

const T = 1_800_000_000_000;
const p = (pid: number, ppid: number, created: number): Proc => ({ pid, ppid, created: T + created });
const pids = (procs: Proc[]) => procs.map((x) => x.pid).sort((a, b) => a - b);

describe('process tree of a closed program', () => {
  it('reads the Windows listing, file times turned into ms', () => {
    const out = '4 0 0\r\n1228 972 134386858224317330\r\nnoise\r\n';
    assert.deepEqual(parseProcs(out), [
      { pid: 4, ppid: 0, created: 0 },
      { pid: 1228, ppid: 972, created: 134386858224317330 / 10_000 - 11_644_473_600_000 },
    ]);
  });

  it('finds every descendant of a running program, never the program itself nor its siblings', () => {
    const procs = [p(100, 1, 0), p(200, 100, 10), p(201, 200, 20), p(202, 201, 30), p(300, 100, 40), p(400, 1, 50), p(401, 400, 60)];
    assert.deepEqual(pids(leftBehind(procs, { pid: 100, startedAt: T + 300 })), [200, 201, 202, 300]);
  });

  it('still finds them once the program has ended, through the parent PID they keep', () => {
    const procs = [p(200, 100, 10), p(201, 200, 20), p(400, 1, 50)];
    assert.deepEqual(pids(leftBehind(procs, { pid: 100, startedAt: T })), [200, 201]);
  });

  it('leaves alone the children of another process that got the PID since', () => {
    // 100 ended; its PID went to an unrelated process at +5 min, which started 500.
    const procs = [p(200, 100, 10), p(100, 1, 300_000), p(500, 100, 310_000)];
    assert.deepEqual(pids(leftBehind(procs, { pid: 100, startedAt: T })), [200]);
  });

  it('takes no child created after the program was last known to run (a PID held since by a process now gone)', () => {
    // The program's PID went to a launcher that has exited, leaving its own child: born after the program ended.
    const procs = [p(200, 100, 10), p(600, 100, 3_600_000)];
    assert.deepEqual(pids(leftBehind(procs, { pid: 100, startedAt: T }, T + 60_000)), [200]);
  });

  it('never takes a process older than the program, nor a grandchild older than its parent', () => {
    const procs = [p(100, 1, 0), p(150, 100, -60_000), p(200, 100, 10), p(250, 200, 5)];
    assert.deepEqual(pids(leftBehind(procs, { pid: 100, startedAt: T })), [200]);
  });

  it('ends what a program left behind, on Windows, and checks the tree is empty', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
    // A program starts a long-running child that outlives it (a dev server, an MCP server), then is killed.
    const code = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true }); console.log(c.pid); setInterval(() => {}, 1000)`;
    const program = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const root = { pid: program.pid!, startedAt: Date.now() };
    const child = Number(await new Promise<string>((resolve) => program.stdout.once('data', (d: Buffer) => resolve(d.toString()))));
    const running = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      // Still running: kept for later, nothing of it touched.
      const early = await reapTrees([root], 0);
      assert.deepEqual(early, { ended: 0, left: 0, kept: [root] });
      assert.ok(running(child));
      program.kill();
      const result = await reapTrees([root], 5000);
      assert.equal(result.left, 0);
      assert.deepEqual(result.kept, []);
      assert.ok(result.ended >= 1);
      assert.ok(!running(child));
    } finally {
      if (running(child)) process.kill(child);
    }
  });
});

test('Linux job mark: a whole entry of the environment, never part of another', () => {
  const env = (...entries: string[]) => Buffer.from(entries.map((e) => `${e}\0`).join(''));
  assert.equal(jobOf(env('PATH=/usr/bin', 'AIBOX_JOB=AIBox-1')), 'AIBox-1');
  assert.equal(jobOf(env('AIBOX_JOB=AIBox-1', 'HOME=/h')), 'AIBox-1');
  assert.equal(jobOf(Buffer.from('AIBOX_JOB=AIBox-1')), 'AIBox-1', 'last entry without its NUL');
  assert.equal(jobOf(env('XAIBOX_JOB=AIBox-1')), '');
  assert.equal(jobOf(env('NOTE=AIBOX_JOB=AIBox-1')), '');
  assert.equal(jobOf(Buffer.alloc(0)), '');
});

test('Linux job: its marked processes in the control group it started in, never the hub itself', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proc-'));
  const hub = '0::/user.slice/app-claude-hub-1.scope\n';
  try {
    const proc = (pid: number | string, environ: string | null, cgroup = hub) => {
      mkdirSync(join(dir, String(pid)));
      if (environ !== null) writeFileSync(join(dir, String(pid), 'environ'), environ);
      writeFileSync(join(dir, String(pid), 'cgroup'), cgroup);
    };
    proc(101, 'A=1\0AIBOX_JOB=AIBox-x\0');
    proc(102, 'AIBOX_JOB=AIBox-y\0');
    proc(103, null); // Unreadable (ended, another account's).
    // An app a desktop service started after a session's shell exported its environment there.
    proc(104, 'AIBOX_JOB=AIBox-x\0', '0::/user.slice/app.slice/other.service\n');
    proc(process.pid, 'AIBOX_JOB=AIBox-x\0'); // The hub, started from a session's shell.
    proc('self', 'AIBOX_JOB=AIBox-x\0');
    const marked = markedProcs(dir);
    const root = { pid: 100, startedAt: 0, job: 'AIBox-x', cgroup: hub };
    assert.deepEqual(jobPids(marked, root), [101]);
    assert.deepEqual(jobPids(marked, { ...root, cgroup: undefined }).sort(), [101, 104], 'no control group known: the mark alone');
    assert.deepEqual(jobPids(marked, { ...root, job: undefined }), []);
    assert.equal(markedProcs(join(dir, 'none')).size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux job: once its program is moved to a scope of its own, the processes there are in its job too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proc-'));
  const hub = '0::/user.slice/app-claude-hub-1.scope\n';
  const scope = 'aibox-100-abc.scope';
  try {
    const proc = (pid: number, ppid: number, cgroup: string) => {
      mkdirSync(join(dir, String(pid)));
      writeFileSync(join(dir, String(pid), 'environ'), 'AIBOX_JOB=AIBox-x\0');
      writeFileSync(join(dir, String(pid), 'cgroup'), cgroup);
      writeFileSync(join(dir, String(pid), 'stat'), `${pid} (a (b) c) S ${ppid} 1 1 0 -1 4194304 100 0 0 0 7 5 0 0 20 0 1 0 ${pid * 10} 1000 100`);
    };
    proc(100, 1, `0::/user.slice/app-aibox.slice/${scope}\n`);
    proc(101, 100, hub); // Started before the move.
    proc(102, 100, `0::/user.slice/app-aibox.slice/${scope}\n`);
    proc(103, 1, '0::/user.slice/app.slice/run-u7.scope\n'); // Left the job on purpose (systemd-run --scope).
    const marked = markedProcs(dir);
    assert.deepEqual(marked.get('AIBox-x')?.map((m) => [m.ppid, m.cpu, m.started]).sort(), [[1, 12, 1000], [1, 12, 1030], [100, 12, 1010], [100, 12, 1020]]);
    const root = { pid: 100, startedAt: 0, job: 'AIBox-x', cgroup: hub, scope };
    assert.deepEqual(jobPids(marked, root).sort(), [100, 101, 102]);
    assert.deepEqual(jobPids(marked, { ...root, scope: undefined }), [101], 'the move failed: the hub\'s group alone');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseStat: parent, CPU time and start, whatever the name holds', () => {
  assert.deepEqual(parseStat('12 (sh) S 7 12 12 0 -1 4194304 100 0 0 0 30 12 0 0 20 0 1 0 5000 1000 100'), { ppid: 7, cpu: 42, started: 5000 });
  assert.equal(parseStat('12 (a) b) (c) R 3 1').ppid, 3);
  assert.deepEqual(parseStat(''), { ppid: 0, cpu: 0, started: 0 });
});

test('detached: what a running program started that no longer descends from it', () => {
  const m = (pid: number, ppid: number) => ({ pid, ppid, cgroup: 'g', cpu: 0, started: 0 });
  const root: CliProc = { pid: 10, startedAt: 0, job: 'J', cgroup: 'g' };
  const pids = (marked: Map<string, ReturnType<typeof m>[]>, r = root, parentOf = (_: number) => 0) => detachedProcs(marked, r, parentOf).map((p) => p.pid);
  // 11 an MCP server, 12 a shell and 13 its command, 20 a build whose shell is gone (`&`), 21 its child.
  const marked = new Map([['J', [m(10, 1), m(11, 10), m(12, 10), m(13, 12), m(20, 1003), m(21, 20)]]]);
  assert.deepEqual(pids(marked), [20, 21]);
  assert.deepEqual(pids(new Map([['J', [m(10, 1), m(11, 10)]]])), [], 'nothing alone');
  // The program has ended: what it left is ended with it, not counted as work.
  assert.deepEqual(pids(new Map([['J', [m(20, 1003)]]])), []);
  assert.deepEqual(pids(marked, { ...root, job: undefined }), []);
  // A loop in stale parents never hangs.
  assert.deepEqual(pids(new Map([['J', [m(10, 1), m(30, 31), m(31, 30)]]])), [30, 31]);
  // Its parent's environment could not be read (ssh, sudo): looked up in /proc, still under the program.
  const hidden = new Map([['J', [m(10, 1), m(41, 40)]]]);
  assert.deepEqual(pids(hidden, root, (pid) => (pid === 40 ? 10 : 0)), []);
  assert.deepEqual(pids(hidden, root, (pid) => (pid === 40 ? 1003 : 1)), [41]);
});

test('detached work: started lately, or using the CPU; a daemon that waits does not keep the hub busy for good', () => {
  const uptime = 10 * 3_600_000;
  const startedAgo = (ms: number) => (uptime - ms) / 10;
  // A script that waits before it builds.
  assert.equal(detachedBusy({ cpu: 0, started: startedAgo(60_000) }, undefined, uptime), true);
  assert.equal(detachedBusy({ cpu: 0, started: startedAgo(DETACHED_FRESH_MS + 1) }, undefined, uptime), false);
  // Seen for the first time, an hour old: its average since it started. A build at full speed, an idle gpg-agent.
  assert.equal(detachedBusy({ cpu: 360_000, started: startedAgo(3_600_000) }, undefined, uptime), true);
  assert.equal(detachedBusy({ cpu: 50, started: startedAgo(3_600_000) }, undefined, uptime), false);
  // Seen before: what it used since. A build that had idled all along but works now; an old one that stopped.
  const old = startedAgo(3_600_000);
  assert.equal(detachedBusy({ cpu: 1_000, started: old }, { cpu: 0, uptime: uptime - 10_000 }, uptime), true);
  assert.equal(detachedBusy({ cpu: 360_000, started: old }, { cpu: 360_000, uptime: uptime - 10_000 }, uptime), false);
  // A sample from the same moment says nothing: the average since it started.
  assert.equal(detachedBusy({ cpu: 360_000, started: old }, { cpu: 360_000, uptime }, uptime), true);
});

/** A real tree under a job's mark: the program `root` (a sh), and what it leaves behind, one of them in a session of its own. */
function markedTree(job: string, rootStays: boolean) {
  const script = `setsid sleep 60 </dev/null >/dev/null 2>&1 & sleep 60 </dev/null >/dev/null 2>&1 & ${rootStays ? 'wait' : 'exit 0'}`;
  const root = spawn('sh', ['-c', script], { env: { ...process.env, [JOB_ENV]: job }, stdio: 'ignore' });
  return { pid: root.pid as number, startedAt: Date.now(), job, cgroup: cgroupOf('self') };
}
const count = (job: string) => jobPids(markedProcs(), { pid: 0, startedAt: 0, job, cgroup: cgroupOf('self') }).length;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
};

test('Linux: a closed program\'s leftovers end, even one whose parent is gone or that left its session', { skip: process.platform !== 'linux' }, async () => {
  const job = `AIBox-test-${process.pid}-a`;
  const root = markedTree(job, false);
  await until(() => !alive(root.pid) && count(job) === 2);
  assert.equal(count(job), 2, 'two sleeps left behind');
  const reaped = await reapTrees([{ ...root, endedAt: Date.now() }], 1000);
  assert.deepEqual([reaped.ended, reaped.left, reaped.kept], [2, 0, []]);
  assert.equal(count(job), 0);
});

test('Linux: a script run with `&` from a running program, its shell gone, is found as detached work', { skip: process.platform !== 'linux' }, async () => {
  const job = `AIBox-test-${process.pid}-d`;
  const child = spawn('sh', ['-c', 'sh -c "sleep 60 </dev/null >/dev/null 2>&1 &"; sleep 60 </dev/null >/dev/null 2>&1 & wait'], { env: { ...process.env, [JOB_ENV]: job }, stdio: 'ignore' });
  const root = { pid: child.pid as number, startedAt: Date.now(), job, cgroup: cgroupOf('self') };
  try {
    await until(() => count(job) === 3 && detachedProcs(markedProcs(), root).length === 1);
    const alone = detachedProcs(markedProcs(), root);
    assert.equal(alone.length, 1, 'the inner sleep, not the outer one nor the program');
    assert.equal(detachedBusy(alone[0]!, undefined, uptimeMs()), true, 'just started');
  } finally {
    await reapTrees([{ ...root, endedAt: Date.now() }], 0, true);
  }
  assert.equal(count(job), 0);
});

test('Linux: a job is kept while one of its programs runs; the last run\'s (orphans) ends with its tree; the hub\'s quit asks all to end', { skip: process.platform !== 'linux' }, async () => {
  const job = `AIBox-test-${process.pid}-b`;
  const root = markedTree(job, true);
  await until(() => count(job) === 3);
  // An earlier program of the same launch, ended: its job still holds the running one.
  const before = { pid: 999_999_999, startedAt: 0, job, cgroup: root.cgroup, endedAt: Date.now() };
  const kept = await reapTrees([before, root], 0);
  assert.deepEqual([kept.ended, kept.kept], [0, [before, root]]);
  assert.equal(count(job), 3);
  const orphans = await reapTrees([root], 0, true);
  assert.deepEqual([orphans.ended, orphans.left, orphans.kept], [3, 0, []]);
  const quit = `AIBox-test-${process.pid}-c`;
  const other = markedTree(quit, true);
  await until(() => count(quit) === 3);
  endJobs([other]);
  await until(() => count(quit) === 0);
  assert.equal(count(quit), 0);
});

test('a PID is another process\'s only when that one surely started later: an unknown or an earlier start is a doubt', () => {
  const at = 1_800_000_000_000;
  const is = (created: number) => startedAfter([{ pid: 7, ppid: 1, created }], 7, at);
  assert.equal(is(at + 60_000), true);
  assert.equal(is(at), false);
  assert.equal(is(at - 60_000), false, 'a hub slow to open: its own start, read late');
  assert.equal(is(0), false, 'a start Windows would not say');
  assert.equal(startedAfter([], 7, at), false);
});
