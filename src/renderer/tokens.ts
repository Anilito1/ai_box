// "Where the tokens went": the ranking of a period by kind of action, the costliest actions of a kind, and what the
// user's own figures say could be changed. Figures come from the token index (main/tokens); nothing here calls a model.

import { modelName } from '../shared/costs';
import {
  amountTokens,
  FIXED_CATEGORIES,
  NO_FILTERS,
  TOKEN_PERIODS,
  type Amount,
  type Category,
  type CategoryLine,
  type Choice,
  type TokenAction,
  type TokenAdvice,
  type TokenDetail,
  type TokenFilters,
  type TokenProgress,
  type TokenReport,
  pacer,
} from '../shared/tokens';
import type { HubApi } from '../shared/types';
import { errorNote, h, icon, ICONS, mark, setHidden, setText } from './dom';
import { LANG, t, tn } from './i18n';
import { notePress } from './track';

type Key = Parameters<typeof t>[0];

/** The screen reads the index again at most this often while it grows. */
const RELOAD_MS = 2_500;

const compact = new Intl.NumberFormat(LANG, { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat(LANG);
const percentFormat = new Intl.NumberFormat(LANG, { style: 'percent', maximumFractionDigits: 1 });
const percent = (share: number) => (share > 0 && share < 0.001 ? `< ${percentFormat.format(0.001)}` : percentFormat.format(share));
const when = (at: number) => new Date(at).toLocaleString(LANG, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A line's part of the whole: of the weighted value, or of the raw tokens when no model has a price. */
const shareOf = (a: Amount, total: Amount) => (total.units > 0 ? a.units / total.units : amountTokens(a) / Math.max(1, amountTokens(total)));
const rereadShareOf = (a: Amount, total: Amount) => (total.units > 0 ? a.rereadUnits / total.units : a.reread / Math.max(1, amountTokens(total)));

export function categoryName(category: Category): string {
  if (category.startsWith('mcp:')) return t('tok.cat.mcp', { server: category.slice(4) });
  return t(`tok.cat.${category}` as Key);
}

/** The parts the index names itself; anything else is a tool's own name, shown as it is. */
const DETAILS = new Set([
  'text', 'thinking', 'output', 'prompt', 'tools', 'setup', 'definitions', 'instructions', 'listing', 'skills', 'hooks', 'reminders',
  'message', 'file', 'image', 'summary', 'call', 'calls', 'files', 'agents', 'expired', 'model', 'rewritten', 'injected', 'history',
  'internal', 'other', 'read', 'changed', 'screenshot', 'keepAlive', 'run',
]);
function detailName(detail: string, category: Category): string {
  // Kept together, the sub-agents' parts are the categories of what they did.
  if (category === 'agents' && (detail.startsWith('mcp:') || (FIXED_CATEGORIES as readonly string[]).includes(detail))) return categoryName(detail as Category);
  return DETAILS.has(detail) ? t(`tok.detail.${detail}` as Key) : detail;
}

let view: TokensView | null = null;

export function openTokens(hub: HubApi, opener: HTMLElement | null = null): void {
  view ??= new TokensView(hub);
  view.open(opener);
}

function stored(): Partial<TokenFilters> {
  try {
    const raw = JSON.parse(localStorage.getItem('tokenView') ?? '{}') as Partial<TokenFilters>;
    return { period: TOKEN_PERIODS.find((p) => p === raw.period) ?? NO_FILTERS.period, splitAgents: raw.splitAgents === true };
  } catch {
    return {};
  }
}

type Select = 'provider' | 'conversation' | 'role' | 'topic' | 'model';

class TokensView {
  private readonly root = h('div', 'tok-overlay');
  private readonly card = h('div', 'tok-card');
  private readonly periodSeg = h('div', 'segmented tok-periods');
  private readonly filterRow = h('div', 'tok-filters');
  private readonly selects = new Map<Select, HTMLSelectElement>();
  private readonly splitBox = h('input');
  private readonly progressRow = h('div', 'tok-progress');
  private readonly progressText = h('span');
  private readonly progressBar = h('span', 'tok-progress-fill');
  private readonly main = h('div', 'tok-main');
  private readonly aside = h('aside', 'tok-aside');
  private readonly body = h('div', 'tok-body');
  private filters: TokenFilters = { ...NO_FILTERS, ...stored() };
  private report: TokenReport | null = null;
  /** The category open, null for the ranking. */
  private category: Category | null = null;
  private detail: TokenDetail | null = null;
  private progress: TokenProgress | null = null;
  private error = '';
  private request = 0;
  private seenBytes = 0;
  private wasReading = false;
  private readonly pace = pacer(() => this.load(), RELOAD_MS);
  private stopProgress: (() => void) | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor(private readonly hub: HubApi) {
    this.root.dataset.view = 'tokens';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.card.setAttribute('aria-labelledby', 'tok-title');

    const head = h('header', 'tok-head');
    const title = h('h2', 'tok-title', t('tok.title'));
    title.id = 'tok-title';
    this.periodSeg.setAttribute('role', 'radiogroup');
    this.periodSeg.setAttribute('aria-label', t('cost.period'));
    for (const p of TOKEN_PERIODS) {
      const b = mark(h('button', 'seg', t(`tok.period.${p}`)), 'tokens.period');
      b.dataset.period = p;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => this.change({ period: p }));
      this.periodSeg.append(b);
    }
    this.periodSeg.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = TOKEN_PERIODS[(TOKEN_PERIODS.indexOf(this.filters.period) + step + TOKEN_PERIODS.length) % TOKEN_PERIODS.length];
      if (e.target instanceof Element) notePress(e, e.target);
      this.change({ period: next });
      this.periodSeg.querySelector<HTMLElement>('.seg.active')?.focus();
    });
    const shut = h('button', 'icon-btn tok-close');
    shut.title = t('tok.close');
    shut.setAttribute('aria-label', t('tok.close'));
    shut.append(icon(ICONS.remove));
    shut.addEventListener('click', () => this.close());
    head.append(title, this.periodSeg, shut);

    for (const key of ['provider', 'conversation', 'role', 'topic', 'model'] as const) {
      const select = h('select', 'setup-select tok-select');
      select.setAttribute('aria-label', t(`tok.filter.${key}`));
      select.addEventListener('change', () => this.pick(key, select.value));
      // Its options are kept still while it is in use; a reading that came meanwhile is applied on leaving.
      select.addEventListener('blur', () => this.renderFilters());
      this.selects.set(key, select);
      this.filterRow.append(select);
    }
    const split = h('label', 'tok-split');
    this.splitBox.type = 'checkbox';
    this.splitBox.addEventListener('change', () => this.change({ splitAgents: this.splitBox.checked }));
    split.title = t('tok.splitHint');
    split.append(this.splitBox, h('span', '', t('tok.split')));
    this.filterRow.append(split);

    const track = h('span', 'tok-progress-track');
    track.append(this.progressBar);
    this.progressRow.setAttribute('role', 'status');
    this.progressRow.append(this.progressText, track);
    this.progressRow.hidden = true;

    this.body.append(this.main, this.aside);
    this.card.append(head, this.filterRow, this.progressRow, this.body);
    this.root.append(this.card);
    this.root.addEventListener('mousedown', (e) => e.target === this.root && this.close());
  }

  open(opener: HTMLElement | null): void {
    if (this.root.isConnected && !this.root.classList.contains('closing')) return;
    this.returnFocus = opener ?? (document.activeElement as HTMLElement | null);
    this.root.classList.remove('closing');
    document.body.append(this.root);
    document.addEventListener('keydown', this.onKey, true);
    this.stopProgress = this.hub.onTokenProgress((p) => this.progressed(p));
    this.category = null;
    this.detail = null;
    this.render();
    this.periodSeg.querySelector<HTMLElement>('.seg.active')?.focus();
    void this.pace.ask();
  }

  private close(): void {
    this.request++;
    this.pace.stop();
    this.stopProgress?.();
    this.stopProgress = null;
    document.removeEventListener('keydown', this.onKey, true);
    this.root.classList.add('closing');
    window.setTimeout(() => this.root.classList.contains('closing') && this.root.remove(), 200);
    if (this.returnFocus?.isConnected) this.returnFocus.focus();
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.category) this.show(null);
      else this.close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...this.card.querySelectorAll<HTMLElement>('button, select, input, summary')].filter((el) => el.offsetParent && el.tabIndex >= 0);
    if (!items.length) return;
    const [first, last] = [items[0], items[items.length - 1]];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || !this.card.contains(at) : at === last || !this.card.contains(at)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };

  private change(part: Partial<TokenFilters>): void {
    this.filters = { ...this.filters, ...part };
    try {
      localStorage.setItem('tokenView', JSON.stringify({ period: this.filters.period, splitAgents: this.filters.splitAgents }));
    } catch {
      // Not kept: the default next time.
    }
    this.body.classList.add('stale');
    this.renderHead();
    void this.pace.ask();
  }

  /** The "who" list holds roles and names: a name is its value behind "name:". */
  private pick(key: Select, value: string): void {
    if (key !== 'role') return this.change({ [key]: value });
    const name = value.startsWith('name:') ? value.slice(5) : '';
    this.change({ name, role: name ? '' : (value as TokenFilters['role']) });
  }

  private show(category: Category | null): void {
    const from = this.category;
    this.category = category;
    this.detail = null;
    this.render();
    this.body.scrollTop = 0;
    this.main.scrollTop = 0;
    const back = category ? this.main.querySelector<HTMLElement>('.tok-back') : this.main.querySelector<HTMLElement>(`[data-key="cat:${CSS.escape(from ?? '')}"]`);
    back?.focus();
    if (category) void this.pace.ask();
  }

  private progressed(p: TokenProgress): void {
    this.progress = p;
    this.renderProgress();
    const reading = p.done < p.total;
    if (p.bytesDone < this.seenBytes) this.seenBytes = 0;
    const grew = p.bytesDone > this.seenBytes;
    const finished = this.wasReading && !reading;
    this.wasReading = reading;
    if (!grew && !finished) return;
    this.seenBytes = p.bytesDone;
    this.pace.more();
  }

  private async load(): Promise<void> {
    const request = ++this.request;
    const category = this.category;
    try {
      const state = await this.hub.tokenReport(this.filters);
      if (request !== this.request) return;
      const detail = category ? await this.hub.tokenDetail(this.filters, category) : null;
      if (request !== this.request) return;
      this.report = state.report;
      this.detail = detail;
      this.progress ??= state.progress;
      this.error = '';
    } catch (err) {
      if (request !== this.request) return;
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.body.classList.remove('stale');
    this.render();
  }

  private render(): void {
    this.renderHead();
    this.renderFilters();
    this.renderProgress();
    const focused = document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    const open = [...this.body.querySelectorAll('details[open]')].map((d) => (d as HTMLElement).dataset.key);
    const scroll = [this.body.scrollTop, this.main.scrollTop, this.aside.scrollTop];
    this.renderMain();
    this.renderAside();
    for (const d of this.body.querySelectorAll<HTMLDetailsElement>('details')) if (open.includes(d.dataset.key)) d.open = true;
    [this.body.scrollTop, this.main.scrollTop, this.aside.scrollTop] = scroll;
    if (focused) this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  private renderHead(): void {
    for (const b of this.periodSeg.querySelectorAll<HTMLElement>('.seg')) {
      const on = b.dataset.period === this.filters.period;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    this.splitBox.checked = this.filters.splitAgents;
  }

  private renderFilters(): void {
    const r = this.report;
    const f = this.filters;
    const fill = (key: Select, all: string, options: [string, string][], value: string) => {
      const select = this.selects.get(key)!;
      if (select === document.activeElement && select.options.length) return;
      // What is picked stays listed when the period no longer holds it.
      if (value && !options.some(([id]) => id === value)) options = [...options, [value, value.replace(/^name:/, '')]];
      select.replaceChildren(new Option(all, ''), ...options.map(([id, label]) => new Option(label, id)));
      select.value = value;
      select.classList.toggle('set', value !== '');
      // A list with a single entry filters nothing.
      select.hidden = !value && options.length < 2;
    };
    const labels = (list: Choice[] | undefined, label: (c: Choice) => string): [string, string][] => (list ?? []).map((c) => [c.id, label(c)]);
    fill('provider', t('tok.all.provider'), labels(r?.providers, (c) => (c.id === 'other' ? t('tok.provider.other') : PROVIDERS[c.id] ?? c.id)), f.provider);
    fill('conversation', t('tok.all.conversation'), labels(r?.conversations, (c) => (c.at ? `${c.label || t('tok.unnamed')} · ${when(c.at)}` : c.label || t('tok.unnamed'))), f.conversation);
    const who: [string, string][] = [
      ['master', t('tok.role.master')],
      ['worker', t('tok.role.worker')],
      ['outside', t('tok.role.outside')],
      ...(r?.names ?? []).map((c): [string, string] => [`name:${c.id}`, c.label]),
    ];
    fill('role', t('tok.all.role'), r?.names.length ? who : [], f.name ? `name:${f.name}` : f.role);
    fill('topic', t('tok.all.topic'), labels(r?.topics, (c) => c.label), f.topic);
    fill('model', t('tok.all.model'), labels(r?.models, (c) => modelName(c.id)), f.model);
  }

  private renderProgress(): void {
    const p = this.progress;
    const reading = !!p && p.done < p.total && p.bytesTotal > 0;
    // A few new lines of the running sessions are not worth a bar.
    setHidden(this.progressRow, !reading || p!.bytesTotal < 20_000_000);
    if (!reading) return;
    setText(this.progressText, t('tok.reading', { done: whole.format(p!.done), total: whole.format(p!.total) }));
    this.progressBar.style.width = `${(100 * p!.bytesDone) / p!.bytesTotal}%`;
  }

  private renderMain(): void {
    const r = this.report;
    if (this.error && !r) {
      const retry = h('button', 'btn', t('tok.retry'));
      retry.addEventListener('click', () => {
        this.error = '';
        this.render();
        void this.pace.ask();
      });
      return this.main.replaceChildren(errorNote('tok-state', t('tok.failed'), this.error), retry);
    }
    if (!r) {
      const skeleton = h('div', 'tok-skeleton');
      for (let i = 0; i < 6; i++) skeleton.append(h('span'));
      return this.main.replaceChildren(h('div', 'tok-state', t('tok.loading')), skeleton);
    }
    if (!amountTokens(r.total)) {
      const reading = !!this.progress && this.progress.done < this.progress.total;
      const empty = h('div', 'tok-state', t(reading ? 'tok.loading' : 'tok.empty'));
      this.main.replaceChildren(empty);
      if (this.filters.period !== 'all' && !reading) {
        const all = h('button', 'btn', t('tok.seeAll'));
        all.addEventListener('click', () => this.change({ period: 'all' }));
        this.main.append(all);
      }
      return;
    }
    this.main.replaceChildren(this.summary(r), ...(this.category ? this.detailView(r, this.category) : [this.ranking(r)]));
    if (this.error) this.main.prepend(errorNote('tok-state', t('tok.failed'), this.error));
  }

  private summary(r: TokenReport): HTMLElement {
    const box = h('div', 'tok-summary');
    const total = h('div', 'tok-total');
    const value = h('span', 'tok-total-value', compact.format(amountTokens(r.total)));
    value.title = whole.format(amountTokens(r.total));
    total.append(value, h('span', 'tok-total-unit', t('tok.tokensMeasured')));
    const tokens = amountTokens(r.total);
    const kinds = (['input', 'write', 'read', 'output'] as const).map((k) => `${t(`tok.kind.${k}`)} ${compact.format(r.total[k])} (${percent(r.total[k] / tokens)})`);
    box.append(total, h('div', 'tok-kinds', kinds.join(' · ')));
    const { period, provider } = this.filters;
    if (r.window) box.append(h('div', 'tok-window', t('tok.window', { used: percent(r.window.used / 100), reset: when(r.window.resetsAt) })));
    // Without the plan's reset time the window is only the last hours or days: say so.
    else if ((period === 'window5h' || period === 'week') && (!provider || provider === 'anthropic')) box.append(h('div', 'tok-window', t(`tok.rolling.${period}`)));
    return box;
  }

  private ranking(r: TokenReport): HTMLElement {
    const box = h('section', 'tok-section');
    const head = h('div', 'tok-section-head');
    const legend = h('div', 'tok-legend');
    for (const [cls, key] of [['direct', 'tok.direct'], ['reread', 'tok.reread']] as const) {
      const item = h('span', 'tok-legend-item');
      item.append(h('i', `tok-swatch ${cls}`), h('span', '', t(key)));
      legend.append(item);
    }
    head.append(h('h3', '', t('tok.ranking')), legend);
    const columns = h('div', 'tok-row tok-columns');
    columns.append(h('span'), h('span'), h('span', 'num', t('tok.col.direct')), h('span', 'num', t('tok.col.reread')), h('span', 'num', t('tok.col.share')), h('span', 'num', t('tok.col.tokens')));
    const list = h('ul', 'tok-list');
    const max = Math.max(...r.categories.map((c) => shareOf(c, r.total)), 0.0001);
    for (const line of r.categories) list.append(this.rankingRow(line, r.total, max));
    box.append(head, columns, list);
    return box;
  }

  private rankingRow(line: CategoryLine, total: Amount, max: number): HTMLElement {
    const item = h('li');
    const row = mark(h('button', line.category === 'unknown' ? 'tok-row tok-pick unknown' : 'tok-row tok-pick'), 'tokens.category');
    row.dataset.key = `cat:${line.category}`;
    row.append(...this.cells(categoryName(line.category), line, total, max));
    row.addEventListener('click', () => this.show(line.category));
    item.append(row);
    return item;
  }

  /** Name, bar, first time, read again, share and raw tokens: the columns of the ranking and of a category's parts. */
  private cells(name: string, amount: Amount, total: Amount, max: number): HTMLElement[] {
    const share = shareOf(amount, total);
    const reread = rereadShareOf(amount, total);
    const bar = h('span', 'tok-bar');
    for (const [cls, width] of [['direct', share - reread], ['reread', reread]] as const) {
      const part = h('i', cls);
      part.style.width = `${(100 * Math.max(0, width)) / max}%`;
      if (width > 0) bar.append(part);
    }
    const label = h('span', 'tok-name', name);
    label.title = name;
    const tokens = h('span', 'num tok-soft', compact.format(amountTokens(amount)));
    tokens.title = (['input', 'write', 'read', 'output'] as const).map((k) => `${t(`tok.kind.${k}`)} : ${whole.format(Math.round(amount[k]))}`).join('\n');
    return [label, bar, h('span', 'num tok-soft', percent(Math.max(0, share - reread))), h('span', 'num tok-soft', percent(reread)), h('span', 'num tok-share', percent(share)), tokens];
  }

  private detailView(r: TokenReport, category: Category): HTMLElement[] {
    const head = h('div', 'tok-section-head');
    const back = h('button', 'btn small tok-back', t('tok.back'));
    back.dataset.key = 'back';
    back.addEventListener('click', () => this.show(null));
    const line = r.categories.find((c) => c.category === category);
    head.append(back, h('h3', '', categoryName(category)), h('span', 'tok-head-share', line ? percent(shareOf(line, r.total)) : percent(0)));
    const note = h('p', 'tok-note', t(NOTED.has(category) ? (`tok.about.${category}` as Key) : 'tok.about.tool'));
    const d = this.detail;
    if (!d) return [head, note, h('div', 'tok-state', t('tok.loading'))];

    const parts = h('section', 'tok-section');
    const list = h('ul', 'tok-list');
    const max = Math.max(...d.parts.map((p) => shareOf(p, r.total)), 0.0001);
    for (const p of d.parts.slice(0, 12)) {
      const item = h('li', 'tok-row');
      item.append(...this.cells(detailName(p.detail, category), p, r.total, max));
      list.append(item);
    }
    parts.append(h('h4', '', t('tok.parts')), list);

    const out = [head, note, parts];
    if (d.actions.length) {
      const actions = h('section', 'tok-section');
      const table = h('table', 'tok-table');
      const top = h('tr');
      for (const [key, cls] of [['tok.col.action', ''], ['tok.col.when', ''], ['tok.col.conversation', ''], ['tok.col.brought', 'num'], ['tok.col.readAgain', 'num'], ['tok.col.share', 'num']] as const) {
        const th = h('th', cls, t(key));
        th.scope = 'col';
        top.append(th);
      }
      const thead = h('thead');
      thead.append(top);
      const tbody = h('tbody');
      for (const [i, a] of d.actions.entries()) tbody.append(this.actionRow(a, i, r.total, category));
      table.append(thead, tbody);
      actions.append(h('h4', '', t('tok.actions')), table);
      out.push(actions);
    }
    return out;
  }

  private actionRow(a: TokenAction, i: number, total: Amount, category: Category): HTMLTableRowElement {
    const row = h('tr');
    const what = h('td', 'tok-what');
    const name = detailName(a.detail, category);
    // A message's label is its length in characters.
    const label = a.detail === 'message' && /^\d+$/.test(a.label) ? t('tok.chars', { n: whole.format(Number(a.label)) }) : a.label === 'screenshot' ? t('tok.detail.screenshot') : a.label;
    what.append(h('span', 'tok-what-name', name));
    if (label) what.append(h('span', 'tok-what-label', label));
    what.title = [name, label, modelName(a.model)].filter(Boolean).join(' · ');
    const who = h('td', 'tok-who');
    const conversation = h('button', 'tok-link', a.name || t('tok.unnamed'));
    conversation.dataset.key = `who:${i}`;
    conversation.title = t('tok.onlyThis');
    conversation.addEventListener('click', () => this.change({ conversation: a.conversation }));
    who.append(conversation);
    if (a.agent && category !== 'agents') who.append(h('span', 'tok-what-label', t('tok.inAgent', { agent: a.agent })));
    row.append(
      what,
      h('td', 'tok-when', when(a.at)),
      who,
      h('td', 'num', compact.format(Math.round(a.input))),
      h('td', 'num', compact.format(Math.round(a.read))),
      h('td', 'num tok-share', percent(shareOf(a, total))),
    );
    return row;
  }

  private renderAside(): void {
    const r = this.report;
    if (!r || !amountTokens(r.total)) return this.aside.replaceChildren();
    const advice = h('section', 'tok-section');
    advice.append(h('h3', '', t('tok.advice')));
    if (!r.advice.length) advice.append(h('p', 'tok-note', t('tok.noAdvice')));
    for (const a of r.advice) advice.append(this.adviceCard(a, r.total));

    const method = h('details', 'tok-method');
    method.dataset.key = 'method';
    const summary = h('summary', '', t('tok.method'));
    summary.dataset.key = 'method-summary';
    method.append(summary, ...(['tok.method.measured', 'tok.method.split', 'tok.method.weighted', 'tok.method.limit', 'tok.method.other'] as const).map((key) => h('p', '', t(key))));

    const notes = h('div', 'tok-notes');
    if (r.unpriced > 0) notes.append(h('p', 'tok-note', t('tok.unpriced', { n: compact.format(r.unpriced) })));
    if (r.unmeasuredCalls > 0) notes.append(h('p', 'tok-note', tn('tok.unmeasured', r.unmeasuredCalls, { n: whole.format(r.unmeasuredCalls) })));
    this.aside.replaceChildren(advice, method, notes);
  }

  private adviceCard(a: TokenAdvice, total: Amount): HTMLElement {
    const box = h('div', 'tok-advice');
    const d = a.data;
    const n = (key: string) => compact.format(Number(d[key] ?? 0));
    const pct = (key: string) => percent(Number(d[key] ?? 0) / 100);
    const params: Record<string, string> =
      a.kind === 'longContext'
        ? { percent: pct('percent'), tokens: n('tokens') }
        : a.kind === 'cache'
          ? { percent: pct('percent'), tokens: n('tokens') }
          : a.kind === 'screenshots'
            ? { count: n('count'), shot: n('shot'), text: n('text') }
            : a.kind === 'unusedMcp'
              ? { server: String(d.server), tokens: n('tokens') }
              : a.kind === 'model'
                ? { from: modelName(String(d.from)), to: modelName(String(d.to)), percent: pct('percent') }
                : { count: n('count'), tool: String(d.tool), label: String(d.label), name: String(d.name) || t('tok.unnamed') };
    const kind = a.kind === 'model' && d.agents ? 'agentModel' : a.kind;
    box.append(
      h('h4', '', t(`tok.advice.${kind}.title` as Key)),
      h('p', '', t(`tok.advice.${kind}.text` as Key, params)),
      h('p', 'tok-gain', t('tok.gain', { percent: percent(total.units > 0 ? a.gain / total.units : 0) })),
    );
    return box;
  }
}

const PROVIDERS: Record<string, string> = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini', deepseek: 'DeepSeek', alibaba: 'Qwen' };

/** The categories that have their own explanation; the others are what a tool brought in and what reading it again took. */
const NOTED = new Set<Category>(['answer', 'system', 'user', 'compaction', 'cache', 'unknown', 'agents', 'keepalive', 'websearch', 'webfetch']);
