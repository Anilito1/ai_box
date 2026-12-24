import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { blockerFor, StayAwake, type BlockerType } from './awake';
import { applyPatch, loadConfig, saveConfig } from './config';

/** The system's blockers: those held, and what was taken and let go, in order. */
function power() {
  const held = new Map<number, BlockerType>();
  const log: string[] = [];
  let next = 0;
  return {
    log,
    now: () => [...held.values()],
    start(type: BlockerType) {
      held.set(next, type);
      log.push(`+${type}`);
      return next++;
    },
    stop(id: number) {
      assert.ok(held.has(id), 'only a blocker held is let go');
      log.push(`-${held.get(id)}`);
      held.delete(id);
    },
  };
}

test('the setting holds the screens, a long job the computer alone, neither nothing', () => {
  assert.equal(blockerFor({ setting: false, longJob: false }), null);
  assert.equal(blockerFor({ setting: false, longJob: true }), 'prevent-app-suspension');
  assert.equal(blockerFor({ setting: true, longJob: false }), 'prevent-display-sleep');
  assert.equal(blockerFor({ setting: true, longJob: true }), 'prevent-display-sleep');
});

test('setting off: only a long job holds the computer, as before', () => {
  const p = power();
  const awake = new StayAwake(p);
  awake.set({ setting: false });
  assert.deepEqual(p.log, []);
  awake.set({ longJob: true });
  assert.deepEqual(p.now(), ['prevent-app-suspension']);
  awake.set({ longJob: false });
  assert.deepEqual(p.now(), []);
});

test('setting on at the start: held with no job, and a long job that ends does not let it go', () => {
  const p = power();
  const awake = new StayAwake(p);
  awake.set({ setting: true });
  assert.deepEqual(p.now(), ['prevent-display-sleep']);
  awake.set({ longJob: true });
  awake.set({ longJob: false });
  assert.deepEqual(p.log, ['+prevent-display-sleep'], 'the same one all along');
});

test('switched during a long job: never a moment without a blocker, and the job keeps its own', () => {
  const p = power();
  const awake = new StayAwake(p);
  awake.set({ longJob: true });
  awake.set({ setting: true });
  assert.deepEqual(p.now(), ['prevent-display-sleep']);
  awake.set({ setting: false });
  assert.deepEqual(p.now(), ['prevent-app-suspension']);
  assert.deepEqual(p.log, ['+prevent-app-suspension', '+prevent-display-sleep', '-prevent-app-suspension', '+prevent-app-suspension', '-prevent-display-sleep']);
  awake.set({ longJob: false });
  assert.deepEqual(p.now(), []);
});

test('saved again without a change: the blocker is not taken twice', () => {
  const p = power();
  const awake = new StayAwake(p);
  awake.set({ setting: true });
  awake.set({ setting: true });
  assert.equal(p.log.length, 1);
});

test('the app closes: let go, and what is said on the way out takes nothing again', () => {
  const p = power();
  const awake = new StayAwake(p);
  awake.set({ setting: true, longJob: true });
  awake.release();
  assert.deepEqual(p.now(), []);
  awake.set({ longJob: true });
  awake.release();
  assert.deepEqual(p.now(), []);
});

test('the setting: off by default and in an older file, saved, read back, only true or false', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-awake-'));
  try {
    assert.equal(loadConfig(dir, 'en').keepAwake, false);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, seasonDecor: false }));
    const cfg = loadConfig(dir, 'en');
    assert.equal(cfg.keepAwake, false);
    assert.equal(applyPatch(cfg, { keepAwake: true }), null);
    saveConfig(dir, cfg);
    assert.equal(loadConfig(dir, 'en').keepAwake, true);
    assert.equal(applyPatch(cfg, { keepAwake: 'yes' as unknown as boolean }), 'keepAwake');
    assert.equal(cfg.keepAwake, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
