// How the app itself is used: which sections are opened and for how long, which controls are clicked. Counted on this
// computer and kept there, as totals per local day (docs/usage-locale.md). Everything counted is a fixed name written
// in the code: the lists below say them all, and nothing else is accepted, so no text, path or name of the user's can
// get in. Pure: main/uiUsage.ts keeps the files, renderer/track.ts listens.

/**
 * The controls known by name, `data-track="<zone>.<action>"` in the page. `uiUsage.test.ts` refuses an id placed in the
 * page and missing here, and the reverse.
 */
export const USES = [
  // The master's header.
  'nav.decisions', 'nav.ideas', 'nav.mcp', 'nav.skills', 'nav.purge', 'nav.services', 'nav.settings', 'nav.update',
  // The sidebar.
  'side.new-conversation', 'side.master', 'side.worker', 'side.subagent', 'side.worker-sleep', 'side.worker-wake', 'side.worker-stop',
  'side.worker-remove', 'side.folder-add', 'side.folder-toggle', 'side.services', 'side.closed-toggle', 'side.closed-clear',
  // The status bar.
  'status.cost', 'status.to-approve',
  // The message field and its buttons.
  'composer.attach', 'composer.sketch', 'composer.mode', 'composer.remote', 'composer.model', 'composer.favorites', 'composer.effort',
  'composer.slash', 'composer.autonomy', 'composer.dictation', 'composer.send', 'composer.stop',
  // The screenshot window, its button in the drawing window and its shortcut in the settings.
  'capture.start', 'capture.sketch', 'capture.retake', 'capture.tool-text', 'capture.target', 'capture.cancel', 'capture.attach', 'capture.send',
  'capture.retry', 'capture.dismiss', 'capture.shortcut-change', 'capture.shortcut-off', 'capture.shortcut-on', 'capture.shortcut-cancel',
  // A conversation.
  'chat.copy-message', 'chat.copy-code', 'chat.report-more', 'chat.to-end', 'chat.hide-worker', 'chat.allow', 'chat.always', 'chat.deny',
  'chat.answer', 'chat.subagent',
  'topics.all', 'topics.open', 'topics.group', 'topics.delete',
  'decisions.answer', 'decisions.detail', 'decisions.peek', 'decisions.past', 'decisions.send',
  // The ideas panel.
  'ideas.tab-notebook', 'ideas.tab-forum', 'ideas.add', 'ideas.launch', 'ideas.done', 'ideas.delete', 'ideas.publish',
  'ideas.quick-add', 'ideas.see-notebook', 'ideas.reopen', 'ideas.show-done', 'ideas.delete-confirm', 'ideas.delete-cancel',
  'ideas.list', 'ideas.write', 'ideas.drafts', 'ideas.read', 'ideas.vote', 'ideas.send', 'ideas.filter', 'ideas.refresh',
  'mcp.add', 'mcp.refresh', 'mcp.connect', 'skills.add', 'skills.switch',
  'purge.project', 'purge.trees', 'purge.add-project', 'purge.open-folder', 'purge.scan', 'purge.tab-scan', 'purge.tab-history', 'purge.tab-rules',
  'purge.tab-help', 'purge.empty-scratch', 'purge.trash', 'purge.trash-confirm', 'purge.restore',
  'purge.agent-start', 'purge.agent-start-group', 'purge.agent-start-folder', 'purge.agent-stop', 'purge.agent-delete-group', 'purge.agent-delete-folder',
  'services.stop', 'services.start-now', 'services.log', 'services.graph-range', 'services.graph-help',
  // The git panel.
  'git.fold', 'git.repo', 'git.branch', 'git.fetch', 'git.pull', 'git.push', 'git.sync', 'git.more', 'git.commit', 'git.stage', 'git.unstage',
  'git.section', 'git.filter',
  'cost.provider', 'cost.period', 'cost.tokens', 'tokens.period', 'tokens.category',
  'past.open-topic', 'palette.run',
  'settings.section', 'settings.restart', 'settings.usage-period', 'settings.usage-more', 'settings.usage-folder', 'settings.usage-export', 'settings.usage-clear',
  // From the keyboard, without a click.
  'key.palette', 'key.settings', 'key.find', 'key.git', 'key.favorites', 'key.new-conversation', 'key.switch', 'key.send', 'key.stop', 'key.dictation', 'key.decisions',
] as const;
export type UseId = (typeof USES)[number];

/**
 * Named ahead for branches not merged yet: no list shows them while the page does not have them, where zero would read
 * as "never used". `uiUsage.test.ts` refuses one still here once it is placed.
 */
