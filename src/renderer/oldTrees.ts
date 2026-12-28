import type { OldTreesView, OldTreeView } from '../shared/oldTrees';
import { formatBytes } from '../shared/purge';
import type { HubApi } from '../shared/types';
import { ago, h, icon, ICONS } from './dom';
import { LANG, t, tn, type Key } from './i18n';

// "Project copies" of the ephemeral files view: the worktrees whose worker is gone. Those that can go are ticked, the
// others say why they stay. An unticked one is left alone for good.

const size = (bytes: number) => formatBytes(bytes, LANG === 'fr' ? 'fr' : 'en');
const total = (trees: OldTreeView[]) => size(trees.reduce((n, o) => n + (o.bytes ?? 0), 0));
const canGo = (o: OldTreeView) => !o.never && o.why?.length === 0;

export class OldTreesPane {
  view: OldTreesView = { trees: [], ask: false, busy: false };
  /** Shown by itself at the start: closing it is an answer. */
  asking = false;
  private unticked = new Set<string>();
  private confirming = false;
  private cleaning = false;

  constructor(
    private readonly hub: HubApi,
    private readonly redraw: () => void,
    private readonly say: (text: string, tone: 'ok' | 'error') => void,
  ) {}

  /** True when Escape was for the confirmation. */
  back(): boolean {
    if (!this.confirming) return false;
    this.confirming = false;
    return true;
  }

  closed(): void {
    this.confirming = false;
    this.unticked.clear();
    if (this.asking && !this.cleaning) void this.hub.laterOldTrees();
    this.asking = false;
  }

  content(el: HTMLElement): void {
    const head = h('div', 'caps-head');
    const title = h('h2', 'caps-title', t('trees.title'));
    title.id = 'purge-title';
    head.append(title);
    el.append(head, h('div', 'setup-hint', t(this.view.ask ? 'trees.lead.ask' : 'trees.lead')));
    if (!this.view.trees.length) {
      const e = h('div', 'caps-empty');
      e.append(h('p', '', t(this.view.busy ? 'trees.looking' : 'trees.none')));
      el.append(e);
      return;
    }
    const list = h('div', 'caps-list purge-list trees-list');
    this.group(list, 'go', this.view.trees.filter(canGo));
    this.group(list, 'stay', this.view.trees.filter((o) => !o.never && !canGo(o)));
    this.group(list, 'never', this.view.trees.filter((o) => o.never));
    el.append(list);
  }

  foot(): HTMLElement[] {
    const go = this.view.trees.filter((o) => canGo(o) && !this.unticked.has(o.path));
    const left = this.view.trees.filter((o) => canGo(o) && this.unticked.has(o.path));
    const spacer = h('span', 'spacer');
    if (this.confirming) {
      const text = [tn('trees.confirm', go.length, { size: total(go) }), left.length ? tn('trees.confirmLeft', left.length) : ''].filter(Boolean).join(' ');
      const cancel = h('button', 'btn ghost', t('purge.cancel'));
      cancel.addEventListener('click', () => {
        this.confirming = false;
        this.redraw();
      });
      const yes = h('button', 'btn danger', t(this.cleaning ? 'purge.trashing' : 'purge.trashGo'));
      yes.disabled = this.cleaning;
      yes.addEventListener('click', () => void this.clean(go, left));
      queueMicrotask(() => yes.focus());
      return [h('span', 'setup-hint warn', text), spacer, cancel, yes];
    }
    if (!this.view.trees.some(canGo)) return [h('span', 'setup-hint', this.view.busy ? t('trees.looking') : ''), spacer];
    const trash = h('button', 'btn primary', t('purge.trash'));
    trash.disabled = go.length === 0 || this.view.busy;
    trash.addEventListener('click', () => {
      this.confirming = true;
      this.redraw();
    });
    return [h('span', 'setup-hint purge-sel', go.length ? tn('trees.selected', go.length, { size: total(go) }) : t('purge.noneSelected')), spacer, trash];
  }

