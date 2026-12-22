import type { ChatItem, DecisionActResult, DecisionDetail, HubApi } from '../shared/types';
import {
  DECISION_KINDS,
  DECISION_LIMITS,
  GROUPINGS,
  batchTargets,
  groupCards,
  isActive,
  keyIntent,
  micFate,
  needsLook,
  noOption,
  replyKey,
  sortCards,
  yesOption,
  type DecisionAction,
  type DecisionCard,
  type DecisionGroup,
  type DecisionGrouping,
  type DecisionLink,
} from '../shared/decisions';
import { cancelDictation, createDictationUi, dictationReady, isDictating, startDictation, stopDictation, type DictationUi } from './dictation';
import { ago, folderName, h, icon, ICONS, oneLine, setHidden, setText, setTitle } from './dom';
import { t, tn, type Key } from './i18n';

/** What the queue asks of the window around it. */
export interface SpeedrunHost {
  /** Shows a worker's conversation beside the queue; false when that worker is not there any more. */
  openWorker(name: string): boolean;
  openUrl(url: string): void;
  save(patch: { speedrun?: boolean; speedrunGroup?: DecisionGrouping }): void;
  /** Something is open over the window: the keys are not the queue's. */
  blocked(): boolean;
}

/** Closed cards shown under the queue, as a trace of what was just decided. */
const CLOSED_SHOWN = 6;
/** How long a card stays greyed after its answer left, when no new state of the queue came to replace it. */
const SETTLE_MS = 1500;
const WHY = ['irreversible', 'delete', 'force', 'prod', 'main', 'migration', 'money', 'secrets'];

const kindLabel = (kind: string) => ((DECISION_KINDS as readonly string[]).includes(kind) ? t(`speedrun.kind.${kind}` as Key) : kind);
const whyLabel = (tag: string) => (WHY.includes(tag) ? t(`speedrun.why.${tag}` as Key) : tag);
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