export const AWAITED: ReadonlySet<string> = new Set<UseId>([
  'ideas.tab-notebook', 'ideas.tab-forum', 'ideas.quick-add', 'ideas.add', 'ideas.see-notebook', 'ideas.launch', 'ideas.done', 'ideas.publish', 'ideas.delete',
  'ideas.delete-confirm', 'ideas.delete-cancel', 'ideas.reopen', 'ideas.show-done', 'services.graph-range', 'services.graph-help',
  'purge.agent-start', 'purge.agent-start-group', 'purge.agent-start-folder', 'purge.agent-stop', 'purge.agent-delete-group', 'purge.agent-delete-folder',
  'capture.start', 'capture.sketch', 'capture.retake', 'capture.tool-text', 'capture.target', 'capture.cancel', 'capture.attach', 'capture.send',
  'capture.retry', 'capture.dismiss', 'capture.shortcut-change', 'capture.shortcut-off', 'capture.shortcut-on', 'capture.shortcut-cancel',
]);
/** The controls the page has: one that is never used still shows in the report, at zero. */
export const PLACED: readonly UseId[] = USES.filter((id) => !AWAITED.has(id));

/** What can be in view, `data-view` on its element; the conversations and the decisions table are told by the page's own state. */
export const VIEWS = [
  'master', 'worker', 'decisions', 'ideas.list', 'ideas.compose', 'ideas.drafts', 'mcp', 'skills', 'purge', 'services', 'past', 'cost', 'tokens',
  'settings.general', 'settings.accounts', 'settings.github', 'settings.workspace', 'settings.repos', 'settings.sessions', 'settings.team',
  'settings.usage', 'settings.about', 'onboarding', 'palette', 'sketch', 'new-conversation', 'subagent', 'release-notes',
] as const;
export type ViewId = (typeof VIEWS)[number];

const zoneOf = (id: string) => id.split('.')[0];
/** Where an id can belong: the zones of both lists, and those only unnamed controls are found in. */
export const ZONES: ReadonlySet<string> = new Set([...USES.map(zoneOf), ...VIEWS.map(zoneOf), 'menu', 'app']);
/** What an unnamed control is. */
export const ROLES: ReadonlySet<string> = new Set(['button', 'link', 'summary', 'select', 'checkbox', 'radio', 'tab', 'switch', 'option', 'menuitem', 'input']);

const KNOWN_USES: ReadonlySet<string> = new Set(USES);
const KNOWN_VIEWS: ReadonlySet<string> = new Set(VIEWS);
/** A class of the stylesheet: the page's classes are written in the code, those of an agent's message are removed (chat.ts). */
export const CLASS = /^[a-z][a-z0-9-]{0,39}$/;
/** What a day's file may hold: an id no longer in the lists (a control since removed) stays readable. */
const SHAPE = /^[a-z][a-z0-9-]{0,39}(?:\.[a-z][a-z0-9-]{0,39}|(?::[a-z][a-z0-9-]{0,39}){1,2})?$/;

export const isUse = (id: string): id is UseId => KNOWN_USES.has(id);
export const isView = (id: string): id is ViewId => KNOWN_VIEWS.has(id);
/** A control without a name of its own: `zone:role` or `zone:role:class`. */
function isDerived(id: string): boolean {
  const [zone, role, cls, ...rest] = id.split(':');
  return rest.length === 0 && ZONES.has(zone) && ROLES.has(role ?? '') && (cls === undefined || CLASS.test(cls));
}

/** A view over a day: how many times it came in view, and for how long, the window in front. */
export interface ViewCount {
  opens: number;
  ms: number;
}
/** What the page counted since its last report. */
export interface UsageBatch {
  uses: Record<string, number>;
  views: Record<string, ViewCount>;
}
/** One local day, as its file holds it. */
export interface UsageDay extends UsageBatch {
  /** "2027-01-31". */
  day: string;
  /** Starts of the app that counted something that day. */
  launches: number;
}

/** Days kept: a little over a year. */
export const DAYS_KEPT = 400;
/** Ids one day may hold: far more than the page has. */
export const IDS_MAX = 400;
/** Sent every minute: more than this in one report is not a count. */
const BATCH_USES_MAX = 5_000;
const BATCH_MS_MAX = 60 * 60_000;
/** Opened or clicked this many times over a period, or fewer: hardly used. */
export const RARE = 2;

export const PERIODS = [7, 30] as const;
export type Period = (typeof PERIODS)[number];

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const count = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, Math.round(v)) : 0);

