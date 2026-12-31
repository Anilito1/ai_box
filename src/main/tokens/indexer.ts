// Finds the journals and reads what each gained since the last time, the latest first, a piece at a time: a journal
// can hold hundreds of megabytes, so none is ever loaded whole, and each piece is saved with the place it stopped at.

import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { TokenProgress } from '../../shared/tokens';
import { decodeRecord } from '../../shared/costs';
import { claudeReader, newClaudeState, type ClaudeState } from './claudeLog';
import { codexReader, newCodexState, type CodexState } from './codexLog';
import { priceOf, priceName, type Listed } from './prices';
import type { Store, ThreadInfo } from './store';

export interface Sources {
  /** Claude Code's `projects` folders. */
  claude: string[];
  /** Codex's `sessions` folders. */
  codex: string[];
  /** The hub's own usage folder: its turns journal knows the calls it makes beside the conversations. */
  usage: string;
}

export interface Journal extends ThreadInfo {
  path: string;
  size: number;
  mtime: number;
}

/** Bytes read between two saves: what an interrupted pass reads again, and how long a query may wait. */
const PIECE = 4 << 20;
/** A line longer than this is skipped rather than held in memory. */
const LINE_MAX = 96 << 20;
/** A journal quiet this long has finished its last answer. */
const IDLE = 45_000;

const list = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

export function discover(sources: Sources): Journal[] {
  const found = new Map<string, Journal>();
  const add = (listed: string, info: ThreadInfo) => {
    try {
      // An account's folders are links to the user's own: a journal keeps one name, whichever accounts exist.
      const path = realpathSync.native(listed);
      const s = statSync(path);
      if (s.isFile()) found.set(path, { ...info, path, size: s.size, mtime: s.mtimeMs });
    } catch {
      // Gone since it was listed.
    }
  };
  for (const root of sources.claude)
    for (const project of list(root)) {
      if (!project.isDirectory() && !project.isSymbolicLink()) continue;
      const dir = join(root, project.name);
      for (const entry of list(dir)) {
        if (entry.name.endsWith('.jsonl')) add(join(dir, entry.name), { source: 'claude', session: entry.name.slice(0, -6), folder: '', sub: false, agent: '' });
        else if (entry.isDirectory()) {
          const subagents = join(dir, entry.name, 'subagents');
          // Sub-agents of a workflow sit a level or two further down.
          for (const path of walk(subagents, 3)) {
            if (!basename(path).startsWith('agent-')) continue;
            add(path, { source: 'claude', session: entry.name, folder: '', sub: true, agent: agentType(path) });
          }
        }
      }
    }
  for (const root of sources.codex)
    for (const path of walk(root, 4)) add(path, { source: 'codex', session: /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(path)?.[1] ?? basename(path, '.jsonl'), folder: '', sub: false, agent: '' });
  for (const entry of list(sources.usage)) if (/^turns-\d{4}-\d{2}\.jsonl$/.test(entry.name)) add(join(sources.usage, entry.name), { source: 'app', session: entry.name, folder: '', sub: false, agent: '' });
  return [...found.values()];
}

function walk(dir: string, depth: number): string[] {
  const found: string[] = [];
  for (const entry of list(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) found.push(...walk(path, depth - 1));
    } else if (entry.name.endsWith('.jsonl')) found.push(path);
  }
  return found;
}

function agentType(path: string): string {
  try {
    const type = JSON.parse(readFileSync(path.replace(/\.jsonl$/, '.meta.json'), 'utf8')).agentType;
    return typeof type === 'string' ? type.slice(0, 48) : '';
  } catch {
    return '';
  }
}

/** The bytes just before the place a journal was read to: they tell whether it was rewritten since. */
function tailAt(fd: number, offset: number): Buffer {
  const length = Math.min(64, offset);
  const tail = Buffer.alloc(length);
  readSync(fd, tail, 0, length, offset - length);
  return tail;
}

