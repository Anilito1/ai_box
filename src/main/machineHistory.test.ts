import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import type { IoCounters, MachineHistoryView } from '../shared/machineHistory';
import { GB, type GpuView, type MachineView } from '../shared/services';
import { Machine } from './machine';
import { GpuFollower, MachineHistory, parseDiskstats, parseNetDev, parseVmstat, parseWinIo } from './machineHistory';
import { WinJobs } from './winJobs';

const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const until = async (done: () => boolean) => {
  for (const end = Date.now() + 5_000; !done(); await pause(5)) assert.ok(Date.now() < end, 'in time');
};
const card: GpuView = { name: 'GPU', load: 0.5, vramUsed: 2 * GB, vramTotal: 8 * GB };

test('the Windows helper counts drives, cards and pages; a part missing or spoiled is left out', () => {
  assert.deepEqual(parseWinIo('T 5000;D 0 100 200;D 1 7 8;N 12 30 40;P 4096 0;'), { at: 5000, disks: { 0: [100, 200], 1: [7, 8] }, nets: { 12: [30, 40] }, paging: [4096, 0] });
  assert.deepEqual(parseWinIo('T 5000;D 0 x 200;N 12 30;'), { at: 5000, disks: null, nets: null, paging: null });
  assert.equal(parseWinIo(null), null);
  assert.equal(parseWinIo(''), null);
});

test('on Linux, whole drives in bytes, without their partitions, loops and volumes', () => {
  const text = [
    '   7       0 loop0 10 0 80 1 0 0 0 0 0 1 1',
    ' 259       0 nvme0n1 100 5 2000 30 50 6 4000 20 0 40 50 0 0 0 0',
    ' 259       1 nvme0n1p1 90 5 1900 30 50 6 4000 20 0 40 50',
    '   8       0 sda 1 0 2 0 1 0 4 0 0 0 0',
    '   8       1 sda1 1 0 2 0 1 0 4 0 0 0 0',
    ' 253       0 dm-0 1 0 2 0 1 0 4 0 0 0 0',
  ].join('\n');
  assert.deepEqual(parseDiskstats(text), { nvme0n1: [2000 * 512, 4000 * 512], sda: [1024, 2048] });
  assert.equal(parseDiskstats(''), null);
  const net = 'Inter-|   Receive   |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets\n    lo: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n  eth0:900 1 0 0 0 0 0 0 70 1 0 0 0 0 0 0\n';
  assert.deepEqual(parseNetDev(net), { lo: [5, 5], eth0: [900, 70] });
  assert.deepEqual(parseVmstat('pgpgin 9\npswpin 2\npswpout 3\n', 4096), [8192, 12288]);
  assert.equal(parseVmstat('pgpgin 9\n', 4096), null);
});

/** A stand-in for nvidia-smi: what it says is written by the test. */
function fakeSmi() {
  const started: { file: string; say: (text: string) => void; end: (code?: string) => void; killed: boolean }[] = [];
  const start = (file: string) => {
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, unref() {}, kill: () => (one.killed = true) });
    const one = {
      file,
      killed: false,
      say: (text: string) => void stdout.write(text),
      end: (code?: string) => void (code ? child.emit('error', Object.assign(new Error(code), { code })) : child.emit('exit', 1)),
    };
    started.push(one);
    return child as unknown as ChildProcess;
  };
  return { started, start };
}

test('one nvidia-smi repeats its reading; with two cards a reading is complete once both are in', async () => {
  const smi = fakeSmi();
  let first = 0;
  const gpus = new GpuFollower(() => first++, smi.start, ['nvidia-smi']);
  assert.equal(gpus.latest(), undefined, 'not followed');
  gpus.follow();
  gpus.follow();
  assert.deepEqual([smi.started.length, gpus.waiting(), gpus.latest()], [1, true, undefined]);
  smi.started[0].say('2, One, 10, 1024, 8192\r\n');
  await pause(20);
  assert.equal(gpus.latest(), undefined, 'half a reading');
  smi.started[0].say('2, Two, [N/A], 0, 4096\r\n2, One, 20');
  await until(() => gpus.latest() !== undefined);
  assert.deepEqual(gpus.latest()?.map((g) => [g.name, g.load, g.vramTotal]), [['One', 0.1, 8 * GB], ['Two', null, 4 * GB]]);
  smi.started[0].say(', 1024, 8192\r\n2, Two, [N/A], 0, 4096\r\n');
  await until(() => gpus.latest()?.[0].load === 0.2);
  assert.equal(first, 1);
  assert.equal(gpus.latest(Date.now() + 60_000), undefined, 'an old reading is none');
  gpus.stop();
  assert.deepEqual([smi.started[0].killed, gpus.latest(), gpus.waiting()], [true, undefined, false]);
});

