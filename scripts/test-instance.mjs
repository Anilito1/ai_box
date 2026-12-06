// A test AI Box the user drives by hand, beside the real one (docs/test-instance.md): its own data folder, its master
// in an empty sandbox, the speedrun cards and the plugin rules of the fixtures, "TEST" in its title and window, open on
// screen (the second screen when there is one) and detached from whoever launched it, until the user closes it.
//   node scripts/test-instance.mjs [--data <dir>] [--sandbox <dir>] [--label TEST] [--screen secondary|main] [--reset]
// Without --reset an existing data folder is reopened as it is (cards answered, rules changed). Run from the checkout
// to test, built (npm run build): the instance runs this checkout's dist/.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const data = resolve(opt('data', join(homedir(), 'aibox-test-data')));
const sandbox = resolve(opt('sandbox', join(homedir(), 'aibox-test-sandbox')));
const label = opt('label', 'TEST').replace(/[^\w .-]/g, '').slice(0, 24) || 'TEST';
const screen = opt('screen', 'secondary');
const fail = (m) => {
  console.error(`test-instance: ${m}`);
  process.exit(1);
};

// Never the real instance's folder (main.ts: <appData>/claude-hub).
const appData = process.env.APPDATA ?? (process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config'));
if (resolve(data).toLowerCase() === join(appData, 'claude-hub').toLowerCase()) fail(`${data} is the real AI Box's data folder`);
if (!existsSync(join(root, 'dist', 'main.mjs'))) fail('not built: npm run build first');
mkdirSync(sandbox, { recursive: true });

if (args.includes('--reset') || !existsSync(join(data, 'config.json'))) {
  // The cards: real rows of the decisions table (the seed empties the folder first).
  const seeded = spawnSync(process.execPath, [join(root, 'scripts', 'ui-fixtures', 'speedrun-seed.mjs'), data], { cwd: root, encoding: 'utf8' });
  if (seeded.status !== 0) fail(`seed failed: ${seeded.stderr || seeded.stdout}`);
  const { rules } = JSON.parse(readFileSync(join(root, 'scripts', 'ui-fixtures', 'plugin-governance.json'), 'utf8'));
  // The two posts the rules name (the fixture's ids), working in the sandbox like the master.
  const post = (id, name) => ({ id, name, description: `Poste de test ${name}`, instructions: '', folders: [sandbox], model: '', effort: '', ultracode: false, mode: '', account: '', enabled: true });
  const config = {
    // The current format: a file without it is read as a first-version one (every session in bypass, on the Desktop).
    version: 2,
    onboarded: true,
    language: 'fr',
    // The real master keeps the phone.
    masterRemote: false,
    speedrun: true,
    speedrunGroup: 'none',
    workspaces: [sandbox],
    mainRepos: [],
    allowAllFolders: false,
    team: [post('r-aaaaaaaa', 'front'), post('r-bbbbbbbb', 'back')],
    pluginRules: rules,
  };
  writeFileSync(join(data, 'config.json'), JSON.stringify(config, null, 2));
  console.log(`data: ${data} (9 cards, rules for ${Object.keys(rules).join(', ')})`);
} else console.log(`data: ${data} (kept)`);

const electron = createRequire(join(root, 'package.json'))('electron');
// ui-entry.cjs: no system keychain, like every isolated instance. The environment is set here, not inherited.
const env = { AI_BOX_LABEL: label, AI_BOX_SCREEN: screen };
if (process.platform === 'win32') {
  // Double-click it to open the instance again.
  const cmd = join(data, 'ouvrir.cmd');
  writeFileSync(
    cmd,
    ['@echo off', `cd /d "${root}"`, ...Object.entries(env).map(([k, v]) => `set "${k}=${v}"`), 'set ELECTRON_RUN_AS_NODE=', `start "" "${electron}" scripts\\ui-entry.cjs "--user-data-dir=${data}"`, ''].join('\r\n'),
  );
  // Started by the Task Scheduler, in the user's session: outside the launcher's job object, which a hub session closes
  // with everything in it, and with the user's own environment rather than the launcher's.
  const task = `AI Box ${label} ${Date.now()}`;
  const run = (a) => spawnSync('schtasks', a, { encoding: 'utf8' });
  const made = run(['/Create', '/TN', task, '/TR', `"${cmd}"`, '/SC', 'ONCE', '/ST', '23:59', '/IT', '/F']);
  if (made.status !== 0) fail(`schtasks /Create: ${made.stderr || made.stdout}`);
  const started = run(['/Run', '/TN', task]);
  // The task has started the command (or failed): it is not needed any more.
  setTimeout(() => run(['/Delete', '/TN', task, '/F']), 5000);
  if (started.status !== 0) fail(`schtasks /Run: ${started.stderr || started.stdout}`);
  console.log(`opened: "${process.env.USERNAME}" session, window "AI Box · ${label}" (again: ${cmd})`);
} else {
  const { spawn } = await import('node:child_process');
  const child = spawn(electron, ['scripts/ui-entry.cjs', `--user-data-dir=${data}`], { cwd: root, env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '' }, detached: true, stdio: 'ignore' });
  child.unref();
  console.log(`opened: pid ${child.pid}, window "AI Box · ${label}"`);
}
