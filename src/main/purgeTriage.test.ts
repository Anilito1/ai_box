import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { PurgeReport } from '../shared/purge';
import { markOf, TREES_TARGET, type TriageView } from '../shared/triage';
import { OldTrees } from './oldTrees';
import { PurgeService, type FileLook, type OpenSession } from './purge';
import { activityFacts, type Act, type TranscriptFacts } from './purgeIndex';
import { lotsOf, PurgeTriage, type TriageLaunch } from './purgeTriage';
import { dropFolder } from './testFolder';
import { makeTree, treeState } from './worktrees';

// The sorting of ephemeral files by an agent, on throwaway repos: the real scan, the real worktrees and the real git;
// the agent is played by its two tools, all it can answer with.

const HOUR = 3_600_000;
const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=FIXTURE', '-c', 'user.email=fixture@invalid.test', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (path: string, text: string) => (mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text));

interface Card {
  id: string;
  folder?: string;
  path?: string;
  files?: number;
  git: unknown;
  capped?: string[];
  cappedFiles?: number;
  sample?: { id: string; path: string }[];
  madeBy?: { name: string; open: boolean }[];
}

/** The agent's side: what it was launched with, and its two tools. */
function agent(triage: () => PurgeTriage, launched: TriageLaunch[]) {
  const call = async (i: number, args: unknown) => {
    const r = await triage().tools(launched.at(-1)?.run ?? '')[i].handler(args as never);
    const [first] = r.content;
    return { text: first.type === 'text' ? first.text : '', isError: !!r.isError };
  };
  return {
    page: (page: number) => call(0, { page }),
    cards: async (): Promise<Card[]> => (await call(0, { page: 1 })).text.split('\n').slice(1).map((l) => JSON.parse(l) as Card),
    say: (...verdicts: [id: string, verdict: string, reason?: string][]) => call(1, { verdicts: verdicts.map(([id, verdict, reason = 'because']) => ({ id, verdict, reason })) }),
    raw: (verdicts: unknown) => call(1, { verdicts }),
  };
}

// ---------- files ----------

interface Files {
  root: string;
  outside: string;
  bin: string;
  purge: PurgeService;
  triage: PurgeTriage;
  /** What the transcripts say of who worked where. */
  facts: TranscriptFacts[];
  launched: TriageLaunch[];
  stopped: string[];
  open: OpenSession[];
  refuse: string;
  /** Where a path really is, as the disk says it. */
  place(path: string): Promise<string>;
  /** Lets time go by, on top of the real one. */
  wait(ms: number): void;
  /** The workers' account runs Claude Code. */
  claude: boolean;
  bot: ReturnType<typeof agent>;
  scan(root?: string): Promise<PurgeReport>;
  view(r: PurgeReport, root?: string): Promise<TriageView>;
}

/** A session of the hub's list, asleep unless said otherwise. */
const session = (name: string, over: Partial<OpenSession> = {}): OpenSession => ({ name, conversations: [], scratch: [], cwd: '', busySince: null, folders: [], ...over });

/** A repo with scratch files git ignores and captures it does not know, and a folder outside any repo. */
async function withFiles(body: (f: Files) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hub-triage-')));
  try {
    const root = join(base, 'shop');
    const outside = join(base, 'no-repo');
    const bin = join(base, 'bin');
    mkdirSync(bin);
    put(join(root, 'main.ts'), 'SYNTHETIC');
    put(join(root, '.gitignore'), '.aibox/\nout/\n');
    run(base, 'init', '-q', '-b', 'main', root);
    run(root, 'add', '.');
    run(root, 'commit', '-q', '-m', 'Create fixture');
    const start = Date.now() - 2000;
    for (const n of [1, 2, 3]) put(join(root, '.aibox', 'scratch', 'hub-qa', `capture-${n}.png`), 'SYNTHETIC');
    put(join(root, '.aibox', 'scratch', 'hub-old', 'trial.py'), 'SYNTHETIC');
    put(join(root, 'out', 'frames', 'f_001.png'), 'SYNTHETIC');
    put(join(root, 'qc', 'capture-new.png'), 'SYNTHETIC');
    put(join(outside, '.aibox', 'scratch', 'hub-qa', 'capture.png'), 'SYNTHETIC');
    const end = Date.now() + 2000;
    const made = (cwd: string, paths: string[]): TranscriptFacts => {
      const act = (kind: 'turn' | 'cmd', p: string[]): Act => ({ kind, start, end, cwd, paths: p });
      return { format: 'claude', session: 'hub-qa', cwds: [cwd], acts: [act('turn', []), act('cmd', paths)], cites: [] };
    };
    const facts = [made(root, [join(root, 'out', 'frames', 'f_001.png'), join(root, 'qc', 'capture-new.png')]), made(outside, [])];
    let gone = 0;
    const purge = new PurgeService({
      dataDir: join(base, 'data'),
      index: { all: async () => facts, counts: () => ({ claude: 2, codex: 0, gemini: 0, activity: 0 }) },
      trash: async (p) => renameSync(p, join(bin, basename(p))),
      known: () => [{ root, source: 'repo' }, { root: outside, source: 'session' }],
      broad: () => [base],
      busyScratch: () => [],
      git: (cwd, args) => new Promise((ok, ko) => execFile('git', ['-C', cwd, ...args], { windowsHide: true }, (err, out) => (err ? ko(err) : ok(out)))),
      now: () => Date.now() + HOUR + gone,
      realpath: (p) => f.place(p),
      systemDirs: [join(base, 'system')],
    });
    const f = { root, outside, bin, purge, facts, launched: [] as TriageLaunch[], stopped: [] as string[], open: [] as OpenSession[], refuse: '', place: (p: string) => realpath(p), wait: (ms: number) => void (gone += ms), claude: true } as Files;
    f.triage = new PurgeTriage({
      purge,
      trees: new OldTrees({ dataDir: base, fresh: false, repos: () => [], posts: () => [], hold: () => null, owned: () => [], trash: async () => undefined, changed: () => undefined, inUse: async () => new Set() }),
      open: () => f.open,
      ready: () => f.claude,
      launch: (l) => (f.refuse ? { error: f.refuse } : (f.launched.push(l), { id: `w${f.launched.length}`, name: 'tri-shop' })),
      stop: (id) => void f.stopped.push(id),
      changed: () => undefined,
      lang: () => 'en',
    });
    f.bot = agent(() => f.triage, f.launched);
    f.scan = async (dir = root) => (purge.projects(), purge.scan(dir));
    f.view = (r, dir = root) => f.triage.viewFiles(dir, r.scanId);
    await body(f);
  } finally {
    await dropFolder(base);
  }
}

