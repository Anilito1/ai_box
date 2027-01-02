// Reads the Claude Code transcripts of the hub's sessions over a time window and counts the master's messages to its
// workers: how many per mission, the share read in the middle of a turn, the characters the master wrote and those the
// hub added, and what became of the notes sent as `info`. Numbers only: no text, no name and no path leaves this script.
// They are saved as <first day>.json, in messages-study/ of AIBOX_SCRATCH_DIR, else of the system's temporary folder.
// A worker on another program (Codex, Gemini) keeps its transcript elsewhere: it is not counted. By default, the last 14 days.
//
//   node scripts/messages-study/load.mjs [--since <YYYY-MM-DD>] [--until <YYYY-MM-DD>] [--out <file>]
//   node scripts/messages-study/load.mjs --before <file>     beside the numbers an earlier run saved
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { table, timeWindow } from '../cache-study/common.mjs';
import { add, concerns, count, empty, rows } from './count.mjs';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const { since, until } = timeWindow(arg);
const day = (t) => new Date(t).toLocaleDateString('sv');
const out = arg('out', path.join(process.env.AIBOX_SCRATCH_DIR ?? os.tmpdir(), 'messages-study', `${day(since)}.json`));
const root = path.join(os.homedir(), '.claude', 'projects');

const parsed = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null; // torn line
  }
};

const all = empty();
const seen = new Set();
let sessions = 0;
const files = fs.readdirSync(root, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? fs.readdirSync(path.join(root, d.name)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(root, d.name, f)) : []));
for (const file of files) {
  if (fs.statSync(file).mtimeMs < since) continue;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const named = lines.find((l) => l.includes('"agent-name"') && parsed(l)?.type === 'agent-name');
  if (!named || !String(parsed(named).agentName).startsWith('hub-')) continue;
  sessions++;
  add(all, count(lines.filter(concerns).map(parsed).filter(Boolean), { since, until, seen }));
}

const before = arg('before') ? JSON.parse(fs.readFileSync(arg('before'), 'utf8')) : null;
const now = { since: day(since), until: day(until), sessions, counts: all };
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(now, null, 1));
const old = before ? rows(before.counts) : [];
console.log(table(rows(all).map(([label, value], i) => [label, ...(before ? [old[i][1]] : []), value]), ['', ...[...(before ? [before] : []), now].map((w) => `${w.since} > ${w.until}`)]));
console.log(`\n${sessions} sessions. Saved: ${path.basename(out)}`);
