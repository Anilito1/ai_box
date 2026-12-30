import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig } from './config';

test('the steps show by default, also in a settings file from before the option; switched off, they stay off', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-steps-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (raw: object) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, ...raw }));
  file({ seasonDecor: false });
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.showSteps, true);
  assert.equal(applyPatch(cfg, { showSteps: false }), null);
  assert.equal(cfg.showSteps, false);
  assert.equal(applyPatch(cfg, { showSteps: 'no' } as never), 'showSteps');
  file({ showSteps: false });
  assert.equal(loadConfig(dir, 'en').showSteps, false);
});