const idOf = (r: PurgeReport, rel: string) => {
  const e = r.entries.find((x) => x.rel === rel);
  assert.ok(e, `${rel} is listed`);
  return e.id;
};
const verdictOf = (v: TriageView, r: PurgeReport, rel: string) => markOf(v, idOf(r, rel));
const CAPTURES = [1, 2, 3].map((n) => `.aibox/scratch/hub-qa/capture-${n}.png`);

test('the agent is given the facts, and its verdict on a folder holds for its files', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    assert.equal(await f.triage.startFiles(f.root, r.scanId, {}, 'shop'), '');
    assert.equal(f.launched.length, 1);
    assert.equal(realpathSync(f.launched[0].cwd), f.root);
    assert.ok(!f.launched[0].mission.includes('capture'), 'no file name among its instructions');
    const cards = await f.bot.cards();
    const qa = cards.find((c) => c.folder === '.aibox/scratch/hub-qa');
    assert.ok(qa);
    assert.deepEqual([qa.files, qa.git, qa.capped], [3, { ignored: 3 }, undefined]);
    assert.deepEqual(cards.find((c) => c.folder === 'qc')?.capped, ['uncommitted']);

    const answer = await f.bot.say([qa.id, 'deletable', 'check captures']);
    assert.match(answer.text, /1 verdict\(s\) taken/);
    const view = await f.view(r);
    for (const rel of CAPTURES) assert.deepEqual(verdictOf(view, r, rel), { verdict: 'deletable', said: 'deletable', reason: 'check captures', caps: [], stale: false });
    assert.equal(view.marks.length, 1, 'said once for the whole folder');
    assert.equal(verdictOf(view, r, '.aibox/scratch/hub-old/trial.py'), null);
    assert.deepEqual([view.run?.judged, view.run?.total, view.run?.state], [1, cards.length, 'running']);
  }));

test('a file git does not know yet is never deletable, whatever the agent says, and "delete all" leaves it', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const m = verdictOf(await f.view(r), r, 'qc/capture-new.png');
    assert.deepEqual([m?.verdict, m?.said, m?.caps], ['check', 'deletable', ['uncommitted']]);
    const done = await f.triage.trash(f.root, r.scanId, [idOf(r, 'qc/capture-new.png')]);
    assert.deepEqual([done.trashed, done.skipped], [0, [{ rel: 'qc/capture-new.png', why: 'changed' }]]);
    assert.ok(existsSync(join(f.root, 'qc', 'capture-new.png')));
  }));

test('a file added to git since the scan is work in progress: its verdict no longer stands', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    run(f.root, 'add', '-f', 'out/frames/f_001.png');
    const done = await f.triage.trash(f.root, r.scanId, [idOf(r, 'out/frames/f_001.png')]);
    assert.equal(done.trashed, 0);
    assert.ok(existsSync(join(f.root, 'out', 'frames', 'f_001.png')));
  }));

