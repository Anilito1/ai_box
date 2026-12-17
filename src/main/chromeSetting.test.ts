import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { remoteCapable } from '../shared/remote';
import { applyPatch, loadConfig } from './config';

test('Claude in Chrome is on by default, can be switched off, and an odd value keeps it on', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-chrome-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.claudeInChrome, true);
  assert.equal(applyPatch(cfg, { claudeInChrome: false }), null);
  assert.equal(cfg.claudeInChrome, false);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, claudeInChrome: false }));
  assert.equal(loadConfig(dir, 'en').claudeInChrome, false);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, claudeInChrome: 'no' }));
  assert.equal(loadConfig(dir, 'en').claudeInChrome, true);
});

test('only a claude.ai sign-in can reach the extension', () => {
  assert.equal(remoteCapable('claude', 'api-key'), true);
  assert.equal(remoteCapable('default', 'claude-code'), true);
  assert.equal(remoteCapable('default', 'api-key'), false);
  assert.equal(remoteCapable('anthropic-compatible', 'claude-code'), false);
  assert.equal(remoteCapable('anthropic-key', 'claude-code'), false);
});