/** The local day of a moment, as the files are named. */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const isDayKey = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** The last `n` local days up to `at`'s, oldest first. */
export function lastDays(n: number, at: number): string[] {
  const d = new Date(at);
  return Array.from({ length: n }, (_, i) => dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (n - 1 - i), 12).getTime()));
}

// No prototype: an id is looked up by name.
export const emptyDay = (day: string): UsageDay => ({ day, launches: 0, uses: Object.create(null) as Record<string, number>, views: Object.create(null) as Record<string, ViewCount> });

const room = (rec: Record<string, unknown>, id: string) => id in rec || Object.keys(rec).length < IDS_MAX;

function add(day: UsageDay, raw: unknown, use: (id: string) => boolean, view: (id: string) => boolean, max: { uses: number; ms: number }): boolean {
  let changed = false;
  for (const [id, v] of Object.entries(obj(obj(raw).uses))) {
    const n = count(v, max.uses);
    if (!n || !use(id) || !room(day.uses, id)) continue;
    day.uses[id] = (day.uses[id] ?? 0) + n;
    changed = true;
  }
  for (const [id, v] of Object.entries(obj(obj(raw).views))) {
    const opens = count(obj(v).opens, max.uses);
    const ms = count(obj(v).ms, max.ms);
    if (!(opens || ms) || !view(id) || !room(day.views, id)) continue;
    const before = day.views[id] ?? { opens: 0, ms: 0 };
    day.views[id] = { opens: before.opens + opens, ms: before.ms + ms };
    changed = true;
  }
  return changed;
}

/** Adds what the page counted to a day, leaving out all that is not one of the code's own names; false when nothing was left. */
export const addBatch = (day: UsageDay, batch: unknown): boolean =>
  add(day, batch, (id) => isUse(id) || isDerived(id), isView, { uses: BATCH_USES_MAX, ms: BATCH_MS_MAX });

/** A day's file read back; what cannot be read is left out. */
export function parseDay(day: string, text: string): UsageDay {
  const out = emptyDay(day);
  try {
    const raw = obj(JSON.parse(text));
    out.launches = count(raw.launches, 100_000);
    const shaped = (id: string) => SHAPE.test(id);
    add(out, raw, shaped, shaped, { uses: Number.MAX_SAFE_INTEGER, ms: 86_400_000 });
  } catch {
    // Damaged: the day starts again from zero.
  }
  return out;
}
export const dayText = (d: UsageDay): string => JSON.stringify({ version: 1, ...d });

/** One id's use, day by day, and the last day it was used (null: never, over the days given). */
export interface IdHistory {
  /** Only the days it was used: clicks, or times opened. */
  perDay: Record<string, number>;
  last: string | null;
}
/**
 * Every id of the page and every other one met, with its use per day and its last day: what a study starts from ("this
 * section was not opened for 30 days").
 */
export function usageHistory(days: UsageDay[]): { uses: Record<string, IdHistory>; views: Record<string, IdHistory> } {
  // No prototype: a day's file may hold any word as an id, "constructor" included.
  const start = (ids: readonly string[]) => Object.assign(Object.create(null) as Record<string, IdHistory>, Object.fromEntries(ids.map((id) => [id, { perDay: {}, last: null }])));
  const uses = start(PLACED);
  const views = start(VIEWS);
  const note = (into: Record<string, IdHistory>, id: string, day: string, n: number) => {
    const h = (into[id] ??= { perDay: {}, last: null });
    h.perDay[day] = n;
    if (!h.last || day > h.last) h.last = day;
  };
  for (const d of days) {
    for (const [id, n] of Object.entries(d.uses)) note(uses, id, d.day, n);
    // Left open over midnight, a section was used that day too.
    for (const [id, v] of Object.entries(d.views)) note(views, id, d.day, Math.max(1, v.opens));
  }
  return { uses, views };
}

/** What the Usage section and the hub's tool show. */
export interface UsageReport {
  /** The count is on. */
  on: boolean;
  /** The folder the files are in. */
  dir: string;
  /** The first day counted; null: nothing yet. */
  since: string | null;
  /** The days counted among the last 30, oldest first. */
  days: UsageDay[];
  /** The last day of each id used since the start, over all the days kept. */
  last: { uses: Record<string, string>; views: Record<string, string> };
}

export function reportOf(dir: string, on: boolean, all: UsageDay[], now: number): UsageReport {
  const shown = new Set(lastDays(PERIODS[PERIODS.length - 1], now));
  const history = usageHistory(all);
  const last = (of: Record<string, IdHistory>) => Object.fromEntries(Object.entries(of).flatMap(([id, h]) => (h.last ? [[id, h.last]] : [])));
  return { dir, on, since: all[0]?.day ?? null, days: all.filter((d) => shown.has(d.day)), last: { uses: last(history.uses), views: last(history.views) } };
}