test('"delete all" sends what is still judged deletable to the trash, and a file changed since stays', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    const cards = await f.bot.cards();
    await f.bot.say([cards.find((c) => c.folder === '.aibox/scratch/hub-qa')?.id ?? '', 'deletable']);
    appendFileSync(join(f.root, CAPTURES[1]), ' MORE');
    const done = await f.triage.trash(f.root, r.scanId, [...CAPTURES, '.aibox/scratch/hub-old/trial.py'].map((rel) => idOf(r, rel)));
    assert.equal(done.trashed, 2);
    assert.deepEqual(done.skipped.map((s) => s.rel).sort(), ['.aibox/scratch/hub-old/trial.py', CAPTURES[1]], 'one changed, one never judged');
    assert.ok(existsSync(join(f.root, CAPTURES[1])) && !existsSync(join(f.root, CAPTURES[0])));
    assert.ok(existsSync(join(f.bin, 'capture-1.png')), 'in the trash, whole');

    // The next scan finds the changed file again, and the opinion on it is out of date.
    const again = await f.scan();
    const m = verdictOf(await f.view(again), again, CAPTURES[1]);
    assert.deepEqual([m?.verdict, m?.stale], ['check', true]);
    // A scan that is over deletes nothing.
    assert.equal((await f.triage.trash(f.root, r.scanId, [idOf(r, CAPTURES[1])])).stale, true);
  }));

test('a file whose date alone moved is out of date too', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    utimesSync(join(f.root, CAPTURES[0]), new Date(), new Date(Date.now() - 60_000));
    const again = await f.scan();
    const view = await f.view(again);
    assert.equal(verdictOf(view, again, CAPTURES[0])?.verdict, 'check');
    assert.equal(verdictOf(view, again, CAPTURES[2])?.verdict, 'deletable');
  }));

test('what a session still open made or holds is not deletable', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    assert.equal(verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.verdict, 'deletable');
    f.open = [session('hub-other', { scratch: [join(f.root, 'elsewhere'), join(f.root, '.aibox', 'scratch', 'hub-old')] })];
    assert.deepEqual(verdictOf(await f.view(r), r, '.aibox/scratch/hub-old/trial.py')?.caps, ['alive']);
    f.open = [session('hub-qa')];
    assert.deepEqual(verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.caps, ['alive']);
    assert.equal((await f.triage.trash(f.root, r.scanId, [idOf(r, 'out/frames/f_001.png')])).trashed, 0);
  }));

test('a file only born while a session of the list worked there is not deletable, however many worked at once', () =>
  withFiles(async (f) => {
    // A script wrote these: no command names them, so nothing but the time ties them to a session.
    const images = ['renders/shot_1.png', 'renders/shot_2.png'];
    for (const rel of images) put(join(f.root, rel), 'SYNTHETIC');
    appendFileSync(join(f.root, '.gitignore'), 'renders/\n');
    const [start, end] = [Date.now() - 2000, Date.now() + 2000];
    for (const n of [1, 2, 3, 4, 5, 6]) f.facts.push({ format: 'activity', session: `hub-${n}`, cwds: [f.root], acts: [{ kind: 'turn', start, end, cwd: f.root, paths: [] }], cites: [] });
    const r = await f.scan();
    const e = r.entries.find((x) => x.rel === images[0]);
    assert.deepEqual([e?.signals.includes('agentSession'), e?.sessions.length, e?.sessions.includes('hub-6')], [true, 4, false], 'four names are shown');
    f.open = [session('hub-6')];
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    const card = (await f.bot.cards()).find((c) => c.folder === 'renders');
    assert.deepEqual([card?.capped, card?.madeBy?.[0]], [['alive'], { name: 'hub-6', open: true }], 'the agent is told which one');
    await f.bot.say([card?.id ?? '', 'deletable']);
    assert.deepEqual(verdictOf(await f.view(r), r, images[0])?.caps, ['alive']);
    const ids = (report: PurgeReport) => images.map((rel) => idOf(report, rel));
    assert.equal((await f.triage.trash(f.root, r.scanId, ids(r))).trashed, 0);
    assert.ok(existsSync(join(f.root, images[0])));
    // Gone from the list, it holds nothing any more.
    f.open = [session('hub-elsewhere')];
    const again = await f.scan();
    assert.equal((await f.triage.trash(f.root, again.scanId, ids(again))).trashed, 2);
  }));

test('what was born or changed during the turn under way is not deletable: the journal only has a turn once it is over', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const held = async (...open: OpenSession[]) => ((f.open = open), verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.caps);
    assert.deepEqual(await held(session('hub-now', { cwd: f.root, busySince: Date.now() - 60_000 })), ['alive']);
    assert.deepEqual(await held(session('hub-now', { cwd: f.root, busySince: Date.now() + 60_000 })), [], 'its turn began later');
    assert.deepEqual(await held(session('hub-now', { cwd: f.outside, busySince: Date.now() - 60_000 })), [], 'it works elsewhere');
    assert.deepEqual(await held(session('hub-now', { cwd: f.root })), [], 'asleep, and never at work here');
  }));

