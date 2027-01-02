import { checkIdea, IDEA_LIMITS, type Idea, type IdeaError, type IdeasAction } from '../shared/ideas';
import type { HubApi } from '../shared/types';
import { ago, errorNote, h, icon, ICONS, mark } from './dom';
import { t, tn } from './i18n';

// "My ideas", the private tab of the Ideas sheet (the sheet itself, and its public tab, are in forum.ts). One field:
// Enter notes the idea. From there it is launched in a conversation, ticked off, deleted, or taken to the forum's form.
// The sheet's "+" opens the same field over the forum, to note an idea without leaving it.

export const IDEAS_TABS = ['forum', 'notebook'] as const;
export type IdeasTab = (typeof IDEAS_TABS)[number];
/** What the buttons of an idea do. */
type RowAction = 'launch' | 'done' | 'reopen' | 'publish' | 'delete' | 'delete-confirm' | 'delete-cancel';
/** The tab the Ideas button opens: this one word turns it round. */
export const DEFAULT_TAB: IdeasTab = 'forum';

interface Host {
  /** Draws the sheet again, this tab in it (`fill`). */
  redraw(): void;
  /** Opens "New conversation" with this message; `made` runs once the conversation exists. */
  launch(text: string, made: () => Promise<void>): void;
  close(): void;
  openNotebook(): void;
  /** Opens the forum's form with this text. */
  publish(text: string): void;
}

export class Notebook {
  private ideas: Idea[] = [];
  private loaded = false;
  /** The idea being written, in this tab or over the forum: kept while the sheet is closed. */
  private text = '';
  /** `launch`: the conversation exists, but its idea could not be marked. */
  private error: IdeaError | 'launch' | null = null;
  /** The idea whose deletion waits for its confirmation. */
  private asking = '';
  private showDone = false;
  /** The field is open over the forum. */
  private quick = false;
  /** The last idea written there is in the notebook. */
  private noted = false;

  constructor(
    private readonly hub: HubApi,
    private readonly host: Host,
  ) {}

  async load(): Promise<void> {
    this.asking = '';
    this.error = null;
    await this.act({ type: 'list' });
  }

  /** Escape closes a question first; false when there is none. */
  escape(): boolean {
    if (!this.asking) return false;
    this.ask('');
    return true;
  }

  get quickOpen(): boolean {
    return this.quick;
  }

  /** What was typed and not noted stays, for the next time or for the notebook's own field. */
  setQuick(open: boolean): void {
    this.quick = open;
    this.noted = false;
    this.error = null;
  }

  /** Under the tabs, over the forum: the field, then what became of the idea. */
  quickRow(): HTMLElement {
    const row = h('div', 'ideas-quick');
    row.append(this.form(true));
    if (this.error) row.append(this.errorLine());
    if (this.noted) {
      const said = h('div', 'ideas-noted');
      said.setAttribute('role', 'status');
      const see = h('button', 'btn small ghost', t('ideas.seeNotebook'));
      see.type = 'button';
      see.dataset.focus = 'idea-see';
      see.dataset.track = 'ideas.see-notebook';
      see.addEventListener('click', () => this.host.openNotebook());
      said.append(icon(ICONS.check), h('span', '', t('ideas.noted')), see);
      row.append(said);
    }
    return row;
  }

  private errorLine(): HTMLElement {
    return errorNote('ideas-error', t(`ideas.err.${this.error ?? 'invalid'}`, { max: this.error === 'full' ? IDEA_LIMITS.count : IDEA_LIMITS.textMax }));
  }

  fill(el: HTMLElement): void {
    const open = this.ideas.filter((x) => x.state !== 'done');
    const done = this.ideas.filter((x) => x.state === 'done');
    const head = h('div', 'caps-head');
    const title = h('h2', 'caps-title', t('ideas.tab.notebook'));
    title.id = 'forum-title'; // The sheet's label, whichever tab is shown.
    head.append(title);
    if (open.length) head.append(h('span', 'caps-total', String(open.length)));
    el.append(head, this.form(false));
    if (this.error) el.append(this.errorLine());

    const list = h('div', 'caps-list ideas-list');
    for (const x of open) list.append(this.row(x));
    if (this.loaded && !open.length && !this.error) {
      const empty = h('div', 'caps-empty');
      empty.append(h('p', '', t(done.length ? 'ideas.allDone' : 'ideas.empty')));
      list.append(empty);
    }
    if (done.length) {
      const fold = h('button', `ideas-fold${this.showDone ? ' open' : ''}`);
      fold.type = 'button';
      fold.dataset.focus = 'idea-fold';
      fold.dataset.track = 'ideas.show-done';
      fold.setAttribute('aria-expanded', String(this.showDone));
      fold.append(icon(ICONS.chevron), h('span', '', tn('ideas.done', done.length)));
      fold.addEventListener('click', () => {
        this.showDone = !this.showDone;
        this.host.redraw();
      });
      list.append(fold);
      if (this.showDone) for (const x of done) list.append(this.row(x));
    }
    el.append(list);
  }

