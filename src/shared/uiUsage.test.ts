import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { addBatch, AWAITED, DAYS_KEPT, dayKey, dayText, emptyDay, exportText, hardlyUsed, IDS_MAX, isUse, isView, lastDays, parseDay, PLACED, reportOf, summarize, usageFacts, usageHistory, USES, VIEWS, ZONES, type UsageDay } from './uiUsage';

const NOW = new Date(2027, 0, 31, 15).getTime();
const day = (key: string, uses: Record<string, number>, views: UsageDay['views'] = {}): UsageDay => ({ ...emptyDay(key), launches: 1, uses, views });

test('what the page counts adds up in its day', () => {
  const d = emptyDay('2027-01-31');
  assert.equal(addBatch(d, { uses: { 'nav.ideas': 1 }, views: { 'ideas.list': { opens: 1, ms: 4_000 } } }), true);
  assert.equal(addBatch(d, { uses: { 'nav.ideas': 2, 'settings:button:caps-chip': 1 }, views: { 'ideas.list': { opens: 0, ms: 6_000 } } }), true);
  assert.deepEqual({ ...d.uses }, { 'nav.ideas': 3, 'settings:button:caps-chip': 1 });
  assert.deepEqual({ ...d.views }, { 'ideas.list': { opens: 1, ms: 10_000 } });
});

test('only names written in the code get in', () => {
  const d = emptyDay('2027-01-31');
  const refused = [
    'hello the client wants a refund', '/home/user/shop', 'C:\\Users\\user\\shop', 'nav.unknown', 'shop-website', 'alice@example.com', '', '__proto__', 'constructor',
    'nowhere:button:btn', 'nav:paragraph:x', 'nav:button:Alice Martin', 'nav:button:a:b', `nav:button:${'x'.repeat(60)}`,
  ];
  const batch = { uses: Object.fromEntries(refused.map((id) => [id, 1])), views: Object.fromEntries(refused.map((id) => [id, { opens: 1, ms: 1 }])), text: 'a message', path: '/home/user' };
  assert.equal(addBatch(d, batch), false);
  assert.equal(dayText(d), dayText(emptyDay('2027-01-31')));
  for (const junk of [null, undefined, 'x', 3, [], { uses: 'x', views: [1] }, { uses: { 'nav.ideas': 'two' } }, { uses: { 'nav.ideas': -1 } }, { uses: { 'nav.ideas': NaN } }, { views: { purge: 'long' } }]) assert.equal(addBatch(d, junk), false);
});

test('a day cannot grow without end', () => {
  const d = emptyDay('2027-01-31');
  for (let i = 0; i < IDS_MAX + 50; i++) addBatch(d, { uses: { [`app:button:c${i}`]: 1 } });
  assert.equal(Object.keys(d.uses).length, IDS_MAX);
  addBatch(d, { uses: { 'app:button:c0': 1e12 }, views: { purge: { opens: 1, ms: 1e12 } } });
  assert.ok(d.uses['app:button:c0'] <= 5_001);
  assert.ok(d.views.purge.ms <= 3_600_000);
});

test('a day is read back as it was written, and a damaged file is an empty day', () => {
  const d = day('2027-01-31', { 'nav.ideas': 2, 'old-zone.gone': 4 }, { purge: { opens: 1, ms: 9_000 } });
  const back = parseDay('2027-01-31', dayText(d));
  assert.deepEqual({ ...back.uses }, d.uses, 'a control since removed from the code stays readable');
  assert.deepEqual({ ...back.views }, d.views);
  assert.equal(back.launches, 1);
  for (const text of ['', '{', 'null', '[]', '{"uses":{"a b":1,"/home/user":2}}']) assert.equal(dayText(parseDay('2027-01-31', text)), dayText(emptyDay('2027-01-31')));
});

test('days are local ones, without a hole at a clock change', () => {
  assert.equal(dayKey(new Date(2027, 0, 5, 23, 59).getTime()), '2027-01-05');
  for (const month of [2, 9]) {
    const days = lastDays(30, new Date(2027, month, 31, 0, 30).getTime());
    assert.equal(new Set(days).size, 30);
    assert.equal(days[29], `2027-${String(month + 1).padStart(2, '0')}-31`);
  }
  assert.equal(lastDays(DAYS_KEPT, NOW).length, DAYS_KEPT);
});