test('a file copied or extracted during a turn is held, however old the date it kept', () =>
  withFiles(async (f) => {
    // What a copy that keeps the dates, or an archive, leaves: made now, last changed long ago.
    const rel = 'captures/old_1.png';
    const old = new Date('2024-03-01T10:00:00Z');
    appendFileSync(join(f.root, '.gitignore'), 'captures/\n');
    put(join(f.root, rel), 'SYNTHETIC');
    utimesSync(join(f.root, rel), old, old);
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const caps = async (...open: OpenSession[]) => ((f.open = open), verdictOf(await f.view(r), r, rel)?.caps);
    assert.deepEqual(await caps(session('hub-now', { cwd: f.root, busySince: Date.now() - 60_000 })), ['alive']);
    assert.deepEqual(await caps(session('hub-now', { cwd: f.root, busySince: Date.now() + 60_000 })), [], 'its turn began later');
    // The same once that turn is over, in the journal.
    f.purge.recordActivity({ name: 'hub-now', cwd: f.root, provider: 'claude', start: Date.now() - 60_000, end: Date.now() });
    assert.deepEqual(await caps(session('hub-now', { cwd: f.root })), ['alive']);
    assert.equal((await f.triage.trash(f.root, r.scanId, [idOf(r, rel)])).trashed, 0);
    assert.ok(existsSync(join(f.root, rel)));
  }));

test('a turn over between the scan and the click still holds what was made during it', () =>
  withFiles(async (f) => {
    const began = Date.now() - 60_000;
    f.open = [session('hub-now', { cwd: f.root, busySince: began })];
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const rel = 'out/frames/f_001.png';
    assert.deepEqual(verdictOf(await f.view(r), r, rel)?.caps, ['alive'], 'while it runs');
    // Over: at rest in the list, its turn in the journal, which the scan read before.
    f.purge.recordActivity({ name: 'hub-now', cwd: f.root, provider: 'codex', start: began, end: Date.now() });
    f.open = [session('hub-now', { cwd: f.root })];
    assert.deepEqual(verdictOf(await f.view(r), r, rel)?.caps, ['alive'], 'and once it is over');
    assert.equal((await f.triage.trash(f.root, r.scanId, [idOf(r, rel)])).trashed, 0);
    assert.ok(existsSync(join(f.root, rel)));
  }));

test('all that came to the folder of a worker since it is there is held, whoever made it; nothing of before', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const caps = async (dir: string, since: number) => {
      f.open = [session('hub-there', { cwd: f.root, folders: [{ dir, since }] })];
      return verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.caps;
    };
    assert.deepEqual(await caps(f.root, Date.now() - 60_000), ['alive']);
    assert.deepEqual(await caps(f.root, Date.now() + 60_000), [], 'it came later');
    assert.deepEqual(await caps(f.outside, Date.now() - 60_000), [], 'its folder is another one');
    assert.deepEqual(await caps(join(f.root, 'gone'), Date.now() - 60_000), [], 'a folder that is not there any more');
  }));

test('a folder whose disk takes its time holds the files until it says where it is', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const rel = 'out/frames/f_001.png';
    const slow = join(f.bin, 'link');
    const answers: ((real: string) => void)[] = [];
    f.place = (p) => (p === slow ? new Promise((ok) => answers.push(ok)) : realpath(p));
    const alive = async (over: Partial<OpenSession>) => (await f.purge.look(r.scanId, [session('hub-far', over)]))?.files.find((x) => x.rel === rel)?.alive;
    const since = Date.now() - 60_000;
    const all = () => Promise.all([alive({ scratch: [slow] }), alive({ folders: [{ dir: slow, since }] }), alive({ cwd: slow, busySince: since }), alive({ folders: [{ dir: slow, since: Date.now() + 60_000 }] })]);
    assert.deepEqual(await all(), [true, true, true, false], 'it may be this project; what was there before it is not held');
    assert.equal(answers.length, 1, 'the disk is asked once');
    answers[0](f.outside);
    assert.deepEqual(await all(), [false, false, false, false], 'it is another folder');
  }));

test('a disk that takes longer to answer than its answer holds is believed all the same', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const slow = join(f.bin, 'link');
    const answers: ((real: string) => void)[] = [];
    f.place = (p) => (p === slow ? new Promise((ok) => answers.push(ok)) : realpath(p));
    const alive = async () => (await f.purge.look(r.scanId, [session('hub-far', { scratch: [slow] })]))?.files.some((x) => x.alive);
    assert.equal(await alive(), true);
    f.wait(60_000);
    answers[0](f.outside);
    assert.deepEqual([await alive(), answers.length], [false, 1], 'the answer counts from when it came');
    f.wait(60_000);
    assert.deepEqual([await alive(), answers.length], [true, 2], 'and is asked again once old');
    answers[1](f.outside);
  }));