  private group(list: HTMLElement, kind: 'go' | 'stay' | 'never', trees: OldTreeView[]): void {
    if (!trees.length) return;
    const row = h('div', 'caps-group purge-group');
    const label = h('span', 'purge-group-label');
    const dot = { go: 'safe', stay: 'check', never: 'protected' }[kind];
    label.append(h('span', `caps-dot purge-dot ${dot}`), h('span', '', t(`trees.${kind}`)), h('span', 'purge-group-hint', t(`trees.${kind}.hint`)));
    row.append(kind === 'go' ? this.box(trees, t('trees.go')) : h('span', 'purge-box-gap'), label, h('span', 'purge-num', tn('trees.count', trees.length)), h('span', 'purge-num', total(trees)));
    list.append(row);
    for (const o of [...trees].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))) list.append(this.row(o));
  }

  private box(trees: OldTreeView[], label: string): HTMLInputElement {
    const box = h('input', 'purge-box');
    box.type = 'checkbox';
    box.setAttribute('aria-label', label);
    const n = trees.filter((o) => !this.unticked.has(o.path)).length;
    box.checked = n > 0 && n === trees.length;
    box.indeterminate = n > 0 && n < trees.length;
    box.disabled = this.cleaning;
    box.addEventListener('change', () => {
      for (const o of trees) {
        if (box.checked) this.unticked.delete(o.path);
        else this.unticked.add(o.path);
      }
      this.confirming = false;
      this.redraw();
    });
    return box;
  }

  private row(o: OldTreeView): HTMLElement {
    const row = h('div', `caps-row purge-row${canGo(o) ? '' : ' off'}`);
    const name = h('span', 'caps-name');
    const text = h('span', 'caps-name-text', o.name);
    text.title = [o.path, o.branch, o.worker].filter(Boolean).join('\n');
    name.append(text, h('span', 'purge-tag', o.repo));
    const cell = h('div', 'trees-cell');
    cell.append(name);
    const why = o.never ? '' : o.why === null ? t('trees.unchecked') : [...o.why.map((w) => t(`tree.why.${w}` as Key)), o.files.join(', ')].filter(Boolean).join(' · ');
    if (why) cell.append(h('span', 'trees-why', why));
    const never = this.action(o.never ? ICONS.undo : ICONS.shield, t(o.never ? 'trees.takeBack' : 'trees.leave'), async () => {
      await this.hub.neverOldTree(o.path, !o.never);
      this.unticked.delete(o.path);
    });
    const open = this.action(ICONS.external, t('purge.openFolder'), () => this.hub.openOldTree(o.path));
    row.append(canGo(o) ? this.box([o], o.name) : h('span', 'purge-box-gap'), cell, h('span', 'purge-num', o.touchedAt ? ago(o.touchedAt) : ''), h('span', 'purge-num', o.bytes === null ? '' : size(o.bytes)), never, open);
    return row;
  }

  private action(path: string, label: string, run: () => Promise<void>): HTMLButtonElement {
    const b = h('button', 'icon-btn caps-more');
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(path));
    b.addEventListener('click', () => void run());
    return b;
  }

  private async clean(go: OldTreeView[], left: OldTreeView[]): Promise<void> {
    this.cleaning = true;
    this.redraw();
    try {
      const r = await this.hub.cleanOldTrees(go.map((o) => o.path), left.map((o) => o.path));
      const parts = [r.removed ? tn('trees.done', r.removed, { size: size(r.bytes) }) : '', r.kept ? tn('trees.doneKept', r.kept) : ''];
      this.say(parts.filter(Boolean).join(' '), r.removed ? 'ok' : 'error');
    } catch {
      this.say(t('trees.failed'), 'error');
    } finally {
      this.cleaning = this.confirming = this.asking = false;
      this.unticked.clear();
      this.redraw();
    }
  }
}
