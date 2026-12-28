// CI (.github/workflows/app.yml): the built app started as a user starts it, with stand-in agents, on a fresh data folder.
//   node ci-app.mjs start <checkout> <out>                   first launch, a message, a capture, the app quits
//   node ci-app.mjs update <checkout> <from> <to> <out>      a copy at <from> updated to <to> by the app's own updater,
//                                                            then once more with a changed lockfile (the helper path)
// <out> receives the captures and the logs. The script may run from outside <checkout>: it takes its packages from it.
// The copy it updates weighs close to 1 GB: it goes to the runner's or the session's disk, never to /tmp (in memory on
// many Linux desktops), and goes away with the script, however it ends.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [mode, ...rest] = process.argv.slice(2);
const checkout = resolve(rest[0]);
const out = resolve(rest.at(-1));
mkdirSync(out, { recursive: true });

const REPLY = 'aucun agent réel';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (line) => {
  console.log(line);
  appendFileSync(join(out, `${mode}.log`), `${line}\n`);
};
const check = (ok, what) => {
  if (!ok) throw new Error(what);
  log(`ok  ${what}`);
};
const folders = [];
/** A folder of this run, gone when the script exits. */
function workFolder(prefix) {
  const folder = mkdtempSync(join(process.env.AIBOX_SCRATCH_DIR || process.env.RUNNER_TEMP || out, prefix));
  folders.push(folder);
  return folder;
}
/** Ends what still runs from those folders (a relaunched app, the update helper), then removes them. */
function cleanUp() {
  for (const folder of folders.splice(0)) {
    try {
      if (process.platform === 'win32') {
        const match = `$_.CommandLine -like '*${folder.split('\\').pop()}*' -and $_.ProcessId -ne $PID -and $_.ProcessId -ne ${process.pid}`;
        execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { ${match} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
      } else {
        for (const line of execFileSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 16_000_000 }).split('\n')) {
          const pid = Number.parseInt(line, 10);
          if (pid && pid !== process.pid && line.includes(folder) && alive(pid)) process.kill(pid, 'SIGKILL');
        }
      }
    } catch (err) {
      console.log(`processes of ${folder} not ended: ${err.message}`);
    }
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (err) {
      console.log(`${folder} not removed: ${err.message}`);
    }
  }
}
process.on('exit', cleanUp);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what, ms, test) => {
  const end = Date.now() + ms;
  for (;;) {
    // One try may itself never answer (a debugging port another process still holds): tried again after 10 s.
    const value = await Promise.race([test().catch(() => null), sleep(10_000)]);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(1000);
  }
};

/** Sends a message to the master as a user does, and waits for the stand-in's answer to be shown. */
async function say(page, text) {
  const answers = () => page.locator('#pane-master').getByText(REPLY).count();
  const before = await answers();
  await page.locator('#pane-master .composer-input').fill(text);
  await page.locator('#pane-master .composer-box .send').click();
  await until(`the answer to "${text}"`, 60_000, async () => (await answers()) > before);
  check((await page.locator('#pane-master').getByText(text).count()) > 0, `"${text}" is in the conversation, answered`);
}

