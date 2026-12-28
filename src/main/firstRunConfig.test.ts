import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';

// The folder a new install proposes; the first run no longer asks for the permission mode, which stays the prudent one.

test('a new install works in the system\'s Desktop, whatever its name, not in the whole home folder', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-first-'));
  const home = process.env.HOME;
  t.after(() => {
    process.env.HOME = home;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.HOME = join(dir, 'home');
  if (homedir() !== process.env.HOME) return t.skip('this system does not take the home folder from HOME');
  const desktop = join(dir, 'home', 'Bureau');
  mkdirSync(desktop, { recursive: true });
  assert.deepEqual(loadConfig(dir, 'fr', desktop).workspaces, [desktop]);
  assert.deepEqual(loadConfig(dir, 'fr', join(dir, 'gone')).workspaces, [homedir()]);
  mkdirSync(join(dir, 'home', 'code'));
  assert.deepEqual(loadConfig(dir, 'fr', desktop).workspaces, [join(dir, 'home', 'code')], 'a folder of code first');
  assert.equal(loadConfig(dir, 'fr', desktop).permissionMode, '', 'each program keeps asking as its own settings say');
  // An install already set up keeps its folders.
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 3, onboarded: true, workspaces: [join(dir, 'home')] }));
  assert.deepEqual(loadConfig(dir, 'fr', desktop).workspaces, [join(dir, 'home')]);
});
