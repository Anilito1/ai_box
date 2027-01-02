import { GB, gaugeTone, isLocalUrl, type MachineView, type ServiceView } from '../shared/services';
import type { HubApi, ServiceDetail } from '../shared/types';
import { ago, h, mark } from './dom';
import { LANG, t, type Key } from './i18n';
import { MachineGraph } from './machineGraph';

// The Services panel: the machine's gauges (CPU, RAM, and per NVIDIA card its VRAM and load) and its curves, then the background
// processes the hub holds for the sessions (servers, long and heavy jobs), each with its link, its stop and its log.
// The figures come from the main process only while the panel is open; the list comes with the hub's snapshot.

/** How often the log shown is read again. */
const LOG_EVERY_MS = 2_000;

const num = (v: number) => v.toLocaleString(LANG, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const gbOf = (bytes: number) => num(bytes / GB);
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

/** The open link of a service: only a local one is clickable. */
export function serviceLink(v: ServiceView, onOpen: (url: string) => void): HTMLAnchorElement | null {
  if (!v.url || !isLocalUrl(v.url)) return null;
  const a = h('a', 'svc-link', v.url.replace(/^https?:\/\//, '').replace(/\/$/, ''));
  a.href = v.url;
  a.addEventListener('click', (e) => {
    e.preventDefault();
    onOpen(v.url as string);
  });
  return a;
}

/** One line on where a service stands: queued and why, running since when (a server: until when), or how it ended.
 * `brief`: of a running server, its end alone. */
export function serviceState(v: ServiceView, now = Date.now(), brief = false): string {
  if (v.state === 'queued' && v.waiting) {
    const { why, detail } = v.waiting;
    return t('svc.queued', { why: t(`svc.wait.${why}` as Key, { detail: why === 'ram' || why === 'vram' ? num(Number(detail)) : detail }) });
  }
  if (v.state === 'ended' && v.end) {
    const why = v.end.why === 'exited' ? t('svc.end.exited', { code: v.end.code ?? '?' }) : t(`svc.end.${v.end.why}` as Key);
    return `${why} · ${ago(v.end.at)}`;
  }
  const since = v.startedAt === null ? '' : t('svc.since', { min: minutes(now - v.startedAt) });
  if (v.kind === 'job') return since;
  const until = v.endsAt === null ? t('svc.noEnd') : t('svc.until', { time: new Date(v.endsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
  return brief ? until : `${since} · ${until}`;
}

export function serviceOwner(v: ServiceView): string {
  return v.ownerClosed ? t('svc.ownerClosed', { owner: v.owner }) : v.owner;
}

const remoteError = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** What a row's button asks the hub; refused, the button works again and the reason shows under the row. */
function ask(b: HTMLButtonElement, run: () => Promise<void>): void {
  b.disabled = true;
  const row = b.closest('.svc-row, .serve-row');
  if (row?.nextElementSibling?.matches('.svc-error')) row.nextElementSibling.remove();
  void run().catch((err: unknown) => {
    b.disabled = false;
    // The list was built again meanwhile: what it shows now is newer than this answer.
    if (!row?.isConnected) return;
    const why = h('div', 'svc-error', remoteError(err));
    why.setAttribute('role', 'alert');
    row.after(why);
  });
}

/** Stops a running service, or takes a queued one out of the queue. */
export function stopButton(v: ServiceView, hub: HubApi, cls = 'btn ghost small'): HTMLButtonElement {
  const queued = v.state === 'queued';
  const b = mark(h('button', cls, t(queued ? 'svc.cancel' : 'svc.stop')), 'services.stop');
  b.type = 'button';
  b.dataset.key = `stop:${v.id}`;
  b.setAttribute('aria-label', t(queued ? 'svc.cancel.label' : 'svc.stop.label', { name: v.name }));
  b.addEventListener('click', () => ask(b, () => hub.stopService(v.id)));
  return b;
}

/** Starts a queued job at once: the queue makes it wait, it never forbids. */
function nowButton(v: ServiceView, hub: HubApi): HTMLButtonElement {
  const b = mark(h('button', 'btn small', t('svc.now')), 'services.start-now');
  b.type = 'button';
  b.dataset.key = `now:${v.id}`;
  b.title = t('svc.now.title');
  b.setAttribute('aria-label', t('svc.now.label', { name: v.name }));
  b.addEventListener('click', () => ask(b, () => hub.startServiceNow(v.id)));
  return b;
}

export class ServicesView {
  private readonly root = document.getElementById('services') as HTMLDivElement;
  private readonly card = h('div', 'setup-card caps-card services-card');
  private readonly gauges = h('div', 'svc-gauges');
  private readonly graph = new MachineGraph();
  private readonly content = h('div', 'setup-content caps-content svc-content');
  private readonly list = h('div', 'caps-list svc-list');
  private services: ServiceView[] = [];
  private machine: MachineView | null = null;
  /** The service whose log is unfolded. Its block stays the same element while it is: a selection, the focus and the scroll hold. */
  private logOf: string | null = null;
  private readonly logBox = h('div', 'svc-logbox');
  private readonly log = h('pre', 'svc-log');
  private readonly logFacts = h('div', 'svc-logfacts');
  private logTimer = 0;
  private listKey = '';
  private listMinute = 0;
  private returnFocus: HTMLElement | null = null;

  constructor(private readonly hub: HubApi) {
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'services-title');
    this.log.tabIndex = 0;
    this.log.dataset.key = 'log-text';
    this.logBox.append(this.log, this.logFacts);
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.close();
    });
    document.addEventListener('keydown', (e) => {
      if (this.root.hidden) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'Tab') this.trapFocus(e);
    });
    // The page may have been loaded again with the panel open: the hub measures for nobody.
    hub.watchMachine(false);
    hub.onMachine((m) => {
      this.machine = m;
      if (this.isOpen) {
        this.renderGauges();
        this.renderList();
      }
    });
    hub.onMachineHistory((m) => this.graph.add(m, this.isOpen));
    this.build();
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    if (this.root.hidden) this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root.hidden = false;
    this.hub.watchMachine(true);
    this.listKey = '';
    this.renderGauges();
    this.renderList();
    if (this.logOf) this.readLog();
    queueMicrotask(() => this.card.querySelector<HTMLElement>('.svc-close')?.focus());
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.hub.watchMachine(false);
    window.clearTimeout(this.logTimer);
    this.returnFocus?.focus();
    this.returnFocus = null;
  }

  /** The hub's list changed: shown again when the panel is open. */
  update(services: ServiceView[]): void {
    this.services = services;
    if (this.logOf && !services.some((v) => v.id === this.logOf)) this.fold();
    if (this.isOpen) this.renderList();
  }

  private build(): void {
    const body = h('div', 'setup-body');
    const head = h('div', 'caps-head');
    const title = h('h2', 'caps-title', t('svc.title'));
    title.id = 'services-title';
    head.append(title);
    this.content.append(head, this.gauges, this.graph.el, h('p', 'setup-hint svc-hint', t('svc.hint')), this.list);
    const foot = h('div', 'setup-foot');
    const done = h('button', 'btn ghost svc-close', t('svc.close'));
    done.type = 'button';
    done.addEventListener('click', () => this.close());
    foot.append(h('span', 'spacer'), done);
    body.append(this.content, foot);
    this.card.append(body);
    this.root.replaceChildren(this.card);
  }

  private renderGauges(): void {
    const m = this.machine;
    const tile = (label: string, value: string, share: number | null, title = '') => {
      const el = h('div', 'svc-gauge');
      if (title) el.title = title;
      const top = h('div', 'svc-gauge-top');
      top.append(h('span', 'svc-gauge-label', label), h('span', 'svc-gauge-value', value));
      const meter = h('div', 'meter');
      const fill = h('div', `meter-fill${share === null ? '' : ` ${gaugeTone(share)}`}`.trimEnd());
      fill.style.transform = `scaleX(${share === null ? 0 : Math.min(1, Math.max(0, share))})`;
      meter.append(fill);
      el.append(top, meter);
      return el;
    };
    if (!m) {
      this.gauges.replaceChildren(tile(t('svc.cpu'), '…', null), tile(t('svc.ram'), '…', null));
      return;
    }
    const tiles = [
      tile(t('svc.cpu'), m.cpu === null ? '…' : `${Math.round(m.cpu * 100)} %`, m.cpu, t('svc.cores', { n: m.cores })),
      tile(t('svc.ram'), t('svc.gb', { used: gbOf(m.ramUsed), total: gbOf(m.ramTotal) }), m.ramTotal ? m.ramUsed / m.ramTotal : null),
    ];
    if (!m.gpus || m.gpus.length === 0) tiles.push(tile(t('svc.vram'), t('svc.noGpu'), null));
    else
      for (const g of m.gpus) {
        const named = (label: string) => (m.gpus && m.gpus.length > 1 ? `${label} · ${g.name}` : label);
        tiles.push(
          tile(named(t('svc.vram')), t('svc.gb', { used: gbOf(g.vramUsed), total: gbOf(g.vramTotal) }), g.vramTotal ? g.vramUsed / g.vramTotal : null, g.name),
          tile(named(t('svc.gpu')), g.load === null ? '—' : `${Math.round(g.load * 100)} %`, g.load, g.name),
        );
      }
    this.gauges.replaceChildren(...tiles);
  }

  /** Built again only when something shown changed (the minute included); the focused button keeps the focus. */
  private renderList(): void {
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    const key = [this.logOf, ...this.services.map((v) => `${v.id}\t${v.state}\t${v.waiting?.detail ?? ''}\t${v.end?.at ?? ''}\t${v.ownerClosed ?? ''}`)].join('\n');
    // The minutes alone moved: not under a selection being made in the log, which moving its block would lose.
    if (key === this.listKey && (minute === this.listMinute || this.selecting())) return;
    this.listKey = key;
    this.listMinute = minute;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
    const scroll = this.content.scrollTop;
    const [logScroll, logEnd] = [this.log.scrollTop, this.logAtEnd()];
    const active = this.services.filter((v) => v.state !== 'ended');
    const ended = this.services.filter((v) => v.state === 'ended').sort((a, b) => (b.end?.at ?? 0) - (a.end?.at ?? 0));
    const group = (label: string, n: number) => {
      const g = h('div', 'caps-group');
      g.append(h('span', '', label), h('span', 'caps-group-n', String(n)));
      return g;
    };
    const rows: HTMLElement[] = [];
    if (!this.services.length) {
      const e = h('div', 'caps-empty');
      e.append(h('p', '', t('svc.empty')));
      rows.push(e);
    }
    if (active.length) rows.push(group(t('svc.active'), active.length), ...active.map((v) => this.row(v, now)));
    if (ended.length) rows.push(group(t('svc.ended'), ended.length), ...ended.map((v) => this.row(v, now)));
    this.list.replaceChildren(...rows);
    this.content.scrollTop = scroll;
    // Taken out of the page and put back, it is at its top.
    if (this.logOf) this.log.scrollTop = logEnd ? this.log.scrollHeight : logScroll;
    if (focused) this.list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  private row(v: ServiceView, now: number): HTMLElement {
    const row = h('div', `svc-row s-${v.state}`);
    const top = h('div', 'svc-top');
    top.append(h('span', `dot svc-dot ${v.state === 'running' ? 's-busy' : v.state === 'queued' ? 's-starting' : v.end?.why === 'exited' && v.end.code !== 0 ? 's-failed' : 's-exited'}`));
    const name = h('span', 'svc-name', v.name);
    name.title = `${v.command}\n${v.cwd}`;
    top.append(name);
    const badge = (key: Key, vars?: Record<string, string | number>) => h('span', 'svc-badge', t(key, vars));
    const badges = h('span', 'svc-badges');
    badges.append(badge(v.kind === 'server' ? 'svc.badge.server' : 'svc.badge.job'));
    if (v.heavy) badges.append(badge(v.heavy === 'gpu' ? 'svc.badge.gpu' : 'svc.badge.cpu'));
    if (v.long) badges.append(badge('svc.badge.long'));
    if (v.low) badges.append(badge('svc.badge.low'));
    if (v.threads) badges.append(badge('svc.badge.threads', { n: v.threads }));
    if (v.keep) badges.append(badge('svc.badge.keep'));
    top.append(badges, h('span', 'spacer'));
    const link = v.state === 'running' ? serviceLink(v, (url) => this.hub.openExternal(url)) : null;
    if (link) top.append(link);
    const unfolded = this.logOf === v.id;
    const log = mark(h('button', 'btn ghost small', t(unfolded ? 'svc.logHide' : 'svc.log')), 'services.log');
    log.type = 'button';
    log.dataset.key = `log:${v.id}`;
    log.setAttribute('aria-expanded', String(unfolded));
    log.addEventListener('click', () => (unfolded ? this.fold() : this.unfold(v.id)));
    // Nothing is written before it starts.
    if (v.state === 'queued') top.append(nowButton(v, this.hub));
    else top.append(log);
    if (v.state !== 'ended') top.append(stopButton(v, this.hub));
    const sub = h('div', 'svc-sub', [serviceOwner(v), serviceState(v, now), v.cwd].filter(Boolean).join(' · '));
    sub.title = v.cwd;
    row.append(top, sub);
    if (unfolded) row.append(this.logBox);
    return row;
  }

  private logAtEnd(): boolean {
    return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 8;
  }

  /** Text of the log is selected: it is being copied. */
  private selecting(): boolean {
    const sel = document.getSelection();
    return !!sel && !sel.isCollapsed && this.log.isConnected && sel.containsNode(this.log, true);
  }

  /** Written again only when it changed, and never under a selection: it goes on once that one is let go. */
  private showLog(d: ServiceDetail | null): void {
    if (!d || this.selecting()) return;
    const text = d.lines.join('\n') || t('svc.logEmpty');
    if (this.log.textContent !== text) {
      const end = this.logAtEnd();
      const top = this.log.scrollTop;
      this.log.textContent = text;
      this.log.scrollTop = end ? this.log.scrollHeight : top;
    }
    const facts = [d.pids && d.pids.length ? t('svc.pids', { list: d.pids.join(', ') }) : '', t('svc.logFile', { file: d.file })].filter(Boolean).join(' · ');
    if (this.logFacts.textContent !== facts) this.logFacts.textContent = facts;
  }

  private unfold(id: string): void {
    this.logOf = id;
    this.log.textContent = '…';
    this.logFacts.textContent = '';
    this.renderList();
    this.readLog();
  }

  private fold(): void {
    this.logOf = null;
    window.clearTimeout(this.logTimer);
    if (this.isOpen) this.renderList();
  }

  /** Reads the unfolded log, then again every few seconds while it stays unfolded and the panel open. */
  private readLog(): void {
    window.clearTimeout(this.logTimer);
    const id = this.logOf;
    if (!id || !this.isOpen) return;
    void this.hub.serviceDetail(id).then((d) => {
      if (this.logOf !== id || !this.isOpen) return;
      this.showLog(d);
      // Ended, it is read once more; under a selection too, for its last lines.
      if (this.selecting() || this.services.find((v) => v.id === id)?.state !== 'ended') this.logTimer = window.setTimeout(() => this.readLog(), LOG_EVERY_MS);
    });
  }

  private trapFocus(e: KeyboardEvent): void {
    const items = [...this.root.querySelectorAll<HTMLElement>('button, a[href], [tabindex="0"]')].filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null);
    if (!items.length) return;
    const [first, last] = [items[0], items[items.length - 1]];
    const inside = this.root.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }
}