/** The last thing the master said, in one line: what the queue shows of a conversation it hides. */
function lastWords(items: Map<string, ChatItem> | undefined): string {
  let text = '';
  for (const item of items?.values() ?? []) if (item.kind === 'assistant' && item.text.trim()) text = item.text;
  const line = text.split('\n').map((l) => l.replace(/^[#>\-*\s]+/, '').trim()).filter(Boolean).pop() ?? '';
  return oneLine(line.replace(/[*_`]/g, '')).slice(0, 240);
}

/**
 * The speedrun mode (docs/speedrun.md): in the master's pane, the decisions queue instead of the conversation. One
 * card is current; a key answers it and the next one takes its place. The master's conversation stays one key away.
 */
export class SpeedrunView {
  /** The switch, for the master's header; its badge counts the open cards whether the mode is on or not. */
  readonly button = h('button', 'ph-settings ph-cap ph-speedrun');
  private readonly badge = h('b', 'ph-count');
  private readonly root = h('section', 'speedrun');
  private readonly summary = h('span', 'sr-summary');
  private readonly groups = h('div', 'sr-groups');
  private readonly list = h('div', 'sr-list');
  private readonly ticker = h('button', 'sr-ticker');
  private readonly peekCount = h('span', 'sr-peek-count');
  private on = false;
  private peeking = false;
  private grouping: DecisionGrouping = 'none';
  private cards: DecisionCard[] = [];
  /** The active cards as they are laid out, for the arrows and for the card that takes the place of a decided one. */
  private order: number[] = [];
  private selected: number | null = null;
  /** The current card as it was last drawn: postponed since, it gives its place to the next one. */
  private selectedWas: { id: number; open: boolean } | null = null;
  private replying: number | null = null;
  /**
   * The reply's field, one for every card: the redraws move it from card to card rather than making a new one, so the
   * text being typed or dictated, and the dictation writing into it, outlive them.
   */
  private readonly input = h('textarea', 'sr-reply-input');
  /** The composer's dictation, on the reply's field: the same engine, settings and microphone. */
  private readonly voice: DictationUi;
  /** The reply just opened: the next redraw puts the caret in it. */
  private focusReply = false;
  private detailOf: number | null = null;
  /** null: being read; 'failed': it could not be, and a high-risk card stays locked. */
  private readonly details = new Map<number, DecisionDetail | 'failed' | null>();
  /** Cards whose answer is on its way (`sent`) or was taken and waits for the queue's new state (`done`). */
  private readonly pending = new Map<number, 'sent' | 'done'>();
  private hint: { id: number; text: string } | null = null;
  private said = '';
  /** What the master had said when its conversation was last in view. */
  private heard = '';
  private drawn = '';
  private frameDrawn = '';

  constructor(
    private readonly pane: HTMLElement,
    private readonly hub: HubApi,
    private readonly host: SpeedrunHost,
  ) {
    this.button.type = 'button';
    this.button.title = t('speedrun.button.title');
    this.button.setAttribute('aria-label', t('speedrun.button.title'));
    this.button.setAttribute('aria-pressed', 'false');
    this.badge.hidden = true;
    this.button.append(icon(ICONS.bolt), h('span', '', t('speedrun.button')), this.badge);
    this.button.addEventListener('click', () => this.toggle());

    const head = h('header', 'sr-head');
    this.groups.setAttribute('role', 'group');
    this.groups.setAttribute('aria-label', t('speedrun.group'));
    head.append(h('h2', 'sr-title', t('speedrun.title')), this.summary, this.groups);

    const foot = h('footer', 'sr-foot');
    this.ticker.type = 'button';
    this.ticker.title = t('speedrun.peek');
    this.ticker.addEventListener('click', () => this.peek(true));
    foot.append(this.ticker, h('span', 'sr-keys', t('speedrun.keys')));

    const bar = h('div', 'sr-peekbar');
    const back = h('button', 'sr-back');
    back.type = 'button';
    back.append(h('span', '', t('speedrun.back')), h('kbd', '', 'M'));
    back.addEventListener('click', () => this.peek(false));
    bar.append(icon(ICONS.bolt), h('span', 'sr-peek-title', t('speedrun.peekbar')), this.peekCount, back);

    this.root.tabIndex = -1;
    this.root.setAttribute('aria-label', t('speedrun.title'));
    this.root.append(bar, head, this.list, foot);
    pane.prepend(this.root);

    this.input.rows = 2;
    this.input.maxLength = DECISION_LIMITS.reply;
    this.input.placeholder = t('speedrun.reply.placeholder');
    this.input.addEventListener('keydown', (e) => this.replyKey(e));
    this.voice = createDictationUi({
      input: this.input,
      terms: () => this.terms(),
      note: (text) => this.say(text),
      changed: () => undefined,
      escaped: () => this.reply(null),
      // Words that land after the queue moved on stay in the field without taking the keys back from the queue.
      refocus: () => micFate({ replying: this.replying, selected: this.selected, covering: this.covering }) === 'keep',
    });
    // The composer's button, with words: what it does, what it is doing (as its colour says), and its key.
    this.voice.button.classList.add('sr-mic');
    this.voice.button.append(h('span', 'sr-mic-idle', t('dictation.label')), h('span', 'sr-mic-on', t('dictation.listening')), h('span', 'sr-mic-wait', t('dictation.transcribing')), h('kbd', '', 'V'));
  }

  /** The mode as the settings kept it. */
  restore(on: boolean, grouping: DecisionGrouping): void {
    this.on = on;
    this.grouping = GROUPINGS.includes(grouping) ? grouping : 'none';
    this.apply();
  }

  /** Whether the queue stands where the master's conversation is. */
  get covering(): boolean {
    return this.on && !this.peeking;
  }

  toggle(): void {
    this.on = !this.on;
    this.peeking = false;
    this.heard = this.said;
    this.host.save({ speedrun: this.on });
    this.apply();
    if (this.on) this.root.focus();
  }

  /** The queue's cards and the master's conversation, at each state of the hub. */
  update(cards: DecisionCard[], items: Map<string, ChatItem> | undefined): void {
    this.cards = cards;
    this.said = lastWords(items);
    if (!this.covering) this.heard = this.said;
    for (const [id, state] of this.pending) if (state === 'done') this.pending.delete(id);
    const open = cards.filter((c) => c.status === 'open').length;
    setText(this.badge, String(open));
    setHidden(this.badge, open === 0);
    setTitle(this.button, open > 0 ? `${t('speedrun.button.title')} · ${tn('speedrun.count', open)}` : t('speedrun.button.title'));
    this.render();
  }

  /** A key pressed anywhere in the window; true when it was the queue's. */
  key(e: KeyboardEvent): boolean {
    if (!this.on || e.ctrlKey || e.metaKey || e.altKey || this.host.blocked() || typing(e.target)) return false;
    const digit = /^(?:Digit|Numpad)([1-4])$/.exec(e.code)?.[1];
    const k = digit ?? e.key.toLowerCase();
    if (this.peeking) {
      // The conversation is in view: only the way back is the queue's (Escape stops the master's turn there).
      if (k !== 'm') return false;
      if (!e.repeat) this.peek(false);
      e.preventDefault();
      return true;
    }
    if (k === 'arrowdown' || k === 'j') this.move(1);
    else if (k === 'arrowup' || k === 'k') this.move(-1);
    else if (e.repeat) return false;
    else if (k === 'm') this.peek(true);
    else if (k === 'g') this.groupBy(GROUPINGS[(GROUPINGS.indexOf(this.grouping) + 1) % GROUPINGS.length]);
    else if (k === 'escape') {
      if (this.detailOf === null && this.hint === null) return false;
      this.detailOf = null;
      this.hint = null;
      this.render();
    } else if (e.shiftKey && (k === 'o' || k === 'n')) this.batch(this.groupOf(this.selected), k === 'o' ? 'yes' : 'no');
    else {
      const card = this.cards.find((c) => c.id === this.selected);
      const intent = card && !this.pending.has(card.id) ? keyIntent(card, k) : null;
      if (!card || !intent) return false;
      this.run(card, intent, e.code);
    }
    e.preventDefault();
    return true;
  }

  private apply(): void {
    this.pane.classList.toggle('speedrun-on', this.on);
    this.pane.classList.toggle('speedrun-peek', this.on && this.peeking);
    this.button.classList.toggle('on', this.on);
    this.button.setAttribute('aria-pressed', String(this.on));
    this.drawn = '';
    this.frameDrawn = '';
    this.render();
    // The composer the keys were going to is hidden: they are the queue's from now on.
    if (this.covering && this.pane.contains(document.activeElement) && !this.root.contains(document.activeElement)) this.root.focus();
  }

  private peek(on: boolean): void {
    if (!this.on || this.peeking === on) return;
    this.peeking = on;
    this.heard = this.said;
    this.apply();
    if (!on) this.root.focus();
  }

  private groupBy(grouping: DecisionGrouping): void {
    if (grouping === this.grouping) return;
    this.grouping = grouping;
    this.host.save({ speedrunGroup: grouping });
    this.render();
    this.reveal();
  }

  private move(by: number): void {
    const at = this.selected === null ? -1 : this.order.indexOf(this.selected);
    const next = this.order[Math.min(Math.max(at + by, 0), this.order.length - 1)];
    if (next === undefined || next === this.selected) return;
    this.select(next);
    this.reveal();
  }

  private select(id: number): void {
    if (id === this.selected) return;
    this.selected = id;
    if (this.hint && this.hint.id !== id) this.hint = null;
    this.render();
  }

  private reveal(): void {
    this.list.querySelector('.sr-card.selected')?.scrollIntoView({ block: 'nearest' });
  }

  private laidOut(): DecisionGroup<DecisionCard>[] {
    return groupCards(sortCards(this.cards.filter(isActive)), this.grouping);
  }

  private groupOf(id: number | null): DecisionCard[] {
    return this.laidOut().find((g) => g.cards.some((c) => c.id === id))?.cards ?? [];
  }

  /** `key`: the code of the key that asked, still down: V held is a microphone held. */
  private run(card: DecisionCard, intent: NonNullable<ReturnType<typeof keyIntent>>, key?: string): void {
    this.selected = card.id;
    if (intent.do === 'locked') {
      this.hint = { id: card.id, text: t('speedrun.locked') };
      this.render();
    } else if (intent.do === 'detail') this.toggleDetail(card.id);
    else if (intent.do === 'reply') this.reply(card.id);
    else if (intent.do === 'voice') this.dictate(card.id, key);
    else if (intent.do === 'choose') void this.act([{ id: card.id, action: { kind: 'choose', option: intent.option } }]);
    else void this.act([{ id: card.id, action: { kind: intent.do } }]);
  }

  private batch(cards: DecisionCard[], answer: 'yes' | 'no'): void {
    const targets = this.grouping === 'none' ? [] : batchTargets(cards, answer).filter(({ card }) => !this.pending.has(card.id));
    if (targets.length > 0) return void this.act(targets.map(({ card, option }) => ({ id: card.id, action: { kind: 'choose', option } })));
    // Nothing went: the card says why, a key without an effect would look like a key that was not heard.
    if (this.selected === null) return;
    this.hint = { id: this.selected, text: t(this.grouping === 'none' ? 'speedrun.batch.group' : 'speedrun.batch.title') };
    this.render();
  }

  private toggleDetail(id: number): void {
    this.detailOf = this.detailOf === id ? null : id;
    if (this.detailOf === id) {
      if (this.hint?.id === id) this.hint = null;
      // Read again each time: the diff of a branch at work moves, and opening it is what unlocks a high-risk card.
      if (!this.details.has(id)) this.details.set(id, null);
      void this.hub
        .decisionDetail(id)
        .catch(() => null)
        .then((detail) => {
          this.details.set(id, detail ?? 'failed');
          this.render();
        });
    }
    this.render();
    this.reveal();
  }

  private reply(id: number | null): void {
    // Already open on this card: the answer being typed stays, the caret goes back to it.
    if (id !== null && id === this.replying) return this.input.focus();
    this.dropReply();
    this.replying = id;
    this.focusReply = id !== null;
    this.render();
    this.reveal();
    if (id === null) this.root.focus();
  }

  /** The reply closes: a dictation into it goes too, and so does its text. */
  private dropReply(): void {
    cancelDictation(this.input);
    this.replying = null;
    this.input.value = '';
  }

  /** V: the reply opens and the microphone with it; on a reply already listening, V ends the speech. */
  private dictate(id: number, key?: string): void {
    if (id === this.replying && isDictating(this.input)) return stopDictation(this.input);
    this.reply(id);
    const started = startDictation(this.input, key);
    if (started === 'started') return;
    this.hint = { id, text: t(started === 'off' ? 'speedrun.voice.off' : 'speedrun.voice.busy') };
    this.render();
  }

  /** The dictation into the reply follows the queue (micFate). */
  private hush(): void {
    const fate = micFate({ replying: this.replying, selected: this.selected, covering: this.covering });
    if (fate === 'stop') stopDictation(this.input);
    else if (fate === 'drop') cancelDictation(this.input);
  }

  private replyKey(e: KeyboardEvent): void {
    const does = replyKey(e, isDictating(this.input));
    if (!does) return;
    e.preventDefault();
    if (does === 'close') {
      e.stopPropagation();
      this.reply(null);
    } else if (does === 'end-speech') stopDictation(this.input);
    else if (does === 'send') this.send();
  }

  /** The text leaves as the answer, or with one of the card's options as what comes with the choice. */
  private send(option?: string): void {
    const id = this.replying;
    if (id === null || this.pending.has(id)) return;
    // Words still being recognised are read before they leave: the speech ends, the text waits in the field.
    if (isDictating(this.input)) return stopDictation(this.input);
    const text = this.input.value;
    if (option) void this.act([{ id, action: { kind: 'choose', option, ...(text.trim() ? { reply: text } : {}) } }]);
    else if (text.trim()) void this.act([{ id, action: { kind: 'reply', text } }]);
  }

  /** Names the dictation should favour: those of the card being answered. */
  private terms(): string[] {
    const card = this.cards.find((c) => c.id === this.replying);
    return card ? [card.worker, card.repo ? folderName(card.repo) : '', card.topicTitle].filter(Boolean) : [];
  }

  /** What the dictation has to say (microphone refused, engine not ready...), on the card being answered. */
  private say(text: string): void {
    if (this.replying === null) return;
    this.hint = { id: this.replying, text };
    this.render();
  }

  private async act(targets: { id: number; action: DecisionAction }[]): Promise<void> {
    const sent = targets.filter(({ id }) => !this.pending.has(id));
    if (sent.length === 0) return;
    for (const { id } of sent) this.pending.set(id, 'sent');
    this.hint = null;
    this.render();
    let results: DecisionActResult[];
    try {
      results = await this.hub.decisionsAct(sent);
    } catch (e) {
      results = sent.map(({ id }) => ({ id, ok: false, error: 'failed', detail: e instanceof Error ? e.message : String(e) }));
    }
    const refused = new Map(results.flatMap((r) => (r.ok ? [] : [[r.id, r] as const])));
    for (const { id } of sent) {
      if (refused.has(id)) this.pending.delete(id);
      else this.pending.set(id, 'done');
    }
    // The first refusal is said on its card; the others show by staying where they are.
    const bad = sent.map(({ id }) => refused.get(id)).find((r) => r !== undefined);
    if (bad && !bad.ok) this.hint = { id: bad.id, text: bad.error === 'failed' && bad.detail ? bad.detail : t(`speedrun.err.${bad.error}` as Key) };
    if (this.replying !== null && !refused.has(this.replying) && sent.some(({ id }) => id === this.replying)) {
      this.dropReply();
      this.root.focus();
    }
    this.render();
    window.setTimeout(() => {
      let late = false;
      for (const { id } of sent) if (this.pending.get(id) === 'done') late = this.pending.delete(id) || late;
      if (late) this.render();
    }, SETTLE_MS);
  }

  private render(): void {
    if (!this.on) return this.hush();
    const groups = this.laidOut();
    const order = groups.flatMap((g) => g.cards.map((c) => c.id));
    const postponed = this.selectedWas?.id === this.selected && this.selectedWas.open && this.cards.find((c) => c.id === this.selected)?.status === 'deferred';
    if (this.selected === null || !order.includes(this.selected) || postponed) {
      // The card that was current is settled, or went to the bottom: the one that took its place is.
      const was = this.selected === null ? 0 : Math.max(this.order.indexOf(this.selected), 0);
      this.selected = order[Math.min(was, order.length - 1)] ?? null;
    }
    this.order = order;
    if (this.replying !== null && !order.includes(this.replying)) this.dropReply();
    if (this.detailOf !== null && !this.cards.some((c) => c.id === this.detailOf)) this.detailOf = null;
    if (this.hint && !order.includes(this.hint.id)) this.hint = null;
    const current = this.cards.find((c) => c.id === this.selected);
    this.selectedWas = current ? { id: current.id, open: current.status === 'open' } : null;
    this.hush();

    const open = this.cards.filter((c) => c.status === 'open').length;
    this.frame(open, order.length - open);
    // The cards are redrawn only when one of them changed: what the master says meanwhile is the footer's alone, and
    // leaves a click, a selection or a scrolled diff where they are.
    const signature = JSON.stringify([this.cards, this.grouping, this.selected, this.replying, this.detailOf, this.detailOf === null ? 0 : this.details.get(this.detailOf), [...this.pending], this.hint, dictationReady()]);
    if (signature === this.drawn) return;
    this.drawn = signature;

    // The answer being typed outlives the redraw: its field moves to the new card with its text; its caret and its
    // focus are given back.
    const box = this.input;
    const caret = document.activeElement === box ? ([box.selectionStart, box.selectionEnd] as const) : null;
    const nodes: HTMLElement[] = [];
    for (const group of groups) {
      if (this.grouping !== 'none') nodes.push(this.groupHead(group));
      for (const card of group.cards) nodes.push(this.cardNode(card));
    }
    if (order.length === 0) nodes.push(this.emptyNode());
    const closed = sortCards(this.cards.filter((c) => !isActive(c))).slice(0, CLOSED_SHOWN);
    if (closed.length > 0) nodes.push(h('div', 'sr-closed-head', t('speedrun.closed')), ...closed.map((c) => this.closedNode(c)));
    this.list.replaceChildren(...nodes);
    if (this.replying !== null && (caret || this.focusReply)) {
      box.focus();
      box.setSelectionRange(caret ? caret[0] : box.value.length, caret ? caret[1] : box.value.length);
    }
    this.focusReply = false;
  }

  /** What stands around the cards: the counts, the grouping, the master's last words. */
  private frame(open: number, deferred: number): void {
    const fresh = this.said !== '' && this.said !== this.heard;
    const signature = JSON.stringify([open, deferred, this.grouping, this.said, fresh]);
    if (signature === this.frameDrawn) return;
    this.frameDrawn = signature;
    this.summary.textContent = [open > 0 ? tn('speedrun.count', open) : '', deferred > 0 ? tn('speedrun.deferred', deferred) : ''].filter(Boolean).join(' · ');
    this.peekCount.textContent = open > 0 ? tn('speedrun.count', open) : t('speedrun.empty');
    this.groups.replaceChildren(
      h('span', 'sr-groups-label', t('speedrun.group')),
      ...GROUPINGS.map((g) => {
        const b = h('button', g === this.grouping ? 'sr-group-btn on' : 'sr-group-btn', t(`speedrun.group.${g}` as Key));
        b.type = 'button';
        b.setAttribute('aria-pressed', String(g === this.grouping));
        b.addEventListener('click', () => this.groupBy(g));
        return b;
      }),
      h('kbd', '', 'G'),
    );
    this.ticker.classList.toggle('fresh', fresh);
    this.ticker.replaceChildren(h('span', 'sr-ticker-who', t('speedrun.master')), h('span', 'sr-ticker-text', this.said || t('speedrun.ticker.none')), h('kbd', '', 'M'));
  }

  private groupHead(group: DecisionGroup<DecisionCard>): HTMLElement {
    const head = h('div', 'sr-group');
    const name = h('span', 'sr-group-name', this.grouping === 'type' ? kindLabel(group.key) : group.key ? folderName(group.key) : t('speedrun.group.noRepo'));
    if (this.grouping === 'repo' && group.key) name.title = group.key;
    head.append(name, h('span', 'sr-group-count', String(group.cards.length)));
    const batch = (answer: 'yes' | 'no', key: string) => {
      const n = batchTargets(group.cards, answer).filter(({ card }) => !this.pending.has(card.id)).length;
      if (n < 2) return;
      const b = h('button', `sr-batch sr-batch-${answer}`);
      b.type = 'button';
      b.title = t('speedrun.batch.title');
      b.append(h('span', '', t(`speedrun.batch.${answer}` as Key, { n })), h('kbd', '', key));
      b.addEventListener('click', () => this.batch(group.cards, answer));
      head.append(b);
    };
    batch('yes', '⇧O');
    batch('no', '⇧N');
    return head;
  }

  private cardNode(card: DecisionCard): HTMLElement {
    const el = h('article', `sr-card risk-${card.risk}`);
    const current = card.id === this.selected;
    el.classList.toggle('selected', current);
    el.classList.toggle('deferred', card.status === 'deferred');
    el.classList.toggle('pending', this.pending.has(card.id));
    if (current) el.setAttribute('aria-current', 'true');
    el.addEventListener('click', () => this.select(card.id));

    el.append(this.metaRow(card), h('h3', 'sr-card-title', card.title));
    if (card.context.length > 0) {
      const context = h('div', 'sr-context');
      context.append(...card.context.map((line) => h('p', '', line)));
      el.append(context);
    }
    if (card.items.length > 0) {
      const items = h('ul', 'sr-items');
      for (const item of card.items) {
        const li = h('li', '', item.title);
        if (item.note) li.append(h('span', 'sr-item-note', item.note));
        items.append(li);
      }
      el.append(items);
    }
    const recommended = card.options.find((o) => o.id === card.recommended);
    if (recommended || card.reason) {
      const reco = h('div', 'sr-reco');
      if (recommended) reco.append(h('strong', '', t('speedrun.reco', { option: recommended.label })));
      if (card.reason) reco.append(h('span', '', card.reason));
      el.append(reco);
    }
    if (card.links.length > 0) {
      const links = h('div', 'sr-links');
      links.append(...card.links.map((link) => this.linkNode(card, link)));
      el.append(links);
    }
    if (this.detailOf === card.id) el.append(this.detailNode(card));
    if (this.hint?.id === card.id) {
      const hint = h('div', 'sr-hint', this.hint.text);
      hint.setAttribute('role', 'alert');
      el.append(hint);
    }
    el.append(this.replying === card.id ? this.replyNode(card) : this.actionsNode(card));
    return el;
  }

  private metaRow(card: DecisionCard): HTMLElement {
    const meta = h('div', 'sr-meta');
    meta.append(h('span', `sr-kind k-${(DECISION_KINDS as readonly string[]).includes(card.kind) ? card.kind : 'other'}`, kindLabel(card.kind)), h('span', 'sr-id', `#${card.id}`));
    if (card.topicTitle) meta.append(h('span', 'sr-topic', card.topicTitle));
    if (card.worker) meta.append(h('span', 'sr-worker', card.worker));
    if (card.repo && this.grouping !== 'repo') {
      const repo = h('span', 'sr-repo', folderName(card.repo));
      repo.title = card.repo;
      meta.append(repo);
    }
    if (card.status === 'deferred') meta.append(h('span', 'sr-chip sr-chip-deferred', t('speedrun.status.deferred')));
    if (card.risk !== 'low') {
      const risk = h('span', `sr-chip sr-risk-${card.risk}`, t(`speedrun.risk.${card.risk}` as Key));
      if (card.riskWhy.length > 0) risk.title = card.riskWhy.map(whyLabel).join(' · ');
      meta.append(risk);
    }
    meta.append(h('span', 'sr-age', ago(card.createdAt)));
    return meta;
  }

  private linkNode(card: DecisionCard, link: DecisionLink): HTMLElement {
    const b = h('button', `sr-link sr-link-${link.kind}`);
    b.type = 'button';
    if (link.kind === 'report') {
      b.textContent = t('speedrun.link.report', { worker: link.worker });
      b.addEventListener('click', () => {
        if (this.host.openWorker(link.worker)) return;
        this.hint = { id: card.id, text: t('speedrun.link.gone', { worker: link.worker }) };
        this.render();
      });
    } else if (link.kind === 'url') {
      b.textContent = link.url.replace(/^https?:\/\//, '').slice(0, 60);
      b.title = link.url;
      b.addEventListener('click', () => this.host.openUrl(link.url));
    } else {
      // A diff or a commit is read in the card's detail, where its stat is.
      b.textContent = t(`speedrun.link.${link.kind}` as Key, { ref: link.ref });
      b.addEventListener('click', () => {
        this.selected = card.id;
        if (this.detailOf !== card.id) this.toggleDetail(card.id);
      });
    }
    return b;
  }

  private detailNode(card: DecisionCard): HTMLElement {
    const box = h('div', 'sr-detail');
    const detail = this.details.get(card.id);
    if (!detail || detail === 'failed') {
      box.append(h('div', detail ? 'sr-detail-note failed' : 'sr-detail-note', t(detail ? 'speedrun.detail.failed' : 'speedrun.detail.loading')));
      return box;
    }
    if (detail.text) box.append(h('pre', 'sr-pre', detail.text));
    for (const link of detail.links) {
      box.append(h('div', 'sr-detail-ref', link.ref), h('pre', link.ok ? 'sr-pre' : 'sr-pre failed', link.text || t('speedrun.detail.empty')));
    }
    if (!detail.text && detail.links.length === 0) box.append(h('div', 'sr-detail-note', t('speedrun.detail.none')));
    return box;
  }

  private actionsNode(card: DecisionCard): HTMLElement {
    const row = h('div', 'sr-actions');
    const waiting = this.pending.has(card.id);
    const button = (cls: string, label: string, key: string, run: () => void, title = ''): HTMLButtonElement => {
      const b = h('button', `sr-btn ${cls}`);
      b.type = 'button';
      b.disabled = waiting;
      if (title) b.title = title;
      b.append(h('span', '', label), h('kbd', '', key));
      b.addEventListener('click', run);
      row.append(b);
      return b;
    };
    const yes = yesOption(card);
    const no = noOption(card);
    card.options.forEach((option, i) => {
      const key = option === yes ? 'O' : option === no ? 'N' : option.id === 'always' ? 'A' : String(i + 1);
      const intent = keyIntent(card, key);
      const cls = `${option === no ? 'sr-no' : option.id === card.recommended ? 'sr-yes' : 'sr-opt'}${intent?.do === 'locked' ? ' locked' : ''}`;
      button(cls, option.label, key, () => intent && this.run(card, intent), intent?.do === 'locked' ? t('speedrun.locked') : '');
    });
    row.append(h('span', 'sr-gap'));
    button('sr-quiet', card.status === 'deferred' ? t('speedrun.reopen') : t('speedrun.later'), 'L', () => this.run(card, { do: card.status === 'deferred' ? 'reopen' : 'later' }));
    button('sr-quiet', t('speedrun.reply'), 'R', () => this.run(card, { do: 'reply' }));
    if (dictationReady()) button('sr-quiet sr-voice', t('dictation.label'), 'V', () => this.run(card, { do: 'voice' }), t('speedrun.voice.title')).prepend(icon(ICONS.mic));
    button(this.detailOf === card.id ? 'sr-quiet on' : 'sr-quiet', t('speedrun.detail'), 'D', () => this.run(card, { do: 'detail' }));
    return row;
  }

  private replyNode(card: DecisionCard): HTMLElement {
    const form = h('div', 'sr-reply');
    const waiting = this.pending.has(card.id);
    // Read-only rather than disabled while it leaves: it keeps the focus, so a refused answer is still under the keys.
    // A dictation holds it read-only too, until its words settle.
    this.input.readOnly = waiting || isDictating(this.input);
    this.voice.button.disabled = waiting;
    const bar = h('div', 'sr-reply-buttons');
    const button = (cls: string, label: string, run: () => void, key = '', title = ''): void => {
      const b = h('button', `sr-btn ${cls}`);
      b.type = 'button';
      b.disabled = waiting;
      if (title) b.title = title;
      b.append(h('span', '', label));
      if (key) b.append(h('kbd', '', key));
      b.addEventListener('click', run);
      bar.append(b);
    };
    bar.append(this.voice.button, h('span', 'sr-gap'));
    // The options stay: one of them can leave with the text, as what comes with the choice.
    if (card.options.length > 0) bar.append(h('span', 'sr-with', t('speedrun.reply.with')));
    // A permission carries a message only when refused: the program has nowhere to put one with an approval.
    for (const option of card.options.filter((o) => card.source !== 'permission' || o.id === 'no')) {
      const locked = needsLook(card, option.id);
      const title = locked ? t('speedrun.locked') : t('speedrun.reply.withTitle', { option: option.label });
      button(`sr-quiet sr-with-opt${locked ? ' locked' : ''}`, option.label, () => (locked ? this.say(t('speedrun.locked')) : this.send(option.id)), '', title);
    }
    button('sr-quiet', t('speedrun.reply.cancel'), () => this.reply(null), t('speedrun.key.esc'));
    button('sr-yes', t('speedrun.reply.send'), () => this.send(), '↵');
    form.append(this.voice.field, bar);
    return form;
  }

  private closedNode(card: DecisionCard): HTMLElement {
    const row = h('div', `sr-closed ${card.status}`);
    const choice = card.options.find((o) => o.id === card.choice)?.label;
    const outcome = card.status === 'expired' ? card.note || t('speedrun.status.expired') : choice ? (card.reply ? `${choice} · ${oneLine(card.reply)}` : choice) : card.reply ? oneLine(card.reply) : t('speedrun.status.decided');
    row.append(h('span', 'sr-id', `#${card.id}`), h('span', 'sr-closed-title', card.title), h('span', 'sr-closed-outcome', outcome));
    row.title = card.note && card.status !== 'expired' ? `${outcome} · ${card.note}` : outcome;
    return row;
  }

  private emptyNode(): HTMLElement {
    const empty = h('div', 'sr-empty');
    empty.append(icon(ICONS.check, 'ico sr-empty-ico'), h('div', 'sr-empty-title', t('speedrun.empty')), h('div', 'sr-empty-sub', t('speedrun.empty.sub')));
    return empty;
  }
}