  private form(quick: boolean): HTMLElement {
    const form = h('form', 'ideas-form');
    form.noValidate = true;
    const input = h('input', 'setup-input ideas-input');
    input.type = 'text';
    input.value = this.text;
    input.placeholder = t(quick ? 'ideas.quickPlaceholder' : 'ideas.placeholder');
    input.setAttribute('aria-label', input.placeholder);
    input.dataset.focus = 'idea-text';
    if (!quick && !this.asking) input.dataset.autofocus = '';
    // Enter in the field presses this button for the browser too: `ideas.add` counts both.
    const add = h('button', 'btn primary', t('ideas.add'));
    add.type = 'submit';
    add.dataset.focus = 'idea-add';
    add.dataset.track = 'ideas.add';
    add.disabled = !this.text.trim();
    input.addEventListener('input', () => {
      this.text = input.value;
      add.disabled = !this.text.trim();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      input.focus(); // Also after a click on the button: the next idea is typed at once.
      void this.add();
    });
    form.append(input, add);
    return form;
  }

  private async add(): Promise<void> {
    const text = this.text;
    const wrong = checkIdea(text);
    if (wrong === 'empty') return;
    if (wrong) {
      this.error = wrong;
      return this.host.redraw();
    }
    // Ready for the next one at once; a text that could not be noted comes back before what was typed meanwhile.
    this.text = '';
    this.noted = false;
    this.host.redraw();
    this.noted = await this.act({ type: 'add', text });
    if (!this.noted) this.text = [text, this.text].filter(Boolean).join(' ');
    this.host.redraw();
  }

  private row(x: Idea): HTMLElement {
    const row = h('div', `ideas-row st-${x.state}`);
    row.append(h('p', 'forum-body', x.text));
    const foot = h('div', 'ideas-foot');
    if (x.state === 'launched') foot.append(h('span', 'forum-status st-planned', t('ideas.launched')));
    foot.append(h('span', 'forum-fine', ago(x.createdAt)), h('span', 'spacer'));
    if (this.asking === x.id) {
      const box = h('span', 'forum-confirm');
      const go = this.button('delete-confirm', x, t('ideas.delete'), () => void this.act({ type: 'delete', id: x.id }), 'btn small danger');
      go.dataset.autofocus = '';
      box.append(h('span', '', t('ideas.deleteAsk')), this.button('delete-cancel', x, t('forum.cancel'), () => this.ask('')), go);
      foot.append(box);
    } else {
      if (x.state === 'done') foot.append(this.button('reopen', x, t('ideas.reopen'), () => void this.act({ type: 'state', id: x.id, state: 'todo' })));
      else {
        const publish = this.button('publish', x, t('ideas.publish'), () => this.host.publish(x.text), 'btn small ghost');
        publish.title = t('ideas.publishTip');
        foot.append(
          this.button('launch', x, t('ideas.launch'), () => this.launch(x)),
          this.button('done', x, t('ideas.markDone'), () => void this.act({ type: 'state', id: x.id, state: 'done' })),
          publish,
        );
      }
      const remove = this.button('delete', x, '', () => this.ask(x.id), 'icon-btn');
      remove.title = t('ideas.delete');
      remove.setAttribute('aria-label', t('ideas.delete'));
      remove.append(icon(ICONS.remove));
      foot.append(remove);
    }
    row.append(foot);
    return row;
  }

  /** `action` names the button for the usage counts (`data-track`) and, with its idea, for the focus. */
  private button(action: RowAction, x: Idea, text: string, run: () => void, cls = 'btn small'): HTMLButtonElement {
    const b = mark(h('button', cls, text), `ideas.${action}`);
    b.type = 'button';
    b.dataset.focus = `idea-${action}:${x.id}`;
    b.addEventListener('click', run);
    return b;
  }

  private ask(id: string): void {
    this.asking = id;
    this.host.redraw();
  }

  /** The window may be closed without a conversation: the idea is launched only once there is one. */
  private launch(x: Idea): void {
    this.host.launch(x.text, async () => {
      if (await this.act({ type: 'state', id: x.id, state: 'launched' })) return this.host.close();
      // The sheet stays, to say so: a plain "try again" would have the user open a second conversation.
      this.error = 'launch';
      this.host.redraw();
    });
  }

  private async act(action: IdeasAction): Promise<boolean> {
    const r = await this.hub.ideas(action).catch(() => null);
    if (r && (r.ok || r.error !== 'unreadable')) this.ideas = r.ideas;
    this.loaded = true;
    this.error = r ? (r.ok ? null : r.error) : 'unreadable';
    this.asking = '';
    this.host.redraw();
    return !!r?.ok;
  }
}
