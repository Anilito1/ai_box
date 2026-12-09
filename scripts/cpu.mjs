// The CPU the running AI Box uses, read from /proc without touching it: what a change costs on the real screen, where
// a test window would take the user's focus. Linux only. Only its Electron processes count, not the workers' CLIs.
// Each second goes in front or behind after Hyprland's active window: the snow and the mascots hold still behind.
//   npm run cpu -- 120          (seconds, 60 by default)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const seconds = Number(process.argv[2] ?? 60);
if (process.platform !== 'linux' || !(seconds > 0)) {
  console.log('Usage on Linux: npm run cpu -- [seconds]');
  process.exit(1);
}
const hz = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

function processes() {
  const list = [];
  for (const pid of readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    const stat = read(`/proc/${pid}/stat`);
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields.length < 13) continue;
    // Chromium rewrites its command line as one string, arguments joined by spaces.
    const cmd = read(`/proc/${pid}/cmdline`).replaceAll('\0', ' ').trim();
    const type = /--type=(\S+)/.exec(cmd)?.[1] ?? 'main';
    list.push({ pid: Number(pid), ppid: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]), type, cmd });
  }
  return list;
}

const electron = `${root}/node_modules/electron/dist/electron`;

/** The installed app's Electron processes: its main process (run from this checkout) and what it started with the same binary. */
function app() {
  const list = processes();
  const main = list.find((p) => p.cmd === `${electron} ${root}`);
  if (!main) return [];
  const tree = [main];
  for (let i = 0; i < tree.length; i++) tree.push(...list.filter((p) => p.ppid === tree[i].pid && p.cmd.startsWith(`${electron} `)));
  return tree;
}

const front = () => {
  try {
    return JSON.parse(execFileSync('hyprctl', ['activewindow', '-j'], { encoding: 'utf8' })).class === 'claude-hub';
  } catch {
    return null;
  }
};

let last = new Map(app().map((p) => [p.pid, p]));
if (last.size === 0) {
  console.log('No AI Box running from this checkout.');
  process.exit(1);
}
const states = new Map();
for (let s = 0; s < seconds; s++) {
  await new Promise((done) => setTimeout(done, 1000));
  const now = app();
  const where = { true: 'in front', false: 'behind', null: 'all' }[String(front())];
  const state = states.get(where) ?? { seconds: 0, ticks: new Map() };
  state.seconds++;
  for (const p of now) {
    const before = last.get(p.pid);
    if (before) state.ticks.set(p.type, (state.ticks.get(p.type) ?? 0) + p.ticks - before.ticks);
  }
  states.set(where, state);
  last = new Map(now.map((p) => [p.pid, p]));
}
console.log(`AI Box, ${seconds} s, % of one core:`);
for (const [where, { seconds: n, ticks }] of states) {
  const pct = (t) => ((t * 100) / hz / n).toFixed(1);
  const total = [...ticks.values()].reduce((a, b) => a + b, 0);
  const parts = [...ticks].sort((a, b) => b[1] - a[1]).map(([type, t]) => `${type} ${pct(t)}`);
  console.log(`  ${where} (${n} s): ${pct(total)}   ${parts.join(', ')}`);
}