async function start() {
  const { _electron } = createRequire(join(checkout, 'package.json'))('playwright-core');
  const data = workFolder('aibox-ci-');
  const env = { ...process.env, AI_BOX_STAND_IN: join(checkout, 'scripts', 'stand-in-claude.mjs') };
  delete env.ELECTRON_RUN_AS_NODE;
  const at = Date.now();
  const app = await _electron.launch({
    executablePath: createRequire(join(checkout, 'package.json'))('electron'),
    args: ['.', `--user-data-dir=${data}`, '--use-mock-keychain'],
    cwd: checkout,
    env,
    timeout: 90_000,
  });
  const child = app.process();
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (d) => appendFileSync(join(out, 'main-process.log'), d));
  // An exception nothing caught fails the run; a console error is only reported (a runner has no GPU for WebGL).
  const errors = [];
  const said = new Set();
  let page;
  try {
    page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && said.add(m.text().slice(0, 200)));
    page.setDefaultTimeout(30_000);
    await page.waitForSelector('.composer-input', { state: 'attached', timeout: 60_000 });
    log(`window ready after ${Date.now() - at} ms`);
    const setup = page.locator('#setup .setup-card');
    await setup.waitFor({ state: 'visible' });
    check(true, 'first launch: the setup is shown');
    await page.screenshot({ path: join(out, '1-setup.png') });
    // Next, next, start; a second start when no account answers.
    for (let i = 0; i < 8 && (await setup.isVisible()); i++) {
      await page.locator('.setup-foot .btn.primary').click();
      await sleep(1000);
    }
    check(!(await setup.isVisible()), 'the setup is done');
    if (await page.locator('.notes-overlay').isVisible()) {
      await page.screenshot({ path: join(out, '2-notes.png') });
      await page.keyboard.press('Escape');
    }
    await say(page, 'hello from CI');
    await page.screenshot({ path: join(out, '3-conversation.png') });
    const gone = new Promise((done) => child.exitCode !== null || child.once('exit', done));
    await app.evaluate(({ app: electron }) => void setTimeout(() => electron.quit(), 100));
    check(await Promise.race([gone.then(() => true), sleep(30_000).then(() => false)]), 'the app quits');
    check(errors.length === 0, `no exception in the window${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } catch (err) {
    await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => undefined);
    if (errors.length) log(`window exceptions: ${errors.join(' | ')}`);
    throw err;
  } finally {
    for (const text of said) log(`console error: ${text}`);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

/**
 * A running copy, driven through Chromium's debugging port: it survives the restarts an update makes. A free port each
 * time, which Chromium writes in the data folder: the app the update helper starts inherits the old app's sockets, so
 * a fixed port would still be taken by one that nobody reads.
 */
async function connect(chromium, data, ms) {
  const browser = await until('the window', ms, async () => {
    const port = Number(readFileSync(join(data, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
    return chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 });
  });
  const page = await until('the page', 30_000, async () => browser.contexts()[0]?.pages()[0]);
  page.setDefaultTimeout(30_000);
  await page.waitForSelector('.composer-input', { state: 'attached', timeout: 60_000 });
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  return { browser, page, pid: processInfo.find((p) => p.type === 'browser').id };
}

async function update() {
  const [, from, to] = rest;
  const fromSha = git(checkout, 'rev-parse', `${from}^{commit}`);
  const toSha = git(checkout, 'rev-parse', `${to}^{commit}`);
  const work = workFolder('aibox-update-');
  const official = join(work, 'official.git');
  const copy = join(work, 'copy');
  const data = join(work, 'data');

  // The official repository, played by a local one: the copy keeps its official origin (the updater refuses any other)
  // and only git's ssh transport is replaced.
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', official]);
  git(checkout, 'push', '-q', official, `${fromSha}:refs/heads/main`, `${toSha}:refs/heads/next`);
  execFileSync('git', ['clone', '-q', '-b', 'main', official, copy]);
  git(copy, 'remote', 'set-url', 'origin', 'git@github.com:Anilito1/ai_box.git');
  const ssh = join(work, 'ssh.mjs');
  writeFileSync(ssh, "import { spawnSync } from 'node:child_process';\nprocess.exit(spawnSync('git', ['upload-pack', process.argv[2]], { stdio: 'inherit' }).status ?? 1);\n");
  const quoted = (p) => `"${p.replace(/\\/g, '/')}"`;

  const npm = (...args) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: copy, stdio: 'inherit', shell: process.platform === 'win32' });
  npm('ci', '--no-audit', '--no-fund', '--prefer-offline');
  execFileSync(process.execPath, [join('node_modules', 'electron', 'install.js')], { cwd: copy, stdio: 'inherit' });
  npm('run', 'build');
  check(git(copy, 'status', '--porcelain') === '', 'the copy is clean once installed');

  mkdirSync(join(data), { recursive: true });
  mkdirSync(join(work, 'sandbox'));
  writeFileSync(join(data, 'config.json'), JSON.stringify({ version: 2, onboarded: true, language: 'en', masterRemote: false, workspaces: [join(work, 'sandbox')] }));
  const env = {
    ...process.env,
    AI_BOX_STAND_IN: join(copy, 'scripts', 'stand-in-claude.mjs'),
    GIT_SSH_COMMAND: `${quoted(process.execPath)} ${quoted(ssh)} ${quoted(official)}`,
    GIT_SSH_VARIANT: 'simple',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const require = createRequire(join(copy, 'package.json'));
  const { chromium } = createRequire(join(checkout, 'package.json'))('playwright-core');
  const args = [copy, `--user-data-dir=${data}`, '--remote-debugging-port=0', '--use-mock-keychain'];
  if (process.platform === 'linux') args.push('--no-sandbox');
  const first = spawn(require('electron'), args, { cwd: copy, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [first.stdout, first.stderr]) stream.on('data', (d) => appendFileSync(join(out, 'main-process.log'), d));

  let running;
  const head = () => git(copy, 'rev-parse', 'HEAD');
  /** Asks the running app to update to the official main, and follows it over its restart. */
  const updateTo = async (sha, what) => {
    const { page, pid } = running;
    const state = await page.evaluate(() => window.hub.checkUpdate());
    log(`${what}: ${JSON.stringify({ kind: state.kind, offline: state.offline, problem: state.problem, block: state.block, detail: state.detail })}`);
    check(state.kind === 'available', `${what}: the update is offered`);
    rmSync(join(data, 'DevToolsActivePort'), { force: true });
    await page.evaluate(() => void window.hub.installUpdate('now'));
    await until(`${what}: the old app closes`, 10 * 60_000, async () => {
      if (!alive(pid)) return true;
      // A call to a page that is closing may never answer: given up after 2 s.
      const s = await Promise.race([page.evaluate(() => window.hub.updateState()).catch(() => null), sleep(2000)]);
      if (s?.problem || s?.last?.ok === false) log(`${what}: ${JSON.stringify({ problem: s.problem, detail: s.detail, last: s.last })}`);
      return false;
    });
    // Not waited for: the helper inherits the old app's sockets, so that connection may never be seen to close.
    running.browser.close().catch(() => undefined);
    running = await connect(chromium, data, 15 * 60_000);
    check(running.pid !== pid, `${what}: the app started again`);
    check(head() === sha, `${what}: the copy is on the new commit`);
    const after = await running.page.evaluate(() => window.hub.updateState());
    log(`${what}: ${JSON.stringify({ kind: after.kind, problem: after.problem, last: after.last })}`);
    check(after.last?.ok !== false && !after.problem, `${what}: no failure reported`);
    await closeNotes(what);
  };
  /** The release notes cover the window at the first start of a new version. */
  const closeNotes = async (what) => {
    const { page } = running;
    const notes = page.locator('.notes-overlay');
    if (!(await notes.waitFor({ timeout: 5000 }).then(() => true).catch(() => false))) return;
    await page.screenshot({ path: join(out, `notes-${what.replace(/ /g, '-')}.png`) });
    await page.evaluate(() => window.hub.releaseNotesSeen());
    await page.reload();
    await page.waitForSelector('.composer-input', { state: 'attached' });
  };

  try {
    running = await connect(chromium, data, 90_000);
    check(head() === fromSha, `the copy runs ${from}`);
    await closeNotes('before');
    await say(running.page, 'written before the update');
    await running.page.screenshot({ path: join(out, '1-before.png') });

    git(official, 'update-ref', 'refs/heads/main', toSha);
    await updateTo(toSha, 'update');
    // The stand-in writes no conversation to resume: what the hub itself keeps is checked, the master's last answer.
    check((await running.page.getByText(REPLY).count()) > 0, "the hub's state is carried over");
    await say(running.page, 'written after the update');
    await running.page.screenshot({ path: join(out, '2-after.png') });

    // A next version with other dependencies: the app closes and its helper installs them (the hard case on Windows).
    const next = join(work, 'publisher');
    execFileSync('git', ['clone', '-q', '-b', 'main', official, next]);
    git(next, 'reset', '-q', '--hard', toSha);
    for (const name of ['package.json', 'package-lock.json']) {
      const file = join(next, name);
      const json = JSON.parse(readFileSync(file, 'utf8'));
      json.version = `${json.version}-ci`;
      if (json.packages) json.packages[''].version = json.version;
      writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
    }
    git(next, '-c', 'user.name=ci', '-c', 'user.email=ci@localhost', 'commit', '-qam', 'Change the lockfile');
    git(next, 'push', '-q', '-f', 'origin', 'HEAD:main');
    await updateTo(git(next, 'rev-parse', 'HEAD'), 'update with new dependencies');
    await say(running.page, 'written after the second update');
    await running.page.screenshot({ path: join(out, '3-after-helper.png') });
    check(git(copy, 'status', '--porcelain') === '', 'the copy is still clean');
  } catch (err) {
    log(`failed: ${err.message}`);
    await running?.page.screenshot({ path: join(out, 'failure.png') }).catch(() => undefined);
    throw err;
  } finally {
    for (const file of ['helper.log', 'job.json', 'result.json']) if (existsSync(join(data, 'update', file))) cpSync(join(data, 'update', file), join(out, file));
    if (running) {
      // The answer may never come from an app that is closing: not waited for.
      running.browser
        .newBrowserCDPSession()
        .then((session) => session.send('Browser.close'))
        .catch(() => undefined);
      await sleep(5000);
      if (alive(running.pid)) process.kill(running.pid);
    }
    if (first.exitCode === null) first.kill('SIGKILL');
  }
}

await (mode === 'update' ? update() : start());
log('All checks passed.');
// The relaunched app and its streams must not keep the script waiting.
process.exit(0);
