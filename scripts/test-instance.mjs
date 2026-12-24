// A test AI Box the user drives by hand, beside the real one (docs/test-instance.md): its own data folder, its master
// in an empty sandbox, the speedrun cards and the plugin rules of the fixtures, "TEST" in its title and window, open on
// screen (the second screen when there is one) without taking the focus, and detached from whoever launched it.
//   node scripts/test-instance.mjs [--data <dir>] [--sandbox <dir>] [--label TEST] [--screen secondary|main] [--reset] [--services] [--dictation] [--real-agents] [--debug-port <n>] [--dry-run]
// Without --reset an existing data folder is reopened as it is (cards answered, rules changed). --services fills the
// Services panel (scripts/ui-fixtures/services-seed.mjs). --dictation carries the
// real AI Box's dictation over: its settings and its key, still encrypted (scripts/testInstanceDictation.mjs). Its agents
// are stand-ins that answer one fixed line; --real-agents starts the real ones, on the user's account. Run from
// the checkout to test: the instance runs its dist/, built here first when the sources changed. --debug-port opens
// Chromium's debugging port, on this computer only, for a script to drive and capture the window. --dry-run prepares the
// folder and prints the command, without opening anything.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtStamp, sourceStamp } from './sourceStamp.mjs';
import { carryDictation } from './testInstanceDictation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const data = resolve(opt('data', join(homedir(), 'aibox-test-data')));
const sandbox = resolve(opt('sandbox', join(homedir(), 'aibox-test-sandbox')));
const label = opt('label', 'TEST').replace(/[^\w.-]/g, '').slice(0, 24) || 'TEST';
const screen = opt('screen', 'secondary') === 'main' ? 'main' : 'secondary';
const debugPort = Number(opt('debug-port', '0'));
const dryRun = args.includes('--dry-run');
const fail = (m) => {
  console.error(`test-instance: ${m}`);
  process.exit(1);
};

// Never the real instance's folder (main.ts: <appData>/claude-hub).
const appData = process.env.APPDATA ?? (process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : join(homedir(), '.config'));
if (data.toLowerCase() === join(appData, 'claude-hub').toLowerCase()) fail(`${data} is the real AI Box's data folder`);
// Built here, like ui.mjs: the app then finds its build fresh and never rebuilds and restarts itself.
if (builtStamp(root) !== sourceStamp(root)) {
  const b = spawnSync(process.execPath, ['build.mjs'], { cwd: root, encoding: 'utf8' });
  if (b.status !== 0) fail(`build failed:\n${`${b.stdout}${b.stderr}`.slice(-2000)}`);
  console.log('built');
}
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
    // Never on its own: a checkout off main is refused anyway (updateLogic.ts).
    updates: 'ask',
    speedrun: true,
    workspaces: [sandbox],
    mainRepos: [],
    allowAllFolders: false,
    team: [post('r-aaaaaaaa', 'front'), post('r-bbbbbbbb', 'back')],
    pluginRules: rules,
  };
  writeFileSync(join(data, 'config.json'), JSON.stringify(config, null, 2));
  console.log(`data: ${data} (9 cards, rules for ${Object.keys(rules).join(', ')})`);
} else console.log(`data: ${data} (kept)`);

if (args.includes('--services')) {
  const seeded = spawnSync(process.execPath, [join(root, 'scripts', 'ui-fixtures', 'services-seed.mjs'), data, sandbox], { cwd: root, encoding: 'utf8' });
  if (seeded.status !== 0) fail(`--services: ${seeded.stderr || seeded.stdout}`);
  console.log(seeded.stdout.trim());
}

if (args.includes('--dictation')) {
  try {
    console.log(carryDictation(join(appData, 'claude-hub'), data));
  } catch (e) {
    fail(`--dictation: ${e instanceof Error ? e.message : e}`);
  }
}

// Started like the real instance (`electron <checkout>`), the settings as switches: nothing to pass through the
// environment, so no shell and no console window in between.
const electron = createRequire(join(root, 'package.json'))('electron');
const argv = [root, `--user-data-dir=${data}`, `--aibox-label=${label}`, `--aibox-screen=${screen}`, ...(args.includes('--real-agents') ? ['--aibox-real-agents'] : []), ...(debugPort > 0 ? [`--remote-debugging-port=${debugPort}`] : [])];
const quote = (a) => (/[\s"]/.test(a) ? `"${a}"` : a);
const line = [electron, ...argv].map(quote).join(' ');

if (process.platform === 'win32') {
  // Double-click it to open the instance again (its console closes at once).
  const cmd = join(data, 'ouvrir.cmd');
  writeFileSync(cmd, ['@echo off', 'set ELECTRON_RUN_AS_NODE=', `start "" ${line}`, ''].join('\r\n'));
  if (line.length > 261) fail(`command longer than a scheduled task takes (${line.length} > 261): shorter folders`);
  if (dryRun) {
    console.log(`dry run, would open: ${line}`);
    process.exit(0);
  }
  // Started by the Task Scheduler, in the user's session: outside the launcher's job object, which a hub session closes
  // with everything in it, and with the user's own environment rather than the launcher's.
  const task = `AI Box ${label} ${Date.now()}`;
  const run = (a) => spawnSync('schtasks', a, { encoding: 'utf8' });
  const made = run(['/Create', '/TN', task, '/TR', line, '/SC', 'ONCE', '/ST', '23:59', '/IT', '/F']);
  if (made.status !== 0) fail(`schtasks /Create: ${made.stderr || made.stdout}`);
  const started = run(['/Run', '/TN', task]);
  // The task has started the program (or failed): it is not needed any more.
  setTimeout(() => run(['/Delete', '/TN', task, '/F']), 5000);
  if (started.status !== 0) fail(`schtasks /Run: ${started.stderr || started.stdout}`);
  console.log(`opened: window "AI Box · ${label}" (again: ${cmd})`);
} else {
  if (dryRun) {
    console.log(`dry run, would open: ${line}`);
    process.exit(0);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, argv, { cwd: root, env, detached: true, stdio: 'ignore' });
  child.unref();
  console.log(`opened: pid ${child.pid}, window "AI Box · ${label}"`);
}
