import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isLifecycle, LIFECYCLE_DEFAULTS, pingCap, sleepMinOf } from '../shared/lifecycle';
import { normalizeRole } from '../shared/team';
import { applyPatch, loadConfig } from './config';
import { masterPrompt } from './prompts';

// The session timers the user may set: what they are worth untouched, what a setting changes, what is refused.

const inTemp = <T>(fn: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-life-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('untouched, the timers are the ones the hub always had', () => {
  assert.deepEqual(LIFECYCLE_DEFAULTS, { sleepMin: 5, closeMin: 15, staleHours: 4, keepAlive: { master: 10, worker: 4, post: 1 }, masterKeepAliveRecent: false });
  inTemp((dir) => {
    const cfg = loadConfig(dir, 'en');
    assert.deepEqual(cfg.lifecycle, LIFECYCLE_DEFAULTS);
    assert.deepEqual((['master', 'worker', 'post', 'instance'] as const).map((role) => pingCap(cfg.lifecycle, role)), [10, 4, 1, 1]);
    const prompt = masterPrompt(cfg);
    assert.match(prompt, /a permanent worker after 5 min without activity/);
    assert.match(prompt, /an ad-hoc one after 15 min/);
  });
});

test('a config file written before the setting existed reads with the defaults', () => {
  inTemp((dir) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 3, language: 'en', workersNotion: true }));
    const cfg = loadConfig(dir, 'en');
    assert.equal(cfg.workersNotion, true, 'the file was read');
    assert.deepEqual(cfg.lifecycle, LIFECYCLE_DEFAULTS);
  });
});

test('a patch sets the timers; one value out of range refuses the whole of it', () => {
  inTemp((dir) => {
    const cfg = loadConfig(dir, 'en');
    const set = { sleepMin: 20, closeMin: 45, staleHours: 8, keepAlive: { master: 3, worker: 0, post: 2 }, masterKeepAliveRecent: true };
    assert.equal(applyPatch(cfg, { lifecycle: set }), null);
    assert.deepEqual(cfg.lifecycle, set);
    assert.deepEqual((['master', 'worker', 'post', 'instance'] as const).map((role) => pingCap(cfg.lifecycle, role)), [3, 0, 2, 2]);
    assert.match(masterPrompt(cfg), /a permanent worker after 20 min without activity, an ad-hoc one after 45 min/);
    assert.equal(applyPatch(cfg, { lifecycle: { ...set, sleepMin: 0 } }), 'lifecycle');
    assert.equal(applyPatch(cfg, { lifecycle: { ...set, keepAlive: { ...set.keepAlive, master: 21 } } }), 'lifecycle');
    assert.deepEqual(cfg.lifecycle, set, 'a refused patch changes nothing');
  });
  assert.equal(isLifecycle({ ...LIFECYCLE_DEFAULTS, staleHours: 1.5 }), false);
  assert.equal(isLifecycle({ ...LIFECYCLE_DEFAULTS, masterKeepAliveRecent: 'yes' }), false);
});

test('a post sleeps after its own time when it has one, else after the setting', () => {
  assert.equal(sleepMinOf(LIFECYCLE_DEFAULTS, null), 5);
  assert.equal(sleepMinOf(LIFECYCLE_DEFAULTS, {}), 5);
  assert.equal(sleepMinOf(LIFECYCLE_DEFAULTS, { sleepMin: 30 }), 30);
  assert.equal(sleepMinOf(LIFECYCLE_DEFAULTS, { sleepMin: 0 }), 5);
  assert.equal(normalizeRole({ name: 'qa', sleepMin: 30 }).sleepMin, 30);
  assert.equal('sleepMin' in normalizeRole({ name: 'qa', sleepMin: 9999 }), false);
  assert.equal('sleepMin' in normalizeRole({ name: 'qa' }), false);
});