/** The hub's side calls (cache pings, code searches, web searches): no conversation journal holds them. */
function appLine(store: Store, threads: Map<string, number>, listed: Listed, text: string): void {
  const r = decodeRecord(text);
  if (!r) return;
  // Gemini keeps no journal the hub reads: its turns count here, without their detail.
  const cat = r.kind === 'keepAlive' ? 'keepalive' : r.kind === 'explore' ? 'agents' : r.kind === 'search' ? 'websearch' : !r.kind && r.provider === 'gemini' ? 'unknown' : null;
  if (!cat) return;
  let thread = threads.get(r.id);
  if (thread === undefined) {
    thread = store.all<{ id: number }>('SELECT id FROM threads WHERE source = \'app\' AND session = ?', r.id)[0]?.id ?? store.newThread({ source: 'app', session: r.id, folder: '', sub: false, agent: '' });
    store.run('UPDATE threads SET name = ?, first_at = COALESCE(first_at, ?), last_at = ? WHERE id = ?', r.name, r.at, r.at, thread);
    threads.set(r.id, thread);
  }
  for (const [model, u] of Object.entries(r.models)) {
    const price = priceOf(model, u.input + u.cacheRead + u.cacheWrite, r.at, listed);
    // The turn's own cost when it has one, else the list price.
    const units = u.cost > 0 ? u.cost : price ? u.input * price.input + u.output * price.output + u.cacheRead * price.read + u.cacheWrite * price.write5m : 0;
    store.addBucket(thread, Math.floor(r.at / 300_000) * 300_000, priceName(model), cat, r.kind ?? 'gemini', 0, { input: u.input, write: u.cacheWrite, read: u.cacheRead, output: u.output, units, reread: 0, rereadUnits: 0 });
  }
}

const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Reads what a journal gained. Returns false when it had nothing new. */
async function readJournal(store: Store, journal: Journal, now: number, progressed: (bytes: number) => void): Promise<boolean> {
  let row = store.file(journal.path);
  const idle = now - journal.mtime > IDLE;
  if (row && row.offset === journal.size && row.mtime === journal.mtime && (row.state === '' || !idle || !pendingIn(row.state))) return false;
  const fd = openSync(journal.path, 'r');
  try {
    if (row && (journal.size < row.offset || !tailAt(fd, row.offset).equals(Buffer.from(row.tail)))) {
      if (journal.source === 'app') store.forgetApp();
      else store.forget(journal.path);
      row = undefined;
    }
    let offset = row?.offset ?? 0;
    const thread = journal.source === 'app' ? 0 : (row?.thread ?? store.newThread(journal));
    const state = row?.state ? (JSON.parse(row.state) as ClaudeState & CodexState) : journal.source === 'codex' ? newCodexState() : journal.source === 'claude' ? newClaudeState() : null;
    const writer = journal.source === 'app' ? null : store.writer(thread);
    const price = (model: string, prompt: number, at: number) => priceOf(model, prompt, at, store.listed);
    const reader = journal.source === 'claude' ? claudeReader(state as ClaudeState, writer!, writer!, price, journal.sub) : journal.source === 'codex' ? codexReader(state as CodexState, writer!, writer!, price) : null;
    const apps = new Map<string, number>();
    const read = reader ? (text: string) => reader.line(text) : (text: string) => appLine(store, apps, store.listed, text);
    // A line of an unexpected shape is passed over, never the rest of its journal; a failing index stops the pass.
    const line = (text: string) => {
      try {
        read(text);
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_SQLITE_ERROR') throw err;
      }
    };

    const chunk = Buffer.allocUnsafe(PIECE);
    let rest: Buffer[] = [];
    let restLength = 0;
    let skipping = false;
    let at = offset;
    let cut = false;
    do {
      const before = offset;
      store.transaction(() => {
        // Until a line ends in this piece, or the file does.
        while (offset === before && at < journal.size) {
          const n = readSync(fd, chunk, 0, Math.min(PIECE, journal.size - at), at);
          // Shorter than when it was listed: the next pass sees it and reads it again.
          if (n <= 0) {
            cut = true;
            break;
          }
          let start = 0;
          let end = chunk.subarray(0, n).indexOf(10);
          while (end >= 0) {
            if (!skipping) line(restLength ? Buffer.concat([...rest, chunk.subarray(start, end)]).toString('utf8') : chunk.toString('utf8', start, end));
            skipping = false;
            rest = [];
            restLength = 0;
            start = end + 1;
            offset = at + start;
            end = chunk.subarray(0, n).indexOf(10, start);
          }
          if (start < n && !skipping) {
            rest.push(Buffer.from(chunk.subarray(start, n)));
            restLength += n - start;
            if (restLength > LINE_MAX) {
              skipping = true;
              rest = [];
              restLength = 0;
            }
          }
          at += n;
        }
        const ended = at >= journal.size;
        if (ended && idle) reader?.close();
        writer?.flush();
        store.saveFile({
          path: journal.path,
          thread,
          // A last line still being written is read again once whole.
          size: journal.size,
          mtime: journal.mtime,
          offset,
          tail: tailAt(fd, offset),
          state: state ? JSON.stringify(state) : '',
        });
      });
      progressed(offset - before);
      await breathe();
    } while (at < journal.size && !cut);
    return true;
  } finally {
    closeSync(fd);
  }
}