test('a folder the disk cannot read holds the files, one that is gone does not', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const fails = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
    f.place = (p) => (['EACCES', 'EIO', 'UNKNOWN', 'ENOENT', 'ENOTDIR'].includes(basename(p)) ? fails(basename(p)) : realpath(p));
    const alive = async (code: string) => (await f.purge.look(r.scanId, [session('hub-far', { scratch: [join(f.bin, code)] })]))?.files.some((x) => x.alive);
    assert.deepEqual(await Promise.all(['EACCES', 'EIO', 'UNKNOWN', 'ENOENT', 'ENOTDIR'].map(alive)), [true, true, true, false, false]);
  }));

/** What a conversation above the project says: a message of the master to a worker that did not exist when the files were made. */
const told = (f: Files, ...cites: string[]) => f.facts.push({ format: 'claude', session: 'hub-maitre', cwds: [dirname(f.root)], acts: [], cites });

test('a file named between the scan and the sorting is held, and the agent is told', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const frame = 'out/frames/f_001.png';
    told(f, 'out/frames/');
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    const cards = await f.bot.cards();
    assert.deepEqual(cards.find((c) => c.folder === 'out/frames')?.capped, ['cited']);
    for (const c of cards) await f.bot.say([c.id, 'deletable']);
    assert.deepEqual([verdictOf(await f.view(r), r, frame)?.verdict, verdictOf(await f.view(r), r, frame)?.caps], ['check', ['cited']]);
    const done = await f.triage.trash(f.root, r.scanId, [frame, CAPTURES[0]].map((rel) => idOf(r, rel)));
    assert.deepEqual([done.trashed, done.skipped], [1, [{ rel: frame, why: 'changed' }]]);
    assert.ok(existsSync(join(f.root, frame)));
  }));

test('a scratch file already named at the scan is held too, so naming it again changes nothing', () =>
  withFiles(async (f) => {
    told(f, CAPTURES[0]);
    const r = await f.scan();
    assert.equal(r.entries.find((e) => e.rel === CAPTURES[0])?.category, 'check');
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    told(f, CAPTURES[0]);
    const done = await f.triage.trash(f.root, r.scanId, CAPTURES.map((rel) => idOf(r, rel)));
    assert.deepEqual([done.trashed, done.skipped.map((s) => s.rel)], [2, [CAPTURES[0]]]);
    assert.ok(existsSync(join(f.root, CAPTURES[0])));
  }));

test('a file named in a conversation since the opinion is not deleted with the others, and a new scan does not free it', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    const frame = 'out/frames/f_001.png';
    assert.equal(verdictOf(await f.view(r), r, frame)?.verdict, 'deletable');
    told(f, 'out/frames/');
    f.open = [session('hub-new', { cwd: f.root, folders: [{ dir: f.root, since: Date.now() + 60_000 }] })];
    const done = await f.triage.trash(f.root, r.scanId, [frame, CAPTURES[0]].map((rel) => idOf(r, rel)));
    assert.deepEqual([done.trashed, done.skipped], [1, [{ rel: frame, why: 'changed' }]]);
    assert.ok(existsSync(join(f.root, frame)) && !existsSync(join(f.root, CAPTURES[0])));

    // A new scan brings the opinions back, but not on a scratch file named meanwhile.
    told(f, CAPTURES[1]);
    const again = await f.scan();
    const view = await f.view(again);
    assert.deepEqual([verdictOf(view, again, CAPTURES[1])?.verdict, verdictOf(view, again, CAPTURES[1])?.caps], ['check', ['cited']]);
    assert.equal(verdictOf(view, again, CAPTURES[2])?.verdict, 'deletable');
  }));

test('a conversation under the name of another worker still counts for its own session', () =>
  withFiles(async (f) => {
    // The first worker its transcript names is not itself.
    f.facts.push({ format: 'claude', session: 'hub-gone', id: '0b5c1f2e-1111-4222-8333-444455556666', cwds: [f.root], acts: [{ kind: 'turn', start: Date.now() - 60_000, end: Date.now() + 2000, cwd: f.root, paths: [] }], cites: [] });
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    for (const c of await f.bot.cards()) await f.bot.say([c.id, 'deletable']);
    f.open = [session('hub-maitre', { conversations: ['0B5C1F2E-1111-4222-8333-444455556666'] })];
    assert.deepEqual(verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.caps, ['alive']);
    f.open = [session('hub-maitre', { conversations: ['99999999-1111-4222-8333-444455556666'] })];
    assert.deepEqual(verdictOf(await f.view(r), r, 'out/frames/f_001.png')?.caps, []);
  }));

