import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig } from './config';

test('the seasonal decoration is on by default, can be switched off, and an odd value keeps it on', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-season-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.seasonDecor, true);
  assert.equal(applyPatch(cfg, { seasonDecor: false }), null);
  assert.equal(cfg.seasonDecor, false);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, seasonDecor: false }));
  assert.equal(loadConfig(dir, 'en').seasonDecor, false);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, seasonDecor: 'no' }));
  assert.equal(loadConfig(dir, 'en').seasonDecor, true);
});
