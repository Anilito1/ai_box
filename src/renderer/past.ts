import type { PastDecision } from '../shared/decisions';
import { foldText } from '../shared/find';
import type { HubApi } from '../shared/types';
import { h, mark } from './dom';
import { LANG, t } from './i18n';

/** "24 déc., 14:02"; the year when it is another one. */
const dateText = (at: number): string => {
  const year = new Date(at).getFullYear() === new Date().getFullYear() ? {} : ({ year: 'numeric' } as const);
  return new Date(at).toLocaleString(LANG, { ...year, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const wordsOf = (d: PastDecision) => foldText([d.title, ...d.context, d.topicTitle, d.answer, d.reply, d.note].join('\n'));

/** The decisions already taken, to read again: what was asked, what was answered, when, and the way to its topic. */
export class PastView {
  private readonly root = document.getElementById('past') as HTMLDivElement;
  private readonly search = h('input', 'setup-input caps-search');
  private readonly list = h('div', 'caps-list past-list');
  private decisions: PastDecision[] | null = null;
  private failed = false;
  private returnFocus: HTMLElement | null = null;

  constructor(
    private readonly hub: HubApi,
    private readonly host: {
      hasTopic: (id: string) => boolean;
      openTopic: (id: string) => void;
    },
  ) {
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'past-title');
    const card = h('div', 'setup-card caps-card services-card past-card');
    const body = h('div', 'setup-body');
    const content = h('div', 'setup-content caps-content');
    const head = h('div', 'caps-head');
    const title = h('h2', 'caps-title', t('past.title'));
    title.id = 'past-title';
    this.search.type = 'text';
    this.search.placeholder = t('find.placeholder');
    this.search.setAttribute('aria-label', t('find.placeholder'));
    this.search.spellcheck = false;
    this.search.addEventListener('input', () => this.render());
    head.append(title, h('span', 'spacer'), this.search);
    this.list.tabIndex = 0;
    this.list.setAttribute('aria-labelledby', 'past-title');
    content.append(head, h('p', 'setup-hint', t('past.hint')), this.list);
    const foot = h('div', 'setup-foot');
    const close = h('button', 'btn ghost', t('svc.close'));
    close.type = 'button';
    close.addEventListener('click', () => this.close());
    foot.append(h('span', 'spacer'), close);
    body.append(content, foot);
    card.append(body);
    this.root.replaceChildren(card);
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
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  async open(): Promise<void> {
    if (this.root.hidden) this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root.hidden = false;
    this.search.value = '';
    this.decisions = null;
    this.failed = false;
    this.render();
    this.search.focus();
    this.decisions = await this.hub.pastDecisions().catch(() => null);
    this.failed = this.decisions === null;
    this.render();
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.returnFocus?.focus();
    this.returnFocus = null;
  }

  private render(): void {
    const words = foldText(this.search.value).split(/\s+/).filter(Boolean);
    const shown = (this.decisions ?? []).filter((d) => {
      const text = wordsOf(d);
      return words.every((word) => text.includes(word));
    });
    this.list.scrollTop = 0;
    if (shown.length > 0) return this.list.replaceChildren(...shown.map((d) => this.row(d)));
    const said = this.failed ? t('past.failed') : !this.decisions ? '' : t(words.length > 0 ? 'find.none' : 'past.empty');
    const empty = h('div', 'caps-empty');
    empty.append(h('p', '', said));
    this.list.replaceChildren(empty);
  }

  private row(d: PastDecision): HTMLElement {
    const row = h('div', 'past-row');
    const meta = h('div', 'past-meta');
    if (d.topicTitle && this.host.hasTopic(d.topic)) {
      const open = mark(h('button', 'past-topic', d.topicTitle), 'past.open-topic');
      open.type = 'button';
      open.title = t('past.openTopic');
      open.addEventListener('click', () => {
        this.close();
        this.host.openTopic(d.topic);
      });
      meta.append(open);
    } else if (d.topicTitle) meta.append(h('span', '', d.topicTitle));
    meta.append(h('span', '', dateText(d.at)));
    row.append(h('p', 'past-question', d.title));
    if (d.context[0]) row.append(h('p', 'past-context', d.context[0]));
    if (d.answer) row.append(h('p', 'past-answer', d.answer));
    if (d.reply) row.append(h('p', 'past-answer', d.reply));
    if (!d.decided) row.append(h('p', 'past-context', d.note || t('past.withdrawn')));
    row.append(meta);
    return row;
  }

  private trapFocus(e: KeyboardEvent): void {
    const stops = [...this.root.querySelectorAll<HTMLElement>('input, button, [tabindex="0"]')];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (at >= 0 && at !== (e.shiftKey ? 0 : stops.length - 1)) return;
    e.preventDefault();
    stops[e.shiftKey ? stops.length - 1 : 0].focus();
  }
}
