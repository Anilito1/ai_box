import type { DecisionDetail, DecisionSubmitResult, HubApi } from '../shared/types';
import {
  DECISION_LIMITS,
  answerTo,
  answersOf,
  askedOf,
  commits,
  draftOf,
  goneOf,
  isActive,
  keptDrafts,
  parseDrafts,
  questionKey,
  questionsOf,
  replyKey,
  saidOf,
  wordsOf,
  type AnswerDraft,
  type AnswerDrafts,
  type ClosedDecision,
  type DecisionAnswer,
  type DecisionCard,
  type GoneAnswer,
} from '../shared/decisions';
import { createDictationUi, dictationReady, isDictating, startDictation, stopDictation, type DictationUi } from './dictation';
import { folderName, h, icon, ICONS, oneLine, setHidden, setText, setTitle } from './dom';
import { t, tn, type Key } from './i18n';

/** What the questions ask of the window around them. */
export interface SpeedrunHost {
  /** Shows a worker's conversation beside the questions; false when that worker is not there any more. */
  openWorker(name: string): boolean;
  openUrl(url: string): void;
  save(patch: { speedrun: boolean }): void;
  /** Something is open over the window: the keys are not the questions'. */
  blocked(): boolean;
}

/** Where the answers wait until they are sent: they outlive the view, the window and the app. */
const DRAFTS_KEY = 'speedrunDrafts';
/** What just came into view takes no answer for this long: a second press, or click, was meant for what stood there. */
const GUARD_MS = 300;
/** Beyond this many characters a question is set smaller, to stay on a few lines. */
const LONG_QUESTION = 90;

/** A question (its card's id), the recap, what follows the sending; null: nothing to answer. */
type Place = number | 'recap' | 'sent' | null;

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

function readDrafts(): AnswerDrafts {
  try {
    return parseDrafts(localStorage.getItem(DRAFTS_KEY));
  } catch {
    return {};
  }
}

/**
 * The speedrun mode (docs/speedrun.md): in the master's pane, one question at a time instead of the conversation. An
 * answer brings the next question; nothing leaves before the recap, where one button sends every answer to the master
 * in one message.
 */
export class SpeedrunView {
  /** The switch, for the master's header; its badge counts the questions whether the mode is on or not. */
  readonly button = h('button', 'ph-settings ph-cap ph-speedrun');
  private readonly badge = h('b', 'ph-count');
  private readonly root = h('section', 'speedrun');
  private readonly body = h('div', 'sr-body');
  /** Says the question to a screen reader when another one comes into view. */
  private readonly live = h('div', 'sr-live');
  private readonly peekCount = h('span', 'sr-peek-count');
  private on = false;
  private peeking = false;
  /** The hub's state came: before it, a kept answer without its question is not gone, its question is not known yet. */
  private known = false;
  private questions: DecisionCard[] = [];
  /** The permission requests that wait: answered where they are asked, never here. */
  private asks: DecisionCard[] = [];
  private closed: ClosedDecision[] = [];
  private drafts = readDrafts();
  private at: Place = null;
  /** The question in view, as it was when it came: withdrawn since, it stays there and says so. */
  private shown: DecisionCard | null = null;
  /** The recap's line being changed. */
  private row: number | null = null;
  /** The card whose words field is open. */
  private open: number | null = null;
  /** The card whose words the field holds, open or not: a dictation still settles there after its question went. */
  private field: DecisionCard | null = null;
  /** Words were written in the field since it opened. */
  private wrote = false;
  private detailOf: number | null = null;
  /** null: being read; 'failed': it could not be. */
  private readonly details = new Map<number, DecisionDetail | 'failed' | null>();
  /** The questions whose answer just left, until the hub's state says so too. */
  private readonly left = new Map<number, string>();
  private sending = false;
  private sentCount = 0;
  private error = '';
  private hint = '';
  private movedAt = 0;
  /** The place changed since the last redraw. */
  private moved = false;
  private focusWords = false;
  /** One field for every question: the redraws move it, so that neither the caret nor a dictation is lost. */
  private readonly input = h('textarea', 'sr-reply-input');
  /** The composer's dictation, on that field: the same engine, settings and microphone. */
  private readonly voice: DictationUi;
  private drawn = '';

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

    const bar = h('div', 'sr-peekbar');
    const back = h('button', 'sr-back');
    back.type = 'button';
    back.append(h('span', '', t('speedrun.peek.back')), h('kbd', '', 'M'));
    back.addEventListener('click', () => this.peek(false));
    bar.append(icon(ICONS.bolt), h('span', 'sr-peek-title', t('speedrun.peekbar')), this.peekCount, back);