const pendingIn = (state: string): boolean => state.includes('"open":{');

export interface Indexer {
  /** Reads what is new; a call during a pass waits for it. `changed` hears of the progress and of each conversation done. */
  run(): Promise<void>;
  progress(): TokenProgress;
}

export function indexer(store: Store, sources: () => Sources, changed: () => void): Indexer {
  let running: Promise<void> | null = null;
  const progress: TokenProgress = { done: 0, total: 0, bytesDone: 0, bytesTotal: 0 };

  async function pass(): Promise<void> {
    const journals = discover(sources());
    const known = new Map(store.all<{ path: string; offset: number; size: number; mtime: number }>('SELECT path, offset, size, mtime FROM files').map((f) => [f.path, f]));
    const fresh = journals.filter((j) => {
      const k = known.get(j.path);
      return !k || k.size !== j.size || k.mtime !== j.mtime;
    });
    progress.total = journals.length;
    progress.done = journals.length - fresh.length;
    progress.bytesTotal = fresh.reduce((n, j) => n + Math.max(0, j.size - (known.get(j.path)?.offset ?? 0)), 0);
    progress.bytesDone = 0;
    changed();

    // A conversation and its sub-agents are read together, the latest first: the recent hours show at once.
    const groups = new Map<string, Journal[]>();
    for (const j of journals) groups.set(`${j.source}:${j.session}`, [...(groups.get(`${j.source}:${j.session}`) ?? []), j]);
    const latest = (g: Journal[]) => Math.max(...g.map((j) => j.mtime));
    const now = Date.now();
    for (const group of [...groups.values()].sort((a, b) => latest(b) - latest(a))) {
      let read = false;
      for (const journal of group.sort((a, b) => Number(a.sub) - Number(b.sub))) {
        const counted = fresh.includes(journal);
        try {
          if (await readJournal(store, journal, now, (bytes) => ((progress.bytesDone += bytes), changed()))) read = true;
        } catch (err) {
          // One damaged journal does not stop the others.
          console.error('token index:', err instanceof Error ? err.message : err);
        }
        if (counted) progress.done++;
      }
      if (read && group[0].source === 'claude') store.transaction(() => store.reconcile(group[0].session));
      if (read) changed();
    }
    progress.done = progress.total;
    progress.bytesDone = progress.bytesTotal;
    changed();
  }

  return {
    run: () => (running ??= pass().finally(() => (running = null))),
    progress: () => ({ ...progress }),
  };
}