test('a stretch of work that only holds files back says nothing of who made them', () =>
  withFiles(async (f) => {
    put(join(f.root, 'renders', 'by-hand.png'), 'SYNTHETIC');
    appendFileSync(join(f.root, '.gitignore'), 'renders/\n');
    f.facts.length = 0;
    f.facts.push(...activityFacts([{ name: 'hub-server', cwd: f.root, provider: '', start: Date.now() - 60_000, end: Date.now() + 2000, weak: true }]));
    f.purge.recordActivity({ name: 'hub-server', cwd: join(f.root, 'out'), provider: '', start: 1, end: 2, weak: true });
    const r = await f.scan();
    assert.ok(!r.entries.some((e) => e.signals.includes('agentSession')), 'no file passes for an agent\'s');
    assert.ok(!f.purge.projects().some((p) => p.root === join(f.root, 'out')), 'its folder is no project');
  }));

test('a file may be the exception to its folder, whatever the order they come in', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const { category } = r.entries.find((e) => e.rel === CAPTURES[2]) ?? {};
    await f.triage.startFiles(f.root, r.scanId, { category, dir: '.aibox/scratch/hub-qa' }, 'shop');
    const [qa, ...others] = await f.bot.cards();
    assert.equal(others.length, 0, 'the folder asked for only');
    const one = `f${idOf(r, CAPTURES[2])}`;
    await f.bot.say([one, 'keep', 'the approved one'], [qa.id, 'deletable']);
    await f.bot.say([qa.id, 'deletable', 'said again']);
    const view = await f.view(r);
    assert.equal(verdictOf(view, r, CAPTURES[2])?.reason, 'the approved one');
    assert.equal(verdictOf(view, r, CAPTURES[0])?.reason, 'said again');
    assert.equal((await f.triage.trash(f.root, r.scanId, CAPTURES.map((rel) => idOf(r, rel)))).trashed, 2);
    assert.ok(existsSync(join(f.root, CAPTURES[2])));
  }));

test('an answer that is no verdict on a known element changes nothing, and says why', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    const answer = await f.bot.raw([{ id: f.root, verdict: 'deletable', reason: 'r' }, { id: 'd1', verdict: 'rm -rf', reason: 'r' }, { id: 'd1', verdict: 'deletable' }]);
    assert.equal(answer.isError, true);
    for (const why of [/unknown id/, /verdict must be/, /missing reason/]) assert.match(answer.text, why);
    assert.deepEqual(Object.keys((await f.view(r)).of), []);
    assert.equal((await f.bot.page(99)).isError, true);
  }));

test('outside git the code says so to the agent, and still holds to the date, the size and the open sessions', () =>
  withFiles(async (f) => {
    const r = await f.scan(f.outside);
    await f.triage.startFiles(f.outside, r.scanId, {}, 'no-repo');
    const [card] = await f.bot.cards();
    assert.deepEqual([card.git, card.capped], [{ none: 1 }, undefined]);
    await f.bot.say([card.id, 'deletable']);
    const rel = '.aibox/scratch/hub-qa/capture.png';
    assert.equal(verdictOf(await f.view(r, f.outside), r, rel)?.verdict, 'deletable');
    f.open = [session('hub-other', { scratch: [join(f.outside, '.aibox', 'scratch', 'hub-qa')] })];
    assert.equal(verdictOf(await f.view(r, f.outside), r, rel)?.verdict, 'check');
    f.open = [];
    appendFileSync(join(f.outside, rel), ' MORE');
    assert.equal((await f.triage.trash(f.outside, r.scanId, [idOf(r, rel)])).trashed, 0);
    assert.ok(existsSync(join(f.outside, rel)));
  }));

test('one sorting at a time on a project; its end, its stop and its refusals are told', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    const both = await Promise.all([f.triage.startFiles(f.root, r.scanId, {}, 'shop'), f.triage.startFiles(f.root, r.scanId, {}, 'shop')]);
    assert.deepEqual(both, ['', 'running']);
    const [card] = await f.bot.cards();
    await f.bot.say([card.id, 'keep']);
    f.triage.stop(f.root);
    assert.deepEqual(f.stopped, ['w1']);
    const view = await f.view(r);
    assert.deepEqual([view.run?.state, view.run?.error, view.marks.length], ['done', 'stopped', 1], 'what it had said stands');
    assert.equal((await f.bot.say([card.id, 'deletable'])).isError, true, 'too late');
    assert.equal((await f.view(r)).marks[0].said, 'keep');

    assert.equal(await f.triage.startFiles(f.root, r.scanId, {}, 'shop'), '');
    f.triage.ended(f.launched[1].run);
    assert.deepEqual([(await f.view(r)).run?.state, (await f.view(r)).run?.error], ['failed', 'noVerdict']);
    f.refuse = 'the limit is reached';
    assert.equal(await f.triage.startFiles(f.root, r.scanId, {}, 'shop'), 'the limit is reached');
    assert.equal(await f.triage.startFiles(f.root, 'another-scan', {}, 'shop'), 'stale');
    assert.equal(await f.triage.startFiles(f.root, r.scanId, { dir: 'nowhere' }, 'shop'), 'empty');
  }));