    this.live.setAttribute('aria-live', 'polite');
    this.root.tabIndex = -1;
    this.root.setAttribute('aria-label', t('speedrun.title'));
    this.root.append(bar, this.body, this.live);
    pane.prepend(this.root);

    this.input.rows = 2;
    this.input.maxLength = DECISION_LIMITS.reply;
    this.input.addEventListener('keydown', (e) => this.wordsKey(e));
    this.input.addEventListener('input', () => this.typed());
    this.voice = createDictationUi({
      input: this.input,
      terms: () => this.terms(),
      note: (text) => this.say(text),
      changed: () => this.typed(),
      refocus: () => this.covering && this.open !== null,
    });
    // The composer's button, with words: what it does, then what it is doing, as its colour says.
    this.voice.button.classList.add('sr-mic');
    this.voice.button.append(h('span', 'sr-mic-idle', t('dictation.label')), h('span', 'sr-mic-on', t('dictation.listening')), h('span', 'sr-mic-wait', t('dictation.transcribing')));
  }

  /** The mode as the settings kept it. */
  restore(on: boolean): void {
    this.on = on;
    this.apply();
  }

  /** Whether the questions stand where the master's conversation is. */
  get covering(): boolean {
    return this.on && !this.peeking;
  }

  toggle(): void {
    this.on = !this.on;
    this.peeking = false;
    this.host.save({ speedrun: this.on });
    // Words still settling go to the question they were said for: it stays.
    if (this.on && this.known && !isDictating(this.input)) this.place(this.firstLeft());
    this.apply();
    if (this.on) this.root.focus();
  }

  /** The queue's cards at each state of the hub. */
  update(cards: DecisionCard[], closed: ClosedDecision[]): void {
    const waiting = questionsOf(cards);
    for (const [id, asked] of this.left) if (!waiting.some((c) => c.id === id && askedOf(c) === asked)) this.left.delete(id);
    this.questions = waiting.filter((c) => !this.left.has(c.id));
    this.asks = cards.filter((c) => isActive(c) && c.source === 'permission');
    this.closed = closed;
    this.known = true;
    this.keep(keptDrafts(this.drafts, this.questions, closed));
    const n = this.questions.length;
    setText(this.badge, String(n));
    setHidden(this.badge, n === 0);
    setTitle(this.button, n > 0 ? `${t('speedrun.button.title')} · ${tn('speedrun.count', n)}` : t('speedrun.button.title'));
    setText(this.peekCount, n > 0 ? tn('speedrun.count', n) : t('speedrun.empty'));
    this.render();
  }

  /** A key pressed anywhere in the window; true when it was the questions'. */
  key(e: KeyboardEvent): boolean {
    if (!this.on || e.ctrlKey || e.metaKey || e.altKey || this.host.blocked() || typing(e.target)) return false;
    const k = /^(?:Digit|Numpad)([1-4])$/.exec(e.code)?.[1] ?? e.key.toLowerCase();
    if (this.peeking) {
      // The conversation is in view: only the way back is the questions' (Escape stops the master's turn there).
      if (k !== 'm') return false;
      if (!e.repeat) this.peek(false);
      e.preventDefault();
      return true;
    }
    // A button that has the focus answers to its own keys.
    if ((k === 'enter' || k === ' ') && e.target instanceof HTMLButtonElement) return false;
    if (!this.takesKey(k, e)) return false;
    e.preventDefault();
    return true;
  }

  private takesKey(k: string, e: KeyboardEvent): boolean {
    if (k === 'arrowdown' || k === 'arrowup') return this.vertical(k === 'arrowdown' ? 1 : -1);
    if (e.repeat) return false;
    if (k === 'm') return this.peek(true), true;
    if (k === 'escape') return this.closeOne();
    const card = this.current();
    if (k === 'enter') return this.guarded(() => this.enter()), true;
    if (!card) {
      if (k !== 'arrowleft' && k !== 'arrowright') return false;
      return this.step(k === 'arrowleft' ? -1 : 1), true;
    }
    const does = questionKey(answersOf(card), k);
    if (!does) return false;
    if (does.do === 'answer') this.guarded(() => this.answer(does.option));
    else if (does.do === 'other') this.guarded(() => this.openWords());
    else if (does.do === 'voice') this.guarded(() => this.dictate(e.code));
    else if (does.do === 'back') this.step(-1);
    else if (does.do === 'next') this.step(1);
    else if (this.at !== 'recap') this.toggleDetail();
    return true;
  }

  private guarded(run: () => void): void {
    if (performance.now() - this.movedAt >= GUARD_MS) run();
  }

  private apply(): void {
    this.pane.classList.toggle('speedrun-on', this.on);
    this.pane.classList.toggle('speedrun-peek', this.on && this.peeking);
    this.button.classList.toggle('on', this.on);
    this.button.setAttribute('aria-pressed', String(this.on));
    this.render();
    // The composer the keys were going to is hidden: they are the questions' from now on.
    if (this.covering && this.pane.contains(document.activeElement) && !this.root.contains(document.activeElement)) this.root.focus();
  }

  private peek(on: boolean): void {
    if (!this.on || this.peeking === on) return;
    this.peeking = on;
    this.apply();
    if (!on) this.root.focus();
  }

  // ---------- where the user is ----------

  private answerOf(card: DecisionCard): DecisionAnswer | null {
    return answerTo(this.drafts, card);
  }

  private standing(card: DecisionCard | null): DecisionCard | null {
    return (card && this.questions.find((c) => c.id === card.id && askedOf(c) === askedOf(card))) ?? null;
  }

  /** The question the answers go to: the one in view, or the recap's line being changed. */
  private current(): DecisionCard | null {
    if (typeof this.at === 'number') return this.standing(this.shown);
    return this.at === 'recap' ? (this.questions.find((c) => c.id === this.row) ?? null) : null;
  }

  private gone(): GoneAnswer[] {
    return goneOf(this.drafts, this.questions, this.closed);
  }

  /** The first question without an answer (after `id`), else the recap. */
  private firstLeft(after = 0): Place {
    return this.questions.find((c) => c.id > after && !this.answerOf(c))?.id ?? (this.questions.length > 0 || this.gone().length > 0 ? 'recap' : null);
  }

  private place(at: Place): void {
    this.at = at;
    this.shown = this.questions.find((c) => c.id === at) ?? null;
    this.row = null;
    this.open = null;
    this.detailOf = null;
    this.hint = '';
    this.error = '';
    this.movedAt = performance.now();
    this.moved = true;
    // Only words answer it: its field is there from the start.
    if (this.shown && answersOf(this.shown).shape === 'open') this.showWords(this.shown, !this.answerOf(this.shown));
  }

  /** Nothing moves under a dictation: what was asked ends the speech, and its words settle first. */
  private speechEnded(): boolean {
    if (!isDictating(this.input)) return false;
    stopDictation(this.input);
    return true;
  }

  private go(at: Place): void {
    if (this.sending || this.speechEnded()) return;
    this.place(at);
    this.render();
    if (!this.root.contains(document.activeElement) || document.activeElement !== this.input) this.root.focus();
  }

  /** The question beside the one in view, answered or not; the recap stands after the last. */
  private step(by: 1 | -1): void {
    if (this.at === 'recap') {
      if (by === -1 && this.questions.length > 0) this.go(this.questions[this.questions.length - 1].id);
      return;
    }
    if (typeof this.at !== 'number') return;
    const at = this.at;
    const beside = by === 1 ? this.questions.find((c) => c.id > at) : [...this.questions].reverse().find((c) => c.id < at);
    if (beside) this.go(beside.id);
    else if (by === 1) this.go(this.firstLeft(Infinity));
  }

  /** Up and down: the recap's lines, or a long detail. */
  private vertical(by: 1 | -1): boolean {
    if (this.at === 'recap') {
      if (this.sending || this.speechEnded()) return true;
      const ids = this.questions.map((c) => c.id);
      const from = this.row === null ? (by === 1 ? -1 : ids.length) : ids.indexOf(this.row);
      this.pick(ids[Math.min(Math.max(from + by, 0), ids.length - 1)] ?? null);
      return true;
    }
    if (this.detailOf === null) return false;
    this.body.querySelector('.sr-stage')?.scrollBy({ top: by * 80 });
    return true;
  }

  private pick(id: number | null): void {
    if (this.row === id) return;
    this.row = id;
    this.open = null;
    this.hint = '';
    const card = this.current();
    if (card && answersOf(card).shape === 'open') this.showWords(card, true);
    this.render();
    this.body.querySelector('.sr-row.on')?.scrollIntoView({ block: 'nearest' });
  }

  private enter(): void {
    if (this.at === 'recap') return this.questions.length > 0 ? void this.send() : this.acknowledge();
    if (this.at === 'sent') return this.go(this.firstLeft());
    // Without an answer Enter does nothing: it never says yes.
    const card = this.current();
    if (!card) this.go(this.firstLeft(typeof this.at === 'number' ? this.at : 0));
    else if (this.answerOf(card)) this.step(1);
  }

  /** Escape: the words, then the detail, then the line being changed. */
  private closeOne(): boolean {
    if (this.speechEnded()) return true;
    const card = this.current();
    if (this.open !== null && card && answersOf(card).shape !== 'open') this.open = null;
    else if (this.detailOf !== null) this.detailOf = null;
    else if (this.row !== null) this.row = null;
    else return false;
    this.hint = '';
    this.render();
    this.root.focus();
    return true;
  }

  // ---------- answering ----------

  private keep(drafts: AnswerDrafts): void {
    const same = Object.keys(drafts).length === Object.keys(this.drafts).length && Object.entries(drafts).every(([id, d]) => this.drafts[Number(id)] === d);
    if (same) return;
    this.drafts = drafts;
    try {
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    } catch {
      // The storage is full or refused: the answers still live as long as the window.
    }
  }

  private write(card: DecisionCard, patch: Partial<AnswerDraft>): void {
    const was = draftOf(this.drafts, card) ?? { asked: askedOf(card), title: card.title, answer: null, text: '' };
    this.keep({ ...this.drafts, [card.id]: { ...was, ...patch } });
  }

  /** The words typed so far are kept as they come; taken out of the field, they are taken out of the answer. */
  private typed(): void {
    const card = this.field;
    if (!card) return;
    const text = this.input.value;
    this.wrote = true;
    const was = this.answerOf(card);
    const emptied = !text.trim() && !!was && !!wordsOf(was);
    this.write(card, { text, ...(emptied ? { answer: was.kind === 'reply' ? null : { kind: 'choose', option: was.option } } : {}) });
    if (emptied || this.open !== card.id) this.render();
  }

  /** The answer the open field holds for a card, alone or with one of its options. */
  private worded(card: DecisionCard, option?: string): DecisionAnswer | null {
    const words = this.open === card.id ? this.input.value.trim() : '';
    if (option !== undefined) return { kind: 'choose', option, ...(words ? { reply: words } : {}) };
    return words ? { kind: 'reply', text: words } : null;
  }

  /** One of the card's options, or the words of the field; the next question without an answer takes its place. */
  private answer(option?: string): void {
    const card = this.current();
    if (!card || this.sending || this.speechEnded()) return;
    const answer = this.worded(card, option);
    if (!answer) return this.input.focus();
    this.write(card, { answer });
    if (this.at === 'recap') {
      this.open = null;
      this.error = '';
    } else this.place(this.firstLeft(card.id));
    this.render();
    if (document.activeElement !== this.input || this.open === null) this.root.focus();
  }

  private showWords(card: DecisionCard, focus: boolean): void {
    this.open = card.id;
    this.field = card;
    this.wrote = false;
    this.input.value = draftOf(this.drafts, card)?.text ?? '';
    this.focusWords = focus;
  }

  private openWords(): void {
    const card = this.current();
    if (!card || this.sending) return;
    if (this.open === card.id) return this.input.focus();
    this.showWords(card, true);
    this.render();
  }

  /** V: the field opens and the microphone with it. `key`: its code, still down: held, its release ends the speech. */
  private dictate(key?: string): void {
    if (this.speechEnded() || this.sending) return;
    this.openWords();
    const started = startDictation(this.input, key);
    if (started !== 'started') this.say(t(started === 'off' ? 'speedrun.voice.off' : 'speedrun.voice.busy'));
  }

  private wordsKey(e: KeyboardEvent): void {
    const dictating = isDictating(this.input);
    const does = replyKey(e, dictating);
    if (does) {
      e.preventDefault();
      if (does === 'close') {
        e.stopPropagation();
        if (!this.closeOne()) this.root.focus();
      } else if (does === 'end-speech') stopDictation(this.input);
      else if (does === 'answer') this.guarded(() => this.answer());
      return;
    }
    // An empty field has no use for the arrows: they go where they go outside of it.
    if (dictating || this.input.value !== '' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const rest = this.body.querySelector<HTMLElement>('.sr-rest button');
      if (rest) rest.focus();
      else if (!this.vertical(e.key === 'ArrowDown' ? 1 : -1)) return;
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.repeat) this.step(e.key === 'ArrowLeft' ? -1 : 1);
    else return;
    e.preventDefault();
  }

  /** Names the dictation should favour: those of the question. */
  private terms(): string[] {
    const card = this.current();
    return card ? [card.worker, card.repo ? folderName(card.repo) : '', card.topicTitle].filter(Boolean) : [];
  }

  private say(text: string): void {
    this.hint = text;
    this.render();
  }

  private toggleDetail(): void {
    const card = this.current();
    if (!card) return;
    this.detailOf = this.detailOf === card.id ? null : card.id;
    if (this.detailOf !== null) {
      // Read again each time: the diff of a branch at work moves.
      if (!this.details.has(card.id)) this.details.set(card.id, null);
      void this.hub
        .decisionDetail(card.id)
        .catch(() => null)
        .then((detail) => {
          this.details.set(card.id, detail ?? 'failed');
          this.render();
        });
    }
    this.render();
  }

  // ---------- sending ----------

  /** Every answer, in one message. Nothing is forgotten before the hub says the master has it. */
  private async send(): Promise<void> {
    if (this.sending || this.speechEnded()) return;
    // Words written in the open field and not confirmed: they join the recap first, so that what leaves was read there.
    if (this.open !== null && this.wrote && this.input.value.trim()) {
      this.answer();
      this.row = null;
      this.error = t('speedrun.noted');
      this.movedAt = performance.now();
      return this.render();
    }
    this.open = null;
    const given = this.questions.flatMap((c) => {
      const answer = this.answerOf(c);
      return answer ? [{ id: c.id, asked: askedOf(c), answer }] : [];
    });
    if (given.length === 0) return;
    const seen = this.gone().map((g) => g.id);
    this.sending = true;
    this.error = '';
    this.render();
    let result: DecisionSubmitResult;
    try {
      result = await this.hub.decisionsSubmit(given);
    } catch {
      result = { ok: false, error: 'failed' };
    }
    this.sending = false;
    if (result.ok) {
      const done = new Set([...given.map((g) => g.id), ...seen]);
      for (const { id, asked } of given) this.left.set(id, asked);
      this.questions = this.questions.filter((c) => !this.left.has(c.id));
      this.keep(Object.fromEntries(Object.entries(this.drafts).filter(([id]) => !done.has(Number(id)))));
      this.sentCount = given.length;
      this.place('sent');
    } else this.error = result.error === 'failed' ? t('speedrun.err.failed', { detail: result.detail ?? '' }).trim() : t('speedrun.err.changed');
    this.render();
    if (this.covering) this.root.focus();
  }

  /** The answers left without their question were seen: they go. */
  private acknowledge(): void {
    const seen = new Set(this.gone().map((g) => g.id));
    this.keep(Object.fromEntries(Object.entries(this.drafts).filter(([id]) => !seen.has(Number(id)))));
    this.go(this.firstLeft());
  }

  // ---------- drawing ----------

  private render(): void {
    if (!this.covering) stopDictation(this.input);
    if (!this.on || !this.known) return;
    // Words still settling were said for the question that went: the next one waits for them.
    if (this.at === null && this.firstLeft() !== null && !isDictating(this.input)) {
      this.place(this.firstLeft());
      // It came by itself: the user may be writing to a worker beside it.
      this.focusWords &&= document.activeElement === document.body || this.root.contains(document.activeElement);
    }
    const gone = this.gone();
    if (this.at === 'recap' && this.questions.length === 0 && gone.length === 0) {
      stopDictation(this.input);
      this.place(null);
    }
    if (this.row !== null && !this.questions.some((c) => c.id === this.row)) this.row = null;
    const card = this.current();
    if (this.open !== null && this.open !== card?.id) {
      stopDictation(this.input);
      this.open = null;
    }
    // Redrawn only when something changed: a click, a selection or a scrolled detail stay where they are meanwhile.
    const answers = this.questions.map((c) => [c.id, c.title, this.answerOf(c)]);
    const signature = JSON.stringify([this.at, this.shown, card, answers, gone, this.row, this.open, this.detailOf, this.detailOf === null ? 0 : this.details.get(this.detailOf), this.sending, this.error, this.hint, this.asks.map((c) => c.worker), this.sentCount, dictationReady()]);
    if (signature === this.drawn && !this.moved) return;
    this.drawn = signature;

    const focused = document.activeElement;
    const caret = focused === this.input ? ([this.input.selectionStart, this.input.selectionEnd] as const) : null;
    const kept = !this.moved && focused instanceof HTMLElement && this.body.contains(focused) ? focused.dataset.k : undefined;
    const stage = this.body.querySelector('.sr-stage');
    const scrolled = this.moved ? 0 : (stage?.scrollTop ?? 0);
    const nodes = this.at === 'recap' ? this.recapNodes(gone) : this.at === 'sent' ? this.sentNodes() : this.shown ? this.questionNodes(this.shown, card) : this.emptyNodes();
    if (this.asks.length > 0) nodes.push(this.asksNode());
    this.body.replaceChildren(...nodes);
    const drawnStage = this.body.querySelector('.sr-stage');
    if (drawnStage) drawnStage.scrollTop = scrolled;
    if (this.open !== null && (caret || this.focusWords)) {
      const end = this.input.value.length;
      this.input.focus();
      this.input.setSelectionRange(caret && !this.focusWords ? caret[0] : end, caret && !this.focusWords ? caret[1] : end);
    } else if (kept) this.body.querySelector<HTMLElement>(`[data-k="${CSS.escape(kept)}"]`)?.focus();
    else if (caret) this.root.focus();
    if (this.moved) setText(this.live, this.said());
    this.focusWords = false;
    this.moved = false;
  }

  /** The place that just came into view, in words. */
  private said(): string {
    if (this.shown) return `${t('speedrun.question', { n: this.questions.indexOf(this.shown) + 1, total: this.questions.length })} ${this.shown.title}`;
    return this.at === 'recap' ? this.recapTitle() : this.at === 'sent' ? tn('speedrun.sent', this.sentCount) : t('speedrun.empty');
  }

  /** A button of the view. `k` names it across redraws, for the focus. */
  private control(cls: string, k: string, label: string, run: () => void, key = ''): HTMLButtonElement {
    const b = h('button', cls);
    b.type = 'button';
    b.dataset.k = k;
    b.disabled = this.sending;
    b.append(h('span', 'sr-label', label));
    if (key) b.append(h('kbd', '', key));
    b.addEventListener('click', run);
    return b;
  }

  private top(left: HTMLElement): HTMLElement {
    const top = h('header', 'sr-top');
    const look = this.control('sr-link', 'peek', t('speedrun.peek'), () => this.peek(true), 'M');
    look.title = t('speedrun.peek.title');
    top.append(left, look);
    return top;
  }

  private questionNodes(shown: DecisionCard, card: DecisionCard | null): HTMLElement[] {
    const count = h('span', 'sr-count', card ? `${this.questions.indexOf(card) + 1}/${this.questions.length}` : '');
    const stage = h('div', 'sr-stage');
    const ask = h('div', this.moved ? 'sr-ask entering' : 'sr-ask');
    ask.append(h('h2', shown.title.length > LONG_QUESTION ? 'sr-question long' : 'sr-question', shown.title));
    if (!card) {
      const kept = this.gone().find((g) => g.id === shown.id)?.text;
      ask.append(h('p', 'sr-context', this.closed.find((c) => c.id === shown.id)?.note || t('speedrun.gone')));
      if (kept) ask.append(h('p', 'sr-kept', kept));
    } else if (card.context[0]) ask.append(h('p', 'sr-context', card.context[0]));
    stage.append(ask);
    const nav = h('nav', 'sr-nav');
    const back = this.control('sr-link', 'back', t('speedrun.back'), () => this.step(-1), '←');
    back.disabled = !this.questions.some((c) => c.id < shown.id);
    nav.append(back);
    if (card) {
      stage.append(this.answersNode(card));
      if (this.open === card.id) stage.append(this.wordsNode(card));
      const detail = this.control('sr-link', 'detail', t('speedrun.detail'), () => this.toggleDetail(), 'D');
      detail.setAttribute('aria-expanded', String(this.detailOf === card.id));
      nav.append(detail);
    }
    nav.append(this.control('sr-link', 'next', t(card && !this.answerOf(card) ? 'speedrun.next' : 'speedrun.forward'), () => this.guarded(() => (card ? this.step(1) : this.enter())), '→'));
    stage.append(nav);
    if (this.hint) stage.append(this.hintNode(this.hint));
    if (card && this.detailOf === card.id) stage.append(this.detailNode(card));
    return [this.top(count), stage];
  }

  /** The three answers (or the card's own choices), each with its key; the one given is filled. */
  private answersNode(card: DecisionCard): HTMLElement {
    const { shape, yes, no, rest } = answersOf(card);
    const row = h('div', `sr-answers ${shape}`);
    if (shape === 'open') return row;
    const given = this.answerOf(card);
    const said = given && saidOf(card, given);
    const button = (as: string, label: string, key: string, on: boolean, sub: string, run: () => void) => {
      const b = this.control(`sr-answer ${as}`, `answer-${key}`, label, () => this.guarded(run), key);
      b.setAttribute('aria-pressed', String(on));
      if (sub) {
        const line = h('span', 'sr-sub', oneLine(sub));
        line.title = sub;
        b.append(line);
      }
      row.append(b);
    };
    const words = said?.text ? `« ${said.text} »` : '';
    const sub = (on: boolean, label = '') => [label, on ? words : ''].filter(Boolean).join(' ');
    const chosen = (id: string) => given?.kind === 'choose' && given.option === id;
    if (shape === 'choices') rest.forEach((o, i) => button('choice', o.label, String(i + 1), chosen(o.id), sub(chosen(o.id)), () => this.answer(o.id)));
    if (yes) button('yes', t(shape === 'todo' ? 'speedrun.done' : 'speedrun.yes'), 'O', chosen(yes.id), sub(chosen(yes.id), yes.role ? '' : yes.label), () => this.answer(yes.id));
    if (no) button('no', t('speedrun.no'), 'N', chosen(no.id), sub(chosen(no.id), no.role ? '' : no.label), () => this.answer(no.id));
    const other = said?.as === 'other';
    const offered = shape === 'yes-no' ? rest.map((o) => o.label).join(', ') : '';
    button('other', t('speedrun.other'), 'A', other, other ? sub(true, said.label) : offered, () => this.openWords());
    row.querySelector('.other')?.setAttribute('aria-expanded', String(this.open === card.id));
    return row;
  }

  /** The third answer: what else the card offers, one click away, and the user's own words. */
  private wordsNode(card: DecisionCard): HTMLElement {
    const { shape, rest } = answersOf(card);
    const panel = h('div', 'sr-words');
    const offered = shape === 'yes-no' ? rest : [];
    if (offered.length > 0) {
      const given = this.answerOf(card);
      const list = h('div', 'sr-rest');
      offered.forEach((o, i) => {
        const b = this.control('sr-choice', `rest-${o.id}`, o.label, () => this.guarded(() => this.answer(o.id)), i === 0 ? '↑' : '');
        b.setAttribute('aria-pressed', String(given?.kind === 'choose' && given.option === o.id));
        list.append(b);
      });
      const stops = () => [...list.querySelectorAll<HTMLElement>('button'), this.input];
      list.addEventListener('keydown', (e) => {
        const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!by) return;
        e.preventDefault();
        const all = stops();
        all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length].focus();
      });
      panel.append(list);
    }
    this.input.placeholder = t(offered.length > 0 ? 'speedrun.words.or' : 'speedrun.words');
    this.input.setAttribute('aria-label', this.input.placeholder);
    this.input.disabled = this.sending;
    const bar = h('div', 'sr-words-bar');
    bar.append(this.voice.button, this.control('sr-ok', 'words', t('speedrun.words.keep'), () => this.guarded(() => this.answer()), '↵'));
    panel.append(this.voice.field, bar);
    return panel;
  }

  /** What explains the question, on demand: the only place where the advice, the worker and the repo are named. */
  private detailNode(card: DecisionCard): HTMLElement {
    const box = h('div', 'sr-detail');
    if (card.context.length > 1) box.append(...card.context.map((line) => h('p', '', line)));
    for (const item of card.items) box.append(h('p', '', item.note ? `${item.title} (${item.note})` : item.title));
    const detail = this.details.get(card.id);
    if (!detail || detail === 'failed') box.append(h('p', detail ? 'sr-note failed' : 'sr-note', t(detail ? 'speedrun.detail.failed' : 'speedrun.detail.loading')));
    else if (detail.text) box.append(h('p', 'sr-long', detail.text));
    const advised = card.options.find((o) => o.id === card.recommended)?.label;
    if (advised || card.reason) box.append(h('p', '', [advised ? t('speedrun.reco', { option: advised }) : '', card.reason].filter(Boolean).join(' ')));
    if (detail && detail !== 'failed') {
      const refs = card.links.filter((l) => l.kind === 'diff' || l.kind === 'commit');
      detail.links.forEach((link, i) => box.append(h('p', 'sr-note', t(`speedrun.link.${refs[i]?.kind === 'diff' ? 'diff' : 'commit'}` as Key, { ref: link.ref })), h('pre', link.ok ? 'sr-pre' : 'sr-pre failed', link.text || t('speedrun.detail.empty'))));
    }
    const links = h('div', 'sr-detail-links');
    for (const link of card.links) {
      if (link.kind === 'report') {
        const { worker } = link;
        links.append(this.control('sr-link', `report-${worker}`, t('speedrun.link.report', { worker }), () => this.host.openWorker(worker) || this.say(t('speedrun.link.gone', { worker }))));
      } else if (link.kind === 'url') {
        const { url } = link;
        const b = this.control('sr-link', `url-${url}`, url.replace(/^https?:\/\//, '').slice(0, 60), () => this.host.openUrl(url));
        b.title = url;
        links.append(b);
      }
    }
    if (links.childElementCount > 0) box.append(links);
    box.append(h('p', 'sr-note', [`#${card.id}`, card.topicTitle, card.worker, card.repo ? folderName(card.repo) : ''].filter(Boolean).join(' · ')));
    return box;
  }

  private hintNode(text: string): HTMLElement {
    const hint = h('p', 'sr-hint', text);
    hint.setAttribute('role', 'alert');
    return hint;
  }

  private recapTitle(): string {
    const n = this.questions.filter((c) => this.answerOf(c)).length;
    return n === 0 ? t('speedrun.recap.none') : tn('speedrun.recap', n, { total: this.questions.length });
  }

  /** One line a question, changed in place, and the one button that sends them all. */
  private recapNodes(gone: GoneAnswer[]): HTMLElement[] {
    const stage = h('div', 'sr-stage recap');
    const list = h('ul', 'sr-rows');
    list.append(...this.questions.map((c) => this.rowNode(c)));
    for (const { title, note, text, answered } of gone) {
      const row = h('li', 'sr-row gone');
      const line = h('div', 'sr-line');
      line.append(h('span', 'sr-line-title', title), h('span', 'sr-tag', t(answered ? 'speedrun.gone.answered' : 'speedrun.gone.short')));
      row.append(line);
      if (note) row.append(h('p', 'sr-line-sub', note));
      if (text) row.append(h('p', 'sr-kept', text));
      list.append(row);
    }
    stage.append(list);
    const foot = h('footer', 'sr-send');
    if (this.error) foot.append(this.hintNode(this.error));
    const back = this.control('sr-link', 'back', t('speedrun.back'), () => this.step(-1), '←');
    back.disabled = this.questions.length === 0;
    foot.append(back);
    if (this.questions.length === 0) foot.append(this.control('sr-primary', 'close', t('speedrun.close'), () => this.guarded(() => this.acknowledge()), '↵'));
    else {
      const go = this.control('sr-primary', 'send', t(this.sending ? 'speedrun.sending' : 'speedrun.send'), () => this.guarded(() => void this.send()), '↵');
      go.disabled = this.sending || !this.questions.some((c) => this.answerOf(c));
      foot.append(go);
    }
    return [this.top(h('h2', 'sr-title', this.recapTitle())), stage, foot];
  }

  private rowNode(card: DecisionCard): HTMLElement {
    const active = card.id === this.row;
    const row = h('li', active ? 'sr-row on' : 'sr-row');
    const answer = this.answerOf(card);
    const said = answer && saidOf(card, answer);
    const line = h('button', 'sr-line');
    line.type = 'button';
    line.dataset.k = `row-${card.id}`;
    line.disabled = this.sending;
    line.setAttribute('aria-expanded', String(active));
    line.append(h('span', 'sr-line-title', card.title));
    if (answer && commits(card, answer)) line.append(h('span', 'sr-tag final', t('speedrun.final')));
    // A named choice stands for itself; yes, no and the third answer keep the option or the words behind them below.
    const label = !said ? t('speedrun.passed') : said.as === 'choice' ? said.label : t(`speedrun.${said.as}` as Key);
    line.append(h('span', said ? `sr-said ${said.as}` : 'sr-said', label));
    line.addEventListener('click', () => !this.speechEnded() && this.pick(active ? null : card.id));
    row.append(line);
    const sub = said ? [said.as === 'choice' ? '' : said.label, said.text ? `« ${said.text} »` : ''].filter(Boolean).join(' ') : '';
    if (sub && !active) row.append(h('p', 'sr-line-sub', sub));
    if (active) {
      row.append(this.answersNode(card));
      if (this.open === card.id) row.append(this.wordsNode(card));
      if (this.hint) row.append(this.hintNode(this.hint));
    }
    return row;
  }

  private sentNodes(): HTMLElement[] {
    const left = this.questions.length;
    const more = left > 0 ? this.control('sr-primary', 'more', tn('speedrun.left', left), () => this.guarded(() => this.enter()), '↵') : h('p', 'sr-empty-sub', t('speedrun.empty.sub'));
    return [this.top(h('span')), this.restNode(tn('speedrun.sent', this.sentCount), more)];
  }

  private emptyNodes(): HTMLElement[] {
    return [this.top(h('span')), this.restNode(t('speedrun.empty'), h('p', 'sr-empty-sub', t('speedrun.empty.sub')))];
  }

  private restNode(title: string, below: HTMLElement): HTMLElement {
    const box = h('div', 'sr-empty');
    box.append(icon(ICONS.check, 'ico sr-empty-ico'), h('h2', 'sr-empty-title', title), below);
    return box;
  }

  /** A permission is answered where it is asked: here, only that one waits, and the way to it. */
  private asksNode(): HTMLElement {
    const [first] = this.asks;
    const line = h('div', 'sr-asks');
    const who = first.worker || t('speedrun.asks.master');
    line.append(h('span', '', tn('speedrun.asks', this.asks.length, { who })), this.control('sr-link', 'asks', t('speedrun.asks.see'), () => (first.worker ? void this.host.openWorker(first.worker) : this.peek(true))));
    return line;
  }
}