export interface UseLine {
  id: string;
  n: number;
}
export interface ViewLine extends ViewCount {
  id: string;
}
/** A period: every id of the page, zero included, most used first; and for each of its days, the actions and the time at the app. */
export interface UsageSummary {
  days: { day: string; uses: number; ms: number }[];
  uses: UseLine[];
  views: ViewLine[];
  launches: number;
}

export function summarize(report: Pick<UsageReport, 'days'>, period: number, now: number): UsageSummary {
  const byDay = new Map(report.days.map((d) => [d.day, d]));
  const uses = new Map<string, number>(PLACED.map((id) => [id, 0]));
  const views = new Map<string, ViewCount>(VIEWS.map((id) => [id, { opens: 0, ms: 0 }]));
  let launches = 0;
  const days = lastDays(period, now).map((day) => {
    const d = byDay.get(day);
    const line = { day, uses: 0, ms: 0 };
    if (!d) return line;
    launches += d.launches;
    for (const [id, n] of Object.entries(d.uses)) {
      uses.set(id, (uses.get(id) ?? 0) + n);
      line.uses += n;
    }
    for (const [id, v] of Object.entries(d.views)) {
      const sum = views.get(id) ?? { opens: 0, ms: 0 };
      views.set(id, { opens: sum.opens + v.opens, ms: sum.ms + v.ms });
      // A worker shows beside the master or the decisions, never alone: its time is theirs already.
      if (id !== 'worker') line.ms += v.ms;
    }
    return line;
  });
  return {
    days,
    launches,
    uses: [...uses].map(([id, n]) => ({ id, n })).sort((a, b) => b.n - a.n),
    views: [...views].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.ms - a.ms || b.opens - a.opens),
  };
}

/** Of a period: the known sections and controls hardly used, never first. */
export function hardlyUsed(s: UsageSummary): { kind: 'view' | 'use'; id: string; n: number }[] {
  return [
    ...s.views.flatMap((v) => (isView(v.id) && v.opens <= RARE ? [{ kind: 'view' as const, id: v.id, n: v.opens }] : [])),
    ...s.uses.flatMap((u) => (isUse(u.id) && u.n <= RARE ? [{ kind: 'use' as const, id: u.id, n: u.n }] : [])),
  ].sort((a, b) => a.n - b.n);
}

export const EXPORT_FORMATS = ['json', 'csv'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Every day kept, in a file made to be studied (docs/usage-locale.md). */
export function exportText(all: UsageDay[], format: ExportFormat, now: number): string {
  if (format === 'json') {
    return `${JSON.stringify({ format: 'ai-box-usage', version: 1, exportedAt: new Date(now).toISOString(), known: { uses: PLACED, views: VIEWS }, days: all }, null, 2)}\n`;
  }
  // Ids, days and figures only: nothing to quote.
  const rows = all.flatMap((d) => [
    [d.day, 'launch', '', d.launches, ''],
    ...Object.entries(d.views).map(([id, v]) => [d.day, 'view', id, v.opens, Math.round(v.ms / 1000)]),
    ...Object.entries(d.uses).map(([id, n]) => [d.day, 'use', id, n, '']),
  ]);
  return `${[['day', 'kind', 'id', 'count', 'seconds'], ...rows].map((r) => r.join(',')).join('\n')}\n`;
}

/** What the hub's tool gives an agent: a period's totals, each id with its last day, the never used ones by name alone. */
export function usageFacts(report: UsageReport, period: number, now: number): string {
  const s = summarize(report, period, now);
  return JSON.stringify({
    ...(report.on ? {} : { note: 'The count is switched off in Settings > Usage: nothing newer is counted.' }),
    period: { days: period, from: s.days[0].day, to: s.days[s.days.length - 1].day, countedSince: report.since, launches: s.launches },
    sections: Object.fromEntries(s.views.filter((v) => v.opens || v.ms).map((v) => [v.id, { opens: v.opens, minutes: Math.round(v.ms / 6_000) / 10 }])),
    clicks: Object.fromEntries(s.uses.filter((u) => u.n).map((u) => [u.id, u.n])),
    unusedSections: Object.fromEntries(s.views.filter((v) => !v.opens && !v.ms).map((v) => [v.id, report.last.views[v.id] ?? 'never'])),
    unusedControls: Object.fromEntries(s.uses.filter((u) => !u.n).map((u) => [u.id, report.last.uses[u.id] ?? 'never'])),
  });
}