test('without Claude Code on the workers\' account no sorting starts, the view says so, and the opinions of before stand', () =>
  withFiles(async (f) => {
    const r = await f.scan();
    f.claude = false;
    assert.equal(await f.triage.startFiles(f.root, r.scanId, {}, 'shop'), 'claudeOnly');
    assert.equal(f.launched.length, 0);
    assert.deepEqual([(await f.view(r)).off, (await f.view(r)).run], [true, null]);
    f.claude = true;
    await f.triage.startFiles(f.root, r.scanId, {}, 'shop');
    const [card] = await f.bot.cards();
    await f.bot.say([card.id, 'keep']);
    assert.equal((await f.view(r)).off, false);
    f.claude = false;
    assert.deepEqual([(await f.view(r)).off, (await f.view(r)).marks.length], [true, 1]);
  }));

test('too many folders are put together with those around them, and what is left out is counted', () => {
  const look = (rel: string, size = 1): FileLook => ({ id: 0, rel, size, mtime: 1, category: 'safe', signals: [], sessions: [], git: 'ignored', cited: false, alive: false });
  const nested = Array.from({ length: 30 }, (_, i) => look(`out/run-${i % 3}/part-${i}/f.png`));
  assert.equal(lotsOf(nested, 50).lots.length, 30);
  const folded = lotsOf(nested, 10);
  assert.deepEqual(folded.lots.map((l) => [l.dir, l.folders, l.files.length]), [['out/run-0', 10, 10], ['out/run-1', 10, 10], ['out/run-2', 10, 10]]);
  assert.equal(folded.skipped, 0);
  const flat = lotsOf(Array.from({ length: 12 }, (_, i) => look(`dir-${i}/f.png`, i)), 10);
  assert.deepEqual([flat.lots.length, flat.skipped, flat.lots[0].dir], [10, 2, 'dir-11'], 'the smallest wait');
});

// ---------- copies of projects ----------

interface Copies {
  repo: string;
  bin: string;
  old: OldTrees;
  triage: PurgeTriage;
  launched: TriageLaunch[];
  bot: ReturnType<typeof agent>;
  /** A copy with one commit, pushed or not. */
  copy(topic: string, pushed?: boolean): Promise<string>;
}

async function withCopies(body: (c: Copies) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hub-triage-trees-')));
  try {
    const remote = join(base, 'remote.git');
    const repo = join(base, 'shop');
    const bin = join(base, 'bin');
    mkdirSync(bin);
    run(base, 'init', '-q', '--bare', '-b', 'main', remote);
    put(join(repo, 'main.ts'), 'SYNTHETIC');
    put(join(repo, '.gitignore'), '.env\n.aibox/\n');
    run(base, 'init', '-q', '-b', 'main', repo);
    run(repo, 'add', '.');
    run(repo, 'commit', '-q', '-m', 'Create fixture');
    run(repo, 'remote', 'add', 'origin', remote);
    run(repo, 'push', '-q', '-u', 'origin', 'main');
    const old = new OldTrees({
      dataDir: base, fresh: false, repos: () => [repo], posts: () => [], hold: () => null, owned: () => [],
      trash: async (path) => renameSync(path, join(bin, basename(path))), changed: () => undefined, now: () => Date.now() + 48 * HOUR, inUse: async () => new Set(),
    });
    const launched: TriageLaunch[] = [];
    const triage = new PurgeTriage({
      purge: { look: async () => null, trash: async () => assert.fail('no file here'), key: (p) => p },
      trees: old,
      open: () => [], ready: () => true,
      launch: (l) => (launched.push(l), { id: 'w1', name: 'tri-copies' }),
      stop: () => undefined,
      changed: () => undefined,
      lang: () => 'en',
    });
    const copy = async (topic: string, pushed = true) => {
      const { tree } = await makeTree(repo, '', topic);
      put(join(tree.path, `${topic}.ts`), 'SYNTHETIC');
      run(tree.path, 'add', '.');
      run(tree.path, 'commit', '-q', '-m', `Add ${topic}`);
      if (pushed) run(tree.path, 'push', '-q', 'origin', 'HEAD');
      return tree.path;
    };
    await body({ repo, bin, old, triage, launched, bot: agent(() => triage, launched), copy });
  } finally {
    await dropFolder(base);
  }
}