test('without nvidia-smi: looked for where old drivers put it, then said to be missing, and not started again at each opening', () => {
  const smi = fakeSmi();
  let first = 0;
  const gpus = new GpuFollower(() => first++, smi.start, ['nvidia-smi', 'old/nvidia-smi']);
  gpus.follow();
  smi.started[0].end('ENOENT');
  assert.deepEqual([smi.started.map((s) => s.file), gpus.waiting()], [['nvidia-smi', 'old/nvidia-smi'], true]);
  smi.started[1].end('ENOENT');
  assert.deepEqual([gpus.latest(), first], [null, 1]);
  gpus.stop();
  gpus.follow();
  assert.deepEqual([smi.started.length, gpus.latest()], [2, null]);
  gpus.stop();
});

test('an nvidia-smi that stays and says nothing is ended, then started again a minute later; a computer that slept is not taken for it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const smi = fakeSmi();
  const gpus = new GpuFollower(() => undefined, smi.start, ['nvidia-smi']);
  gpus.follow();
  t.mock.timers.tick(5_000);
  assert.deepEqual([smi.started[0].killed, gpus.waiting(), gpus.latest()], [false, false, null], 'no first answer: said so, still waited for');
  t.mock.timers.tick(10_000);
  assert.deepEqual([smi.started[0].killed, gpus.latest()], [true, null]);
  t.mock.timers.tick(60_000);
  assert.equal(smi.started.length, 1, 'killed but not ended (its driver holds it): no second one beside it');
  smi.started[0].end();
  t.mock.timers.tick(60_000);
  assert.equal(smi.started.length, 2);
  // The one started again is watched as well, and ends with the panel.
  t.mock.timers.tick(15_000);
  assert.equal(smi.started[1].killed, true);
  smi.started[1].end();
  gpus.stop();
  t.mock.timers.tick(600_000);
  assert.equal(smi.started.length, 2, 'not followed any more: nothing starts');
});

test('an nvidia-smi that answers is never taken for a silent one', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const smi = fakeSmi();
  const gpus = new GpuFollower(() => undefined, smi.start, ['nvidia-smi']);
  gpus.follow();
  for (let i = 1; i <= 6; i++) {
    smi.started[0].say(`1, One, ${i}, 1024, 8192\n`);
    await until(() => gpus.latest()?.[0].load === i / 100);
    t.mock.timers.tick(10_000);
  }
  assert.deepEqual([smi.started.length, smi.started[0].killed], [1, false]);
  gpus.stop();
});

function history(over: { io?: () => Promise<IoCounters | null>; lingerMs?: number; ioWaitMs?: number } = {}) {
  const state = { cpu: 0.101, ram: 4 * GB, gpus: [card] as GpuView[] | null | undefined, readings: 0, followed: 0, stopped: 0 };
  const gauges: MachineView[] = [];
  const sent: MachineHistoryView[] = [];
  const one = new MachineHistory((m) => gauges.push(m), (v) => sent.push(v), {
    glance: () => ({ at: Date.now(), cpu: state.cpu, cores: 8, ramUsed: state.ram, ramTotal: 32 * GB, gpus: null, ...(state.readings++, {}) }),
    io: over.io ?? (async () => null),
    gpus: { latest: () => state.gpus, waiting: () => state.gpus === undefined, follow: () => void state.followed++, stop: () => void state.stopped++ },
    everyMs: 10,
    lingerMs: over.lingerMs ?? 40,
    ioWaitMs: over.ioWaitMs,
  });
  return { one, state, gauges, sent };
}

test('recorded all the time, told only while the panel is open: the history at once, then each reading', async () => {
  const { one, state, gauges, sent } = history();
  one.start();
  await until(() => state.readings > 5);
  assert.deepEqual([sent.length, gauges.length, state.followed], [0, 0, 0], 'the panel is closed: no card is asked');
  one.watch(true);
  assert.equal(state.followed, 1);
  assert.equal(sent[0].reset, true);
  assert.ok(sent[0].points.length > 4);
  await until(() => sent.length > 4);
  assert.ok(sent.slice(1).every((v) => !v.reset && v.points.length === 1));
  assert.deepEqual(sent.at(-1)?.cards, [{ name: 'GPU', vramTotal: 8 * GB }]);
  assert.deepEqual(sent.at(-1)?.points[0].gpus, [{ load: 0.5, vram: 2 * GB }]);
  assert.equal(gauges.length, 1, 'the same gauges travel once');
  state.cpu = 0.104;
  const before = sent.length;
  await until(() => sent.length > before + 3);
  assert.equal(gauges.length, 1, 'shown the same: 10 %');
  state.cpu = 0.42;
  await until(() => gauges.length === 2);
  one.watch(false);
  const told = sent.length;
  await until(() => state.stopped === 1);
  assert.equal(sent.length, told);
  one.stop();
  const { readings } = state;
  await pause(40);
  assert.equal(state.readings, readings);
});

