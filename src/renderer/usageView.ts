// Settings › Usage: what is used in the app and what never is, from the counts kept on this computer (track.ts counts,
// main/uiUsage.ts keeps them, docs/usage-locale.md describes them).

import { EXPORT_FORMATS, hardlyUsed, PERIODS, summarize, type Period, type UsageReport, type UsageSummary } from '../shared/uiUsage';
import type { HubApi } from '../shared/types';
import { errorNote, h, mark } from './dom';
import { LANG, t, tn } from './i18n';
import { reportUsage } from './track';
import { useName, viewName, zoneName } from './usageNames';

/** Lines a ranking shows before "show all". */
const TOP = 8;
/** Kept while the window lives: the settings are drawn again at each save. */
let period: Period = 30;

/** "2027-01-31" at noon: the same local day whatever the clock change. */
const dateOf = (day: string) => new Date(`${day}T12:00:00`);
const dayName = (day: string, long = false) => dateOf(day).toLocaleDateString(LANG, { ...(long ? { weekday: 'long' as const } : {}), day: 'numeric', month: long ? 'long' : 'short' });

function timeText(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return ms > 0 ? t('usage.underMinute') : '0 min';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

/** Actions per day, one bar each; its tooltip reads a day. */
function chart(s: UsageSummary): HTMLElement {
  const max = Math.max(...s.days.map((d) => d.uses));
  const box = h('div', 'usage-chart');
  const bars = h('div', 'usage-bars');
  for (const d of s.days) {
    const col = h('div', 'usage-day');
    const text = t('usage.dayTip', { day: dayName(d.day, true), actions: tn('usage.actions', d.uses), time: timeText(d.ms) });
    col.title = text;
    col.setAttribute('role', 'img');
    col.setAttribute('aria-label', text);
    const bar = h('div', 'usage-bar');
    bar.style.height = `${(d.uses / max) * 100}%`;
    if (d.uses) col.append(bar);
    bars.append(col);
  }
  const axis = h('div', 'usage-axis');
  axis.append(h('span', '', dayName(s.days[0].day)), h('span', '', t('usage.max', { n: max })), h('span', '', t('usage.today')));
  box.append(bars, axis);
  return box;
}

interface Line {
  zone: string;
  name: string;
  value: string;
  share: number;
}
function ranking(title: string, lines: Line[], all: boolean, showAll: () => void): HTMLElement {
  const part = h('div', 'setup-field usage-part');
  part.append(h('div', 'setup-label', title));
  if (!lines.length) part.append(h('div', 'setup-hint', t('usage.nothingYet')));
  const list = h('ul', 'usage-rank');
  for (const line of all ? lines : lines.slice(0, TOP)) {
    const row = h('li', 'usage-row');
    const name = h('span', 'usage-name', line.name);
    if (line.zone) name.prepend(h('span', 'usage-zone', line.zone));
    const share = h('span', 'usage-share');
    share.style.setProperty('--share', String(line.share));
    row.append(name, h('span', 'usage-value', line.value), share);
    list.append(row);
  }
  part.append(list);
  if (!all && lines.length > TOP) {
    const more = mark(h('button', 'btn ghost small', t('usage.showAll', { n: lines.length })), 'settings.usage-more');
    more.addEventListener('click', showAll);
    part.append(more);
  }
  return part;
}

/** The sections, then the controls of each zone: never used in full ink, the rare ones with their count. */
function unused(s: UsageSummary, report: UsageReport): HTMLElement {
  const part = h('div', 'setup-field usage-part');
  part.append(h('div', 'setup-label', t('usage.unused')), h('div', 'setup-hint', t('usage.unused.hint')));
  const groups = new Map<string, HTMLElement[]>();
  for (const { kind, id, n } of hardlyUsed(s)) {
    const group = kind === 'view' ? t('usage.sections') : zoneName(id);
    const last = report.last[kind === 'view' ? 'views' : 'uses'][id];
    const item = h('li', n ? 'usage-item' : 'usage-item never', kind === 'view' ? viewName(id) : useName(id));
    if (n) item.append(h('span', 'usage-times', `×${n}`));
    item.title = last ? t('usage.lastOn', { day: dayName(last, true) }) : t('usage.never');
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  if (!groups.size) part.append(h('div', 'setup-hint', t('usage.allUsed')));
  const list = h('dl', 'usage-unused');
  for (const [name, items] of groups) {
    const names = h('ul', 'usage-items');
    names.append(...items);
    const dd = h('dd');
    dd.append(names);
    list.append(h('dt', '', name), dd);
  }
  part.append(list);
  return part;
}

/** Everything under the section's title; it reads the counts and draws itself again. `toggle` is the setting's own switch. */
export function usageSection(hub: HubApi, toggle: HTMLElement): HTMLElement {
  const root = h('div', 'usage');
  const body = h('div');
  root.append(toggle, body);
  let report: UsageReport | null = null;
  let note: HTMLElement | null = null;
  let confirming = false;
  let busy = false;
  const all = { views: false, uses: false };

  const button = (label: string, cls: string, run: () => void) => {
    const b = h('button', cls, label);
    b.disabled = busy;
    b.addEventListener('click', run);
    return b;
  };
  /** One request at a time, its failure said under the buttons. */
  const ask = async (run: () => Promise<HTMLElement | null>) => {
    busy = true;
    draw();
    try {
      note = await run();
    } catch (err) {
      note = errorNote('setup-note', t('usage.failed'), err instanceof Error ? err.message : String(err));
    }
    busy = false;
    draw();
  };
  const read = async () => {
    // After the watch of the sections (track.ts) has seen this one open.
    await Promise.resolve();
    reportUsage();
    report = await hub.usageReport();
  };

  function data(r: UsageReport): HTMLElement {
    const part = h('div', 'setup-field');
    part.append(h('div', 'setup-label', t('usage.data')), h('div', 'setup-hint usage-path', r.dir));
    const row = h('div', 'setup-row');
    const open = mark(button(t('usage.openFolder'), 'btn small', () => hub.usageOpenFolder()), 'settings.usage-folder');
    row.append(open);
    for (const format of EXPORT_FORMATS) {
      const save = button(t('usage.export', { format: format.toUpperCase() }), 'btn small', () =>
        void ask(async () => {
          reportUsage();
          const done = await hub.usageExport(format);
          if (!done.ok) return errorNote('setup-note', t('usage.failed'), done.error);
          return done.path ? h('div', 'setup-note ok', t('usage.exported', { path: done.path })) : null;
        }),
      );
      row.append(mark(save, 'settings.usage-export'));
    }
    row.append(button(t('usage.clear'), 'btn ghost small', () => {
      confirming = true;
      note = null;
      draw();
    }));
    // Nothing on disk yet: nothing to open, export nor erase.
    if (!r.since) for (const b of row.querySelectorAll('button')) b.disabled = true;
    part.append(row);
    if (confirming) {
      const box = h('div', 'setup-confirm');
      const choices = h('div', 'setup-row');
      const clear = button(t('usage.clearYes'), 'btn danger', () =>
        void ask(async () => {
          confirming = false;
          // What the page holds goes too.
          reportUsage();
          const done = await hub.usageClear();
          report = await hub.usageReport();
          return done.ok ? h('div', 'setup-note ok', t('usage.cleared')) : errorNote('setup-note', t('usage.failed'), done.error);
        }),
      );
      choices.append(mark(clear, 'settings.usage-clear'), button(t('setup.cancel'), 'btn ghost', () => {
        confirming = false;
        draw();
      }));
      box.append(h('p', '', t('usage.clearAsk')), choices);
      part.append(box);
    }
    if (note) part.append(note);
    return part;
  }

  function draw(): void {
    if (!report) return body.replaceChildren(...(note ? [note] : []));
    const r = report;
    const parts: HTMLElement[] = [data(r)];
    if (!r.since) parts.push(h('p', 'setup-hint', t(r.on ? 'usage.none' : 'usage.noneOff')));
    else {
      const s = summarize(r, period, Date.now());
      const seg = h('div', 'segmented setup-seg usage-periods');
      for (const p of PERIODS) {
        const b = mark(h('button', p === period ? 'seg active' : 'seg', t('usage.period', { n: p })), 'settings.usage-period');
        b.setAttribute('aria-pressed', String(p === period));
        b.addEventListener('click', () => {
          period = p;
          draw();
        });
        seg.append(b);
      }
      const total = s.days.reduce((n, d) => n + d.uses, 0);
      const time = s.days.reduce((n, d) => n + d.ms, 0);
      const days = h('div', 'setup-field usage-part');
      days.append(h('div', 'setup-label', t('usage.perDay')), h('div', 'setup-hint', t('usage.totals', { actions: tn('usage.actions', total), time: timeText(time) })), chart(s));
      // A count that has just begun says little about what is never used.
      if (r.since > s.days[0].day) days.append(h('div', 'setup-hint', t('usage.since', { day: dayName(r.since, true) })));
      const views = s.views.filter((v) => v.opens || v.ms);
      const uses = s.uses.filter((u) => u.n);
      const most = { ms: Math.max(1, ...views.map((v) => v.ms)), n: uses[0]?.n ?? 1 };
      parts.push(
        seg,
        days,
        unused(s, r),
        ranking(t('usage.views'), views.map((v) => ({ zone: '', name: viewName(v.id), value: `${timeText(v.ms)} · ${tn('usage.opens', v.opens)}`, share: v.ms / most.ms })), all.views, () => {
          all.views = true;
          draw();
        }),
        ranking(t('usage.uses'), uses.map((u) => ({ zone: zoneName(u.id), name: useName(u.id), value: String(u.n), share: u.n / most.n })), all.uses, () => {
          all.uses = true;
          draw();
        }),
      );
    }
    body.replaceChildren(...parts);
  }

  void ask(async () => {
    await read();
    return null;
  });
  return root;
}