test('a period lists every id of the page, those at zero included, and its own days only', () => {
  const days = [day('2027-01-10', { 'nav.ideas': 5 }), day('2027-01-30', { 'nav.purge': 3 }, { purge: { opens: 3, ms: 50_000 }, master: { opens: 1, ms: 10_000 }, worker: { opens: 1, ms: 9_000 } }), day('2027-01-31', { 'nav.purge': 1, 'nav.mcp': 1 })];
  const week = summarize({ days }, 7, NOW);
  assert.equal(week.days.length, 7);
  // The worker beside the master: that time passed once.
  assert.deepEqual(week.days.slice(-2), [{ day: '2027-01-30', uses: 3, ms: 60_000 }, { day: '2027-01-31', uses: 2, ms: 0 }]);
  assert.deepEqual(week.uses[0], { id: 'nav.purge', n: 4 });
  assert.equal(week.uses.length, PLACED.length);
  assert.equal(week.views.length, VIEWS.length);
  assert.equal(week.uses.find((u) => u.id === 'nav.ideas')?.n, 0);
  assert.equal(summarize({ days }, 30, NOW).uses[0].id, 'nav.ideas');

  const rare = hardlyUsed(week);
  assert.ok(rare.some((r) => r.id === 'nav.ideas' && r.n === 0));
  assert.ok(rare.some((r) => r.id === 'nav.mcp' && r.n === 1));
  assert.ok(!rare.some((r) => r.id === 'nav.purge' || (r.kind === 'view' && r.id === 'purge')));
  assert.equal(rare[0].n, 0);
});

test('the history gives each id its use per day and its last day', () => {
  const { uses, views } = usageHistory([day('2027-01-10', { 'nav.ideas': 5 }, { 'ideas.list': { opens: 2, ms: 10 } }), day('2027-01-12', { 'nav.ideas': 1 }, { 'ideas.list': { opens: 0, ms: 10 } })]);
  assert.deepEqual(uses['nav.ideas'], { perDay: { '2027-01-10': 5, '2027-01-12': 1 }, last: '2027-01-12' });
  assert.deepEqual(views['ideas.list'], { perDay: { '2027-01-10': 2, '2027-01-12': 1 }, last: '2027-01-12' });
  assert.deepEqual(uses['nav.purge'], { perDay: {}, last: null });
  assert.equal(Object.keys(views).length, VIEWS.length);
});

test('a control the page does not have yet is never said unused', () => {
  const report = reportOf('/data/ui-usage', true, [day('2027-01-31', { 'nav.mcp': 1 })], NOW);
  const facts = JSON.parse(usageFacts(report, 30, NOW));
  const lists = {
    hardlyUsed: hardlyUsed(summarize(report, 30, NOW)).map((r) => r.id),
    export: JSON.parse(exportText(report.days, 'json', NOW)).known.uses,
    ui_usage: Object.keys(facts.unusedControls),
    history: Object.keys(usageHistory(report.days).uses),
  };
  for (const [name, ids] of Object.entries(lists)) {
    assert.deepEqual(ids.filter((id: string) => AWAITED.has(id)), [], name);
    assert.ok(ids.includes('nav.purge'), name);
  }
});

test('a day whose file holds a word every object has is read like the others', () => {
  const word = 'constructor' as string;
  const back = parseDay('2027-01-31', JSON.stringify({ launches: 1, uses: { [word]: 2 }, views: { [word]: { opens: 1, ms: 5 } } }));
  assert.equal(back.uses[word], 2);
  const report = reportOf('/data/ui-usage', true, [back], NOW);
  assert.equal(report.last.uses[word], '2027-01-31');
  assert.equal(usageHistory([back]).views[word].last, '2027-01-31');
  assert.equal(JSON.parse(usageFacts(report, 30, NOW)).clicks[word], 2);
});

test('an export holds every day kept, and the ids of the page', () => {
  const all = [day('2026-06-01', { 'nav.ideas': 2 }, { purge: { opens: 1, ms: 61_000 } }), day('2027-01-31', { 'nav.mcp': 1 })];
  const json = JSON.parse(exportText(all, 'json', NOW));
  assert.equal(json.format, 'ai-box-usage');
  assert.deepEqual(json.days.map((d: UsageDay) => d.day), ['2026-06-01', '2027-01-31']);
  assert.deepEqual(json.known.uses, [...PLACED]);
  assert.equal(
    exportText(all, 'csv', NOW),
    'day,kind,id,count,seconds\n2026-06-01,launch,,1,\n2026-06-01,view,purge,1,61\n2026-06-01,use,nav.ideas,2,\n2027-01-31,launch,,1,\n2027-01-31,use,nav.mcp,1,\n',
  );
});

