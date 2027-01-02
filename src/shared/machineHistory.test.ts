import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoTop, changeRate, digitsFor, GAP_MS, ioRates, KEEP_POINTS, recent, Ring, roundUp, unitFor, type IoCounters } from './machineHistory';
import { GB } from './services';

const MB = 1024 ** 2;
const MBIT = 1e6 / 8;
const io = (at: number, over: Partial<IoCounters> = {}): IoCounters => ({ at, disks: null, nets: null, paging: null, ...over });

test('the history keeps its last values, oldest first, and never grows past its size', () => {
  const ring = new Ring<number>(3);
  assert.deepEqual([ring.list(), ring.last(), ring.length], [[], undefined, 0]);
  ring.push(1);
  ring.push(2);
  assert.deepEqual([ring.list(), ring.last()], [[1, 2], 2]);
  ring.push(3);
  assert.deepEqual([ring.list(), ring.last()], [[1, 2, 3], 3]);
  ring.push(4);
  ring.push(5);
  assert.deepEqual([ring.list(), ring.last(), ring.length], [[3, 4, 5], 5, 3]);
  assert.equal(KEEP_POINTS, 451, 'fifteen minutes, both ends');
});

test('the clock set back: the readings of before that are still to come are dropped, and time only goes forward', () => {
  const at = (...times: number[]) => times.map((t) => ({ at: t }));
  assert.deepEqual(recent(at(0, 2, 4, 6), 4), at(2, 4, 6));
  assert.deepEqual(recent([], 4), []);
  assert.deepEqual(recent(at(3600, 3602, 3604, 10), 900), at(10), 'an hour back: one reading left, not joined to the others');
  assert.deepEqual(recent(at(3600, 3602, 10, 12, 14), 900), at(10, 12, 14));
  assert.deepEqual(recent(at(94, 96, 98, 100, 97, 99, 101), 900), at(94, 96, 97, 99, 101), 'a small correction, seen after it was passed');
  assert.deepEqual(recent(at(5, 5), 900), at(5));
});

test('a rate is what was counted between two readings, over the time really elapsed', () => {
  const r = ioRates(
    io(1_000, { disks: { 0: [100 * MB, 0], 1: [0, 50 * MB] }, nets: { 5: [0, 0] }, paging: [10, 10] }),
    io(3_500, { disks: { 0: [125 * MB, 0], 1: [0, 60 * MB] }, nets: { 5: [25, 50] }, paging: [10, 260] }),
  );
  assert.deepEqual(r, { disk: [10 * MB, 4 * MB], net: [10, 20], paging: [0, 100] });
});

test('a drive plugged in or out, a counter gone back: no false peak', () => {
  const before = io(0, { disks: { 0: [1000, 1000], 1: [5000, 5000] }, paging: [2 ** 32 - 1, 0] });
  const r = ioRates(before, io(1_000, { disks: { 0: [1100, 1000], 2: [9e12, 9e12] }, paging: [3, 0] }));
  assert.deepEqual(r, { disk: [100, 0], net: null, paging: null });
  assert.equal(ioRates(before, io(1_000, { disks: { 3: [1, 1] } })).disk, null, 'no drive in both');
  assert.equal(ioRates(before, io(1_000, { disks: {} })).disk, null);
});

test('readings too close, or with a sleep of the computer in between, give no rate', () => {
  const at = (ms: number) => ioRates(io(0, { nets: { 1: [0, 0] } }), io(ms, { nets: { 1: [1000, 0] } })).net;
  assert.equal(at(50), null);
  assert.equal(at(GAP_MS + 1), null);
  assert.equal(at(-1_000), null, 'the clock went back');
  assert.deepEqual(at(2_000), [500, 0]);
});

test('the RAM taken or given back per second is signed', () => {
  assert.equal(changeRate({ at: 0, value: 4 * GB }, { at: 2_000, value: 5 * GB }), GB / 2);
  assert.equal(changeRate({ at: 0, value: 5 * GB }, { at: 2_000, value: 4 * GB }), -GB / 2);
  assert.equal(changeRate({ at: 0, value: 1 }, { at: 0, value: 2 }), null);
});

test('each measure has its unit, and a rate goes up to the giga', () => {
  assert.equal(unitFor('share', 0.4).key, 'percent');
  assert.equal(unitFor('size', 100).key, 'gb');
  assert.equal(unitFor('bytes', 999 * MB).key, 'mbs');
  assert.equal(unitFor('bytes', -2 * GB).key, 'gbs');
  assert.equal(unitFor('bits', 940 * MBIT).key, 'mbits');
  assert.equal(unitFor('bits', 2500 * MBIT).key, 'gbits');
  assert.equal(940 * MBIT / unitFor('bits', 940 * MBIT).per, 940);
});

test('figures keep one digit where it says something', () => {
  assert.deepEqual([0, 0.04, 3.21, 9.96, 250].map((v) => digitsFor('bytes', v)), [0, 0, 1, 0, 0]);
  assert.equal(digitsFor('size', 31.9), 1);
  assert.equal(digitsFor('share', 4.2), 0);
});

test('an automatic scale stops at a round figure in the unit shown, above its floor', () => {
  assert.deepEqual([0.3, 1, 1.01, 3, 7, 10, 420].map(roundUp).map((v) => Number(v.toFixed(6))), [0.5, 1, 2, 5, 10, 10, 500]);
  assert.equal(autoTop('bytes', [], 1), MB, 'nothing yet');
  assert.equal(autoTop('bytes', [0.2 * MB], 1), MB);
  assert.equal(autoTop('bytes', [3 * MB, 132 * MB], 1), 200 * MB);
  assert.equal(autoTop('bytes', [-132 * MB], 50), 200 * MB, 'the largest way, up or down');
  assert.equal(autoTop('bytes', [1.4 * GB], 1), 2 * GB);
  assert.equal(autoTop('bits', [37 * MBIT], 1), 50 * MBIT);
  assert.equal(autoTop('bits', [1100 * MBIT], 1), 2000 * MBIT);
  for (const v of [0.1, 1, 9, 99, 999, 1001, 5000]) assert.ok(autoTop('bytes', [v * MB], 1) >= v * MB, `${v} fits`);
});
