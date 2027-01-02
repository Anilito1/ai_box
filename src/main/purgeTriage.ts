import { randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import type { Lang } from '../shared/i18n';
import type { KeepReason } from '../shared/parallel';
import { formatBytes, PURGE_CATEGORIES, type PurgeTrashResult } from '../shared/purge';
import type { OldTreesCleaned } from '../shared/oldTrees';
import { readVerdicts, settleVerdict, TREES_TARGET, type TriageCap, type TriageMark, type TriageRun, type TriageScope, type TriageVerdict, type TriageView } from '../shared/triage';
import type { OldTrees, TreeLook } from './oldTrees';
import type { HubTool, HubToolResult } from './providers/types';
import type { FileLook, OpenSession, PurgeService } from './purge';
import { ITEMS_TOOL, triageMission, triageTexts, VERDICTS_TOOL } from './triagePrompt';

// The sorting of ephemeral files by an agent (docs/purge-ephemeres.md). The code works out the facts and hands them to
// a read-only worker; the worker answers with an opinion per element, by the short ids it was given. An opinion is
// kept with a print of the element it was about, and never deletes: the user's click goes through trash() or clean(),
// which look at the facts again and hand what still holds to the usual way out (purge.ts, oldTrees.ts).

/** Folders given in one pass. Above it, folders are put together with those around them, then the smallest wait. */
export const ITEMS_MAX = 150;
/** Files named for a folder: its largest and its latest. */
const SAMPLE_LARGEST = 8;
const SAMPLE_LATEST = 4;
/** Length of a page of triage_items: a few thousand tokens. */
const PAGE_CHARS = 12_000;
const NAME_MAX = 200;

export interface TriageLaunch {
  run: string;
  target: string;
  /** Folder it works in, and the others it may read. */
  cwd: string;
  dirs: string[];
  /** For its name: the project, or the copies. */
  label: string;
  mission: string;
}

export interface TriageOptions {
  purge: Pick<PurgeService, 'look' | 'trash' | 'key'>;
  trees: Pick<OldTrees, 'facts' | 'clean' | 'view' | 'repoOf'>;
  /** The sessions of the list, asleep or not, the sorting agents aside. */
  open(): OpenSession[];
  /** Whether the workers' account runs the one program a sorting agent is held to reading in. */
  ready(): boolean;
  /** Starts the worker: its session's id and name, or why it cannot. */
  launch(l: TriageLaunch): { id: string; name: string } | { error: string };
  stop(session: string): void;
  /** Something to show changed for this target. */
  changed(target: string): void;
  lang(): Lang;
  now?(): number;
}

/** An element as the agent gets it, and what its verdict is about: files (their path in the project) or a copy. */
interface Item {
  id: string;
  keys: string[];
}

/** What the agent said of a file or a copy, with the print of what it was about. */
interface Opinion {
  said: TriageVerdict;
  reason: string;
  print: string;
}

interface Run {
  id: string;
  target: string;
  view: TriageRun;
  session: string;
  items: Map<string, Item>;
  /** Files of a folder's sample, by their id. */
  files: Map<string, string>;
  judged: Set<string>;
  /** Files with a verdict of their own: their folder's does not replace it. */
  own: Set<string>;
  prints: Map<string, string>;
  pages: string[];
}

interface Lot {
  category: string;
  dir: string;
  folders: number;
  files: FileLook[];
  bytes: number;
}

const filePrint = (f: FileLook) => `${f.size}:${f.mtime}:${f.git}`;
const fileCaps = (f: FileLook): TriageCap[] => [
  ...(f.git === 'uncommitted' ? (['uncommitted'] as const) : f.git === 'unknown' ? (['gitUnknown'] as const) : []),
  ...(f.alive ? (['alive'] as const) : []),
  // Whenever it was named, before the sorting included: a scan would protect it, or leave it to an explicit tick.
  ...(f.cited ? (['cited'] as const) : []),
];
/** Whatever keeps a copy, and what its own state adds: a commit another local branch holds is still not pushed. */
function treeCaps(look: TreeLook): TriageCap[] {
  const { view, state } = look;
  const caps = new Set<KeepReason>(view.why ?? ['unknown']);
  if (!state || !state.registered) caps.add('unknown');
  if (state?.changes) caps.add('changes');
  if (state?.unpushed) caps.add('unpushed');
  if (state?.operation) caps.add('operation');
  if (state?.locked) caps.add('locked');
  return [...caps];
}
const treePrint = (look: TreeLook) => look.state?.print ?? '';

const dirOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const short = (s: string) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1)}…` : s);
const day = (ms: number) => (ms > 0 ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '');

/** The files by category and folder, as the window shows them; folders are put together by what holds them when there are too many. */
export function lotsOf(files: FileLook[], max = ITEMS_MAX): { lots: Lot[]; skipped: number } {
  const fold = (depth: number): Lot[] => {
    const lots = new Map<string, Lot & { dirs: Set<string> }>();
    for (const f of files) {
      const full = dirOf(f.rel);
      const dir = full.split('/').slice(0, depth).join('/');
      const key = `${f.category}:${dir}`;
      let lot = lots.get(key);
      if (!lot) lots.set(key, (lot = { category: f.category, dir, folders: 0, files: [], bytes: 0, dirs: new Set() }));
      lot.files.push(f);
      lot.bytes += f.size;
      lot.dirs.add(full);
    }
    return [...lots.values()].map(({ dirs, ...lot }) => ({ ...lot, folders: dirs.size }));
  };
  const deepest = files.reduce((n, f) => Math.max(n, f.rel.split('/').length - 1), 0);
  let lots = fold(deepest);
  // Never up to the project itself: everything in one element would be no sorting at all.
  for (let depth = deepest - 1; lots.length > max && depth >= 1; depth--) lots = fold(depth);
  const rank = (l: Lot) => PURGE_CATEGORIES.indexOf(l.category as (typeof PURGE_CATEGORIES)[number]);
  const kept = [...lots].sort((a, b) => b.bytes - a.bytes).slice(0, max).sort((a, b) => rank(a) - rank(b) || b.bytes - a.bytes);
  return { lots: kept, skipped: lots.length - kept.length };
}

const counted = (values: string[]) => {
  const n: Record<string, number> = {};
  for (const v of values) n[v] = (n[v] ?? 0) + 1;
  return n;
};

/** One JSON object per line, cut in pages: a name cannot pass for anything else than a string of it. */
function paged(cards: object[]): string[] {
  const pages: string[] = [];
  let page = '';
  for (const card of cards) {
    const line = JSON.stringify(card);
    if (page && page.length + line.length > PAGE_CHARS) {
      pages.push(page);
      page = '';
    }
    page += (page ? '\n' : '') + line;
  }
  if (page) pages.push(page);
  return pages;
}

const text = (s: string, isError = false): HubToolResult => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) });

export class PurgeTriage {
  /** The last run of each target, and the opinions given on its elements: kept while the app runs. */
  private readonly runs = new Map<string, Run>();
  private readonly opinions = new Map<string, Map<string, Opinion>>();
  private treeLooks: { at: number; of: Promise<Map<string, TreeLook>> } | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: TriageOptions) {
    this.now = opts.now ?? Date.now;
  }

  // ---------- starting ----------

  /** Has the files of a scan sorted, or those of a part of it. Resolves to the refusal, '' once started. */
  async startFiles(root: string, scanId: string, scope: TriageScope, label: string): Promise<string> {
    const target = this.targetOf(root);
    return this.begin(target, async (run) => {
      const look = await this.opts.purge.look(scanId, this.opts.open(), true);
      if (!look || this.targetOf(look.project) !== target) return null;
      const chosen = look.files.filter((f) => (scope.category === undefined || f.category === scope.category) && (scope.dir === undefined || dirOf(f.rel) === scope.dir));
      const { lots, skipped } = lotsOf(chosen);
      run.view.skipped = skipped;
      const cards = lots.map((lot, i) => this.fileCard(run, `d${i + 1}`, lot));
      return { cards, cwd: look.root, dirs: [], label, trees: false };
    });
  }

  /** Has the copies of projects sorted: all of them, or those of these paths. */
  async startTrees(paths: string[] | null, label: string): Promise<string> {
    return this.begin(TREES_TARGET, async (run) => {
      const listed = this.opts.trees.view().trees.filter((t) => !t.never && (!paths || paths.includes(t.path))).map((t) => t.path);
      const looks = [...(await this.opts.trees.facts(listed, true)).values()];
      this.treeLooks = null;
      const cards = looks.map((look, i) => this.treeCard(run, `t${i + 1}`, look));
      const repos = [...new Set(looks.map((l) => this.opts.trees.repoOf(l.view.path)).filter(Boolean))];
      // In a repo's main folder, never in a copy: Windows would not let go of the folder a program works in.
      return { cards, cwd: repos[0] ?? '', dirs: [...repos.slice(1), ...looks.map((l) => l.view.path)], label, trees: true };
    });
  }

  private async begin(target: string, prepare: (run: Run) => Promise<{ cards: object[]; cwd: string; dirs: string[]; label: string; trees: boolean } | null>): Promise<string> {
    if (this.runs.get(target)?.view.state === 'running') return 'running';
    if (!this.opts.ready()) return 'claudeOnly';
    const run: Run = {
      id: randomUUID(),
      target,
      view: { state: 'running', worker: '', startedAt: this.now(), endedAt: null, total: 0, judged: 0, skipped: 0, error: '' },
      session: '',
      items: new Map(),
      files: new Map(),
      judged: new Set(),
      own: new Set(),
      prints: new Map(),
      pages: [],
    };
    // Running from now: a second click while the facts are worked out finds it.
    this.runs.set(target, run);
    this.opts.changed(target);
    try {
      const ready = await prepare(run);
      // Stopped while the facts were worked out.
      if (run.view.state !== 'running') return '';
      if (!ready) return this.fail(run, 'stale');
      if (ready.cards.length === 0) return this.fail(run, 'empty');
      run.pages = paged(ready.cards);
      run.view.total = run.items.size;
      const mission = triageMission({ trees: ready.trees, total: run.items.size, pages: run.pages.length }, this.opts.lang());
      const started = this.opts.launch({ run: run.id, target, cwd: ready.cwd, dirs: ready.dirs, label: ready.label, mission });
      if ('error' in started) return this.fail(run, started.error);
      run.session = started.id;
      run.view.worker = started.name;
      // What was said before of these elements goes: this pass answers for them.
      const said = this.opinions.get(target);
      for (const item of run.items.values()) for (const key of item.keys) said?.delete(key);
      this.opts.changed(target);
      return '';
    } catch (err) {
      return this.fail(run, err instanceof Error ? err.message : String(err));
    }
  }

  private fail(run: Run, error: string): string {
    Object.assign(run.view, { state: 'failed', endedAt: this.now(), error });
    this.opts.changed(run.target);
    return error;
  }

  // ---------- what the agent is given ----------

  private fileCard(run: Run, id: string, lot: Lot): object {
    const open = new Set(this.opts.open().map((s) => s.name));
    run.items.set(id, { id, keys: lot.files.map((f) => f.rel) });
    for (const f of lot.files) run.prints.set(f.rel, filePrint(f));
    const largest = [...lot.files].sort((a, b) => b.size - a.size).slice(0, SAMPLE_LARGEST);
    const latest = [...lot.files].sort((a, b) => b.mtime - a.mtime).filter((f) => !largest.includes(f)).slice(0, SAMPLE_LATEST);
    const sample = [...largest, ...latest].map((f) => {
      run.files.set(`f${f.id}`, f.rel);
      const capped = fileCaps(f);
      return { id: `f${f.id}`, path: short(f.rel), size: formatBytes(f.size, 'en'), modified: day(f.mtime), ...(capped.length ? { capped } : {}) };
    });
    const dates = lot.files.map((f) => f.mtime);
    const held = lot.files.filter((f) => fileCaps(f).length > 0);
    const capped = [...new Set(held.flatMap(fileCaps))];
    // The ones still open first: they are why the files are held.
    const sessions = [...new Set(lot.files.flatMap((f) => f.sessions))].sort((a, b) => Number(open.has(b)) - Number(open.has(a))).slice(0, 6);
    return {
      id,
      folder: short(lot.dir) || '.',
      ...(lot.folders > 1 ? { subfolders: lot.folders } : {}),
      category: lot.category,
      files: lot.files.length,
      size: formatBytes(lot.bytes, 'en'),
      oldest: day(dates.reduce((a, b) => Math.min(a, b), Infinity)),
      newest: day(dates.reduce((a, b) => Math.max(a, b), 0)),
      git: counted(lot.files.map((f) => f.git)),
      signals: counted(lot.files.flatMap((f) => f.signals)),
      madeBy: sessions.map((name) => ({ name: short(name), open: open.has(name) })),
      // Some of its files only: the others are still worth a verdict.
      ...(held.length === lot.files.length ? { capped } : held.length ? { cappedFiles: held.length, cappedWhy: capped } : {}),
      sample,
    };
  }

  private treeCard(run: Run, id: string, look: TreeLook): object {
    const { view, state } = look;
    run.items.set(id, { id, keys: [view.path] });
    run.prints.set(view.path, treePrint(look));
    const capped = treeCaps(look);
    const few = (list: string[]) => list.slice(0, 12).map(short);
    return {
      id,
      path: view.path,
      repo: view.repo,
      branch: view.branch,
      ...(view.worker ? { madeFor: view.worker } : {}),
      size: view.bytes === null ? 'unknown' : formatBytes(view.bytes, 'en'),
      lastTouched: day(view.touchedAt),
      git: state
        ? {
            registered: state.registered,
            uncommitted: state.changes,
            ...(state.changes ? { changed: few(state.changed) } : {}),
            unpushed: state.unpushed,
            ...(state.main ? { mainBranch: state.main, merged: state.merged } : {}),
            ...(state.subjects.length ? { commitsNotInMain: few(state.subjects) } : {}),
            ...(state.files.length ? { ignoredFilesOnlyHere: few(state.files) } : {}),
            ...(state.scratch.length ? { scratchFoldersWithFiles: few(state.scratch) } : {}),
            ...(state.results.length ? { outputsOnlyHere: few(state.results) } : {}),
          }
        : 'unknown',
      ...(capped.length ? { capped } : {}),
    };
  }

  // ---------- its two tools ----------

  tools(runId: string): HubTool[] {
    const say = triageTexts(this.opts.lang());
    const current = () => [...this.runs.values()].find((r) => r.id === runId && r.view.state === 'running');
    return [
      {
        name: ITEMS_TOOL,
        description: say.items,
        shape: { page: z.number().int().describe(say.page) },
        alwaysLoad: true,
        handler: async ({ page }: { page: number }) => {
          const run = current();
          if (!run) return text(say.over, true);
          const body = run.pages[page - 1];
          return body === undefined ? text(say.noPage(run.pages.length), true) : text(`${say.head(page, run.pages.length, run.items.size)}\n${body}`);
        },
      },
      {
        name: VERDICTS_TOOL,
        description: say.verdicts,
        // Loose on purpose: each opinion is checked by hand (shared/triage.ts), a bad one does not lose the others.
        shape: { verdicts: z.array(z.object({ id: z.string().describe(say.id), verdict: z.string().describe(say.verdict), reason: z.string().describe(say.reason) }).partial()).describe(say.list) },
        alwaysLoad: true,
        handler: async ({ verdicts }: { verdicts: unknown }) => {
          const run = current();
          return run ? this.take(run, verdicts) : text(say.over, true);
        },
      },
    ];
  }

  private take(run: Run, raw: unknown): HubToolResult {
    const say = triageTexts(this.opts.lang());
    const { taken, refused } = readVerdicts(raw, (id) => run.items.has(id) || run.files.has(id));
    const said = this.opinions.get(run.target) ?? new Map<string, Opinion>();
    this.opinions.set(run.target, said);
    const note = (key: string, said_: TriageVerdict, reason: string) => said.set(key, { said: said_, reason, print: run.prints.get(key) ?? '' });
    // Folders first: a file named in the same call is the exception to its folder, whatever the order.
    for (const v of taken) {
      const item = run.items.get(v.id);
      if (!item) continue;
      for (const key of item.keys) if (!run.own.has(key)) note(key, v.verdict, v.reason);
      run.judged.add(v.id);
    }
    for (const v of taken) {
      const file = run.files.get(v.id);
      if (file === undefined) continue;
      run.own.add(file);
      note(file, v.verdict, v.reason);
    }
    run.view.judged = run.judged.size;
    if (taken.length) this.opts.changed(run.target);
    const left = [...run.items.keys()].filter((id) => !run.judged.has(id));
    const lines = [say.taken(taken.length, left.length, left.slice(0, 20))];
    if (refused.length) lines.push(say.refused(refused));
    return text(lines.join('\n'), taken.length === 0 && refused.length > 0);
  }

  // ---------- its end ----------

  /** Its turn is over or its program stopped. Opinions already given stand, whatever the end. */
  ended(runId: string, error = ''): void {
    const run = [...this.runs.values()].find((r) => r.id === runId);
    if (!run || run.view.state !== 'running') return;
    const some = run.judged.size > 0;
    Object.assign(run.view, { state: some ? 'done' : 'failed', endedAt: this.now(), error: some && run.judged.size === run.view.total ? '' : error || (some ? '' : 'noVerdict') });
    run.pages = [];
    this.opts.changed(run.target);
  }

  stop(target: string): void {
    const run = this.runs.get(this.targetOf(target));
    if (!run || run.view.state !== 'running') return;
    this.ended(run.id, 'stopped');
    if (run.session) this.opts.stop(run.session);
  }

  private targetOf(target: string): string {
    return target === TREES_TARGET ? target : this.opts.purge.key(target);
  }

  // ---------- what is shown ----------

  /** The opinions on the files of a scan, lowered by the facts of now. */
  async viewFiles(root: string, scanId: string): Promise<TriageView> {
    const target = this.targetOf(root);
    const run = this.runs.get(target)?.view ?? null;
    const said = this.opinions.get(target);
    if (!said?.size) return this.marked(run, []);
    const look = await this.opts.purge.look(scanId, this.opts.open());
    if (!look || this.targetOf(look.project) !== target) return this.marked(run, []);
    return this.marked(run, look.files.map((f) => [String(f.id), said.get(f.rel), fileCaps(f), filePrint(f)]));
  }

  async viewTrees(): Promise<TriageView> {
    const run = this.runs.get(TREES_TARGET)?.view ?? null;
    const said = this.opinions.get(TREES_TARGET);
    if (!said?.size) return this.marked(run, []);
    if (!this.treeLooks || this.now() - this.treeLooks.at > 60_000) this.treeLooks = { at: this.now(), of: this.opts.trees.facts([...said.keys()], false) };
    return this.marked(run, [...(await this.treeLooks.of)].map(([path, look]) => [path, said.get(path), treeCaps(look), treePrint(look)]));
  }

  private marked(run: TriageRun | null, elements: [key: string, opinion: Opinion | undefined, caps: TriageCap[], print: string][]): TriageView {
    const marks: TriageMark[] = [];
    const at = new Map<string, number>();
    const of: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const [key, o, caps, print] of elements) {
      if (!o) continue;
      const stale = !o.print || o.print !== print;
      const mark: TriageMark = { verdict: settleVerdict(o.said, caps, stale), said: o.said, reason: o.reason, caps, stale };
      const same = JSON.stringify(mark);
      let i = at.get(same);
      if (i === undefined) {
        at.set(same, (i = marks.length));
        marks.push(mark);
      }
      of[key] = i;
    }
    return { run, marks, of, off: !this.opts.ready() };
  }

  // ---------- the user's "delete all" ----------

  /** Sends to the trash the files still judged deletable once git was asked again: the others stay, as changed. */
  async trash(root: string, scanId: string, ids: unknown): Promise<PurgeTrashResult> {
    const none: PurgeTrashResult = { trashed: 0, quarantined: 0, bytes: 0, skipped: [], logId: '' };
    const said = this.opinions.get(this.targetOf(root));
    const look = await this.opts.purge.look(scanId, this.opts.open(), true);
    if (!look || this.targetOf(look.project) !== this.targetOf(root) || !Array.isArray(ids)) return { ...none, stale: true };
    const wanted = new Set(ids);
    const go: number[] = [];
    const held: PurgeTrashResult['skipped'] = [];
    for (const f of look.files) {
      if (!wanted.has(f.id)) continue;
      const o = said?.get(f.rel);
      if (o && o.print === filePrint(f) && settleVerdict(o.said, fileCaps(f), false) === 'deletable') go.push(f.id);
      else held.push({ rel: f.rel, why: 'changed' });
    }
    if (!go.length) return { ...none, skipped: held };
    // The usual way out checks each file on the disk again: its size, its date, its real place, git, the work under way.
    const done = await this.opts.purge.trash(scanId, go);
    return { ...done, skipped: [...done.skipped, ...held] };
  }

  /** The same for copies of projects: one that changed since its verdict stays, the others go through their usual check. */
  async clean(paths: string[]): Promise<OldTreesCleaned> {
    const said = this.opinions.get(TREES_TARGET);
    const looks = await this.opts.trees.facts(paths, false);
    this.treeLooks = null;
    const go = paths.filter((path) => {
      const look = looks.get(path);
      const o = said?.get(path);
      return !!look && !!o && !!o.print && o.print === treePrint(look) && settleVerdict(o.said, treeCaps(look), false) === 'deletable';
    });
    const done = go.length ? await this.opts.trees.clean(go, [], true) : { removed: 0, bytes: 0, kept: 0 };
    this.opts.changed(TREES_TARGET);
    return { ...done, kept: done.kept + paths.length - go.length };
  }
}

/** A short name for the worker that sorts: the project's folder. */
export const triageLabel = (root: string): string => basename(root) || basename(dirname(root)) || 'files';