test('the tool says what was used, what was not and when it last was', () => {
  const report = reportOf('/data/ui-usage', true, [day('2026-06-01', { 'nav.ideas': 2 }), day('2027-01-31', { 'nav.mcp': 1 }, { mcp: { opens: 1, ms: 90_000 } })], NOW);
  assert.equal(report.days.length, 1);
  const facts = JSON.parse(usageFacts(report, 30, NOW));
  assert.deepEqual(facts.period, { days: 30, from: '2027-01-02', to: '2027-01-31', countedSince: '2026-06-01', launches: 1 });
  assert.deepEqual(facts.clicks, { 'nav.mcp': 1 });
  assert.deepEqual(facts.sections, { mcp: { opens: 1, minutes: 1.5 } });
  assert.equal(facts.unusedControls['nav.ideas'], '2026-06-01');
  assert.equal(facts.unusedControls['nav.purge'], 'never');
  assert.equal(facts.note, undefined);
  assert.ok(!usageFacts(report, 30, NOW).includes('/data'), 'not the folder');
  assert.match(JSON.parse(usageFacts({ ...report, on: false }, 7, NOW)).note, /switched off/);
});

// ---------- the lists and the page say the same ----------

const RENDERER = 'src/renderer';
const sources = readdirSync(RENDERER)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !['i18n.ts', 'usageNames.ts'].includes(f))
  .map((f) => readFileSync(`${RENDERER}/${f}`, 'utf8'))
  .concat(readFileSync(`${RENDERER}/index.html`, 'utf8'))
  .join('\n');
/** Ids the code puts together, by the piece of code that does it. */
const COMPOSED: [code: string, ids: string[]][] = [
  ['`git.${kind}`', ['git.fetch', 'git.pull', 'git.push']],
  ['`purge.tab-${tab}`', ['purge.tab-scan', 'purge.tab-history', 'purge.tab-rules', 'purge.tab-help']],
  ["view === 'compose' ? 'ideas.write' : `ideas.${view}`", ['ideas.list', 'ideas.drafts']],
  ['dataset.view = `ideas.${this.view}`', ['ideas.list', 'ideas.compose', 'ideas.drafts']],
  ['`settings.${this.section}`', VIEWS.filter((v) => v.startsWith('settings.'))],
  ['this.root.dataset.view = this.kind', ['mcp', 'skills']],
];
const placed = (id: string) => sources.includes(`'${id}'`) || sources.includes(`"${id}"`) || COMPOSED.some(([code, ids]) => ids.includes(id) && sources.includes(code));

test('every known id is placed somewhere in the page', () => {
  assert.deepEqual(USES.filter((id) => !placed(id) && !AWAITED.has(id)), []);
  assert.deepEqual(VIEWS.filter((id) => !placed(id)), []);
  assert.deepEqual([...AWAITED].filter((id) => !isUse(id) || placed(id)), [], 'in the page by now: out of AWAITED (uiUsage.ts)');
  for (const [code] of COMPOSED) assert.ok(sources.includes(code), `no longer in the code: ${code}`);
});

test('every id the code puts together says above which ones it makes', () => {
  // `zone.…${…}`, the texts asked from i18n.ts and the types aside: without this, an id placed that way would go unseen.
  const made = [...sources.matchAll(/(\btn?\()?`([a-z-]+)\.[a-z-]*\$\{[^`]*`/g)].filter((m) => !m[1] && ZONES.has(m[2]) && !m[0].includes('${string}')).map((m) => m[0]);
  assert.ok(made.length >= 4, 'the search still finds them');
  assert.deepEqual(made.filter((code) => !COMPOSED.some(([known]) => known.includes(code))), [], 'to add to COMPOSED, with the ids it makes');
});

test('every id placed in the page is known', () => {
  const found = (attribute: string, property: string) =>
    [...sources.matchAll(new RegExp(`(?:${attribute}="|${attribute}',\\s*'|dataset\\.${property} = ')([^"'<>]+)["']`, 'g'))].map((m) => m[1]);
  const tracks = found('data-track', 'track');
  const views = found('data-view', 'view');
  assert.ok(tracks.length >= 2 && views.length >= 10, 'the search still finds them');
  assert.deepEqual(tracks.filter((id) => !isUse(id)), []);
  assert.deepEqual(views.filter((id) => !isView(id)), []);
  assert.equal(new Set<string>(USES).size, USES.length);
});