// Each on a repo of its own, and most of the time spent waiting for git: together.
describe('copies of projects', { concurrency: 4 }, () => {
  test('the state of a copy: registered, changed, pushed, in the main branch, and a print that follows each', () =>
    withCopies(async ({ repo, copy }) => {
      const path = await copy('cart', false);
      const tree = { path, repo, branch: run(path, 'branch', '--show-current') };
      const look = async () => {
        const s = await treeState(tree as never);
        assert.ok(s);
        return s;
      };
      const first = await look();
      assert.deepEqual([first.registered, first.changes, first.unpushed, first.merged, first.main, first.subjects], [true, 0, 1, false, 'origin/main', ['Add cart']]);
      assert.equal((await look()).print, first.print, 'the same while nothing moves');

      // Held by another local branch: enough to remove a copy, not to call it pushed.
      run(repo, 'branch', 'aside', tree.branch);
      assert.equal((await look()).unpushed, 1);

      run(path, 'push', '-q', 'origin', 'HEAD');
      const pushed = await look();
      assert.deepEqual([pushed.unpushed, pushed.merged], [0, false]);

      put(join(path, 'main.ts'), 'CHANGED');
      put(join(path, 'new.ts'), 'NEW');
      const changed = await look();
      assert.deepEqual([changed.changes, [...changed.changed].sort()], [2, ['main.ts', 'new.ts']]);
      assert.notEqual(changed.print, pushed.print);
      appendFileSync(join(path, 'new.ts'), ' AGAIN');
      assert.notEqual((await look()).print, changed.print, 'a change inside a file already changed');

      run(path, 'add', '.');
      run(path, 'commit', '-q', '-m', 'Change more');
      const ahead = await look();
      assert.deepEqual([ahead.changes, ahead.unpushed], [0, 1]);
      run(path, 'push', '-q', 'origin', 'HEAD', 'HEAD:main');
      run(repo, 'fetch', '-q', 'origin');
      assert.deepEqual([(await look()).unpushed, (await look()).merged], [0, true]);
      assert.equal(await treeState({ path: join(repo, 'nowhere'), repo, branch: 'x' } as never), null, 'git cannot tell');
    }));

  test('copies with work not committed or not pushed are never deletable; the others go as a whole, to the trash', () =>
    withCopies(async ({ repo, bin, old, triage, launched, bot, copy }) => {
      const done = await copy('done');
      const local = await copy('local', false);
      const dirty = await copy('dirty');
      put(join(dirty, 'draft.ts'), 'ONLY HERE');
      // Another local branch holds its commit: the usual rules would let it go, a verdict may not.
      run(repo, 'branch', 'aside', run(local, 'branch', '--show-current'));
      await old.look();
      assert.equal(await triage.startTrees(null, 'copies'), '');
      assert.equal(realpathSync(launched[0].cwd), repo, 'never in a copy: it could not be removed');
      const cards = await bot.cards();
      assert.deepEqual(cards.map((c) => c.path).sort(), [dirty, done, local].sort());
      await bot.say(...cards.map((c) => [c.id, 'deletable'] as [string, string]));
      const view = await triage.viewTrees();
      assert.equal(markOf(view, done)?.verdict, 'deletable');
      assert.equal(markOf(view, local)?.verdict, 'check');
      assert.ok(markOf(view, local)?.caps.includes('unpushed'));
      assert.equal(markOf(view, dirty)?.verdict, 'check');
      assert.ok(markOf(view, dirty)?.caps.includes('changes'));

      const gone = await triage.clean([done, local, dirty]);
      assert.deepEqual([gone.removed, gone.kept], [1, 2]);
      assert.ok(existsSync(join(bin, basename(done), 'done.ts')) && !existsSync(done));
      assert.ok(existsSync(local) && existsSync(dirty));
      triage.ended(launched[0].run);
      assert.equal((await triage.viewTrees()).run?.state, 'done');
    }));

  test('a copy that moved since its verdict stays, and is not put away later behind the user', () =>
    withCopies(async ({ old, triage, bot, copy }) => {
      const head = await copy('head');
      const edit = await copy('edit');
      await old.look();
      await triage.startTrees([head, edit], 'copies');
      await bot.say(...(await bot.cards()).map((c) => [c.id, 'deletable'] as [string, string]));
      // Both end clean and pushed: only what the verdict was about has changed.
      run(head, 'commit', '-q', '--allow-empty', '-m', 'One more');
      run(head, 'push', '-q', 'origin', 'HEAD');
      put(join(edit, 'edit.ts'), 'CHANGED');
      assert.deepEqual([(await triage.clean([head, edit])).removed, existsSync(head), existsSync(edit)], [0, true, true]);
      const view = await triage.viewTrees();
      assert.deepEqual([markOf(view, head)?.verdict, markOf(view, head)?.stale], ['check', true]);
      assert.equal(markOf(view, edit)?.stale, true);
      await old.look();
      assert.ok(existsSync(head) && existsSync(edit));
    }));

  test('a copy left alone for good is not given to the agent, and the target of the copies is its own', () =>
    withCopies(async ({ old, triage, copy }) => {
      const mine = await copy('mine');
      await old.look();
      await old.clean([], [mine]);
      assert.equal(await triage.startTrees(null, 'copies'), 'empty');
      triage.stop(TREES_TARGET);
      assert.equal((await triage.viewTrees()).run?.error, 'empty');
    }));
});