test('closed and opened again soon, the cards are followed all along', async () => {
  const { one, state } = history({ lingerMs: 60 });
  one.start();
  one.watch(true);
  one.watch(false);
  one.watch(true);
  await pause(120);
  assert.equal(state.stopped, 0);
  one.stop();
  assert.equal(state.stopped, 1);
});

test('the gauges wait for the cards’ first answer, so as not to say there is none', async () => {
  const { one, state, gauges } = history();
  state.gpus = undefined;
  one.start();
  one.watch(true);
  await until(() => state.readings > 5);
  assert.equal(gauges.length, 0);
  state.gpus = null;
  await until(() => gauges.length === 1);
  assert.equal(gauges[0].gpus, null);
  one.stop();
});

test('one request for the counters at a time; a system that refuses leaves the cores and the RAM', async () => {
  let asked = 0;
  let running = 0;
  const { one, sent } = history({
    io: async () => {
      asked++;
      assert.equal(++running, 1);
      await pause(40);
      running--;
      throw new Error('refused');
    },
  });
  one.start();
  one.watch(true);
  await pause(200);
  one.stop();
  assert.ok(asked >= 2 && asked <= 6, `${asked}`);
  const p = sent.at(-1)?.points[0];
  assert.deepEqual([p?.disk, p?.net, p?.paging, p?.cpu], [null, null, null, 0.101]);
});

test('a system stuck or slow to start holds up neither the gauges nor the curves of the cores and the RAM', async () => {
  let asked = 0;
  let answer: (io: IoCounters) => void = () => undefined;
  const { one, state, gauges, sent } = history({ ioWaitMs: 30, io: () => new Promise((ok) => (asked++, (answer = ok))) });
  one.start();
  one.watch(true);
  assert.equal(gauges.length, 1, 'the gauges do not wait at all');
  await until(() => sent.length > 6);
  assert.equal(asked, 1, 'not asked again while it has not answered');
  assert.ok(state.readings >= 6);
  assert.deepEqual([sent.at(-1)?.points[0].cpu, sent.at(-1)?.points[0].disk], [0.101, null]);
  // It answers in the end: its counters serve from then on.
  for (const [n, read] of [0, 500, 1000].entries()) {
    await until(() => asked === n + 1);
    answer({ at: 1_000 * (n + 1), disks: { 0: [read, read / 2] }, nets: null, paging: null });
  }
  await until(() => sent.some((v) => v.points.some((p) => p.disk)));
  assert.deepEqual(sent.flatMap((v) => v.points).find((p) => p.disk)?.disk, [500, 250]);
  one.stop();
});

test('the clock set back does not freeze the share of the cores', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000_000 });
  const machine = new Machine();
  t.mock.timers.setTime(1_000_000);
  // Some work, for the counters of the cores to move.
  for (const end = performance.now() + 60; performance.now() < end; );
  const { cpu } = machine.glance();
  assert.ok(cpu !== null && cpu >= 0 && cpu <= 1, String(cpu));
});

test('a heavy job takes the cards’ figures from who follows them, and starts no nvidia-smi meanwhile', async () => {
  let started = 0;
  const machine = new Machine({
    smi: async () => {
      started++;
      return { out: 'One, 10, 1024, 8192' };
    },
  });
  machine.liveGpus = () => [card];
  assert.deepEqual([(await machine.sample(0)).gpus, started], [[card], 0]);
  assert.equal(machine.glance().gpus, null);
  assert.equal(machine.latest()?.gpus?.[0].name, 'GPU', 'a glance does not replace the last full reading');
  machine.liveGpus = () => undefined;
  await pause(5);
  assert.deepEqual([(await machine.sample(0)).gpus?.[0].name, started], ['One', 1]);
});

test('Windows itself: the helper reads the drives and the pages, and its counters only go up', { skip: process.platform !== 'win32' }, async () => {
  const jobs = new WinJobs();
  try {
    assert.equal(await jobs.io(), null, 'asking for the counters does not start the helper');
    jobs.warm();
    const a = parseWinIo(await jobs.io());
    await pause(300);
    const b = parseWinIo(await jobs.io());
    assert.ok(a && b);
    assert.ok(b.at - a.at >= 250 && b.at - a.at < 30_000, `${b.at - a.at} ms`);
    assert.ok(a.disks && b.disks && a.paging && b.paging);
    for (const [id, [read, written]] of Object.entries(a.disks)) assert.ok(read >= 0 && written >= 0 && b.disks[id][0] >= read && b.disks[id][1] >= written);
    assert.ok(Object.values(a.disks).some(([read]) => read > 0));
    for (const [id, [down, up]] of Object.entries(a.nets ?? {})) assert.ok((b.nets?.[id][0] ?? -1) >= down && (b.nets?.[id][1] ?? -1) >= up);
    jobs.stop();
    assert.equal(await jobs.io(), null, 'nor starts it again once it is gone');
    assert.ok(await jobs.procs(), 'a command that needs it still does');
  } finally {
    jobs.stop();
  }
});
