import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig, saveConfig } from './config';

const withDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-alerts-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('sounds and notifications start switched off', () =>
  withDir((dir) => {
    assert.equal(loadConfig(dir, 'en').alerts.enabled, false);
  }));

test('a config saved before the switch existed stays off', () =>
  withDir((dir) => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ alerts: { permissionSound: true, answerSound: false, notifications: true } }));
    const cfg = loadConfig(dir, 'en');
    assert.equal(cfg.alerts.enabled, false);
    assert.equal(cfg.alerts.answerSound, false);
  }));

test('the switch is saved and read back, the other choices untouched', () =>
  withDir((dir) => {
    const cfg = loadConfig(dir, 'en');
    assert.equal(applyPatch(cfg, { alerts: { enabled: true } }), null);
    assert.deepEqual(cfg.alerts, { enabled: true, permissionSound: true, answerSound: true, notifications: true });
    saveConfig(dir, cfg);
    assert.equal(loadConfig(dir, 'en').alerts.enabled, true);
    assert.equal(applyPatch(cfg, { alerts: { enabled: 'yes' as unknown as boolean } }), 'alerts.enabled');
  }));
