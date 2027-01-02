import type { DecisionDetail, DecisionSubmitResult, HubApi } from '../shared/types';
import {
  DECISION_LIMITS,
  answerTo,
  answersOf,
  askedOf,
  byGroup,
  commits,
  draftOf,
  goneOf,
  groupOf,
  isActive,
  keptDrafts,
  parseDrafts,
  questionKey,
  questionsOf,
  waitingOf,
  replyKey,
  storedDrafts,
  tooLong,
  wordsOf,
  type AnswerDraft,
  type AnswerDrafts,
  type ClosedDecision,
  type DecisionAnswer,
  type DecisionCard,
  type DecisionOption,
  type GivenAnswer,
  type GoneAnswer,
} from '../shared/decisions';
import { createDictationUi, dictationReady, isDictating, startDictation, stopDictation, type DictationUi } from './dictation';
import { folderName, h, icon, ICONS, mark, setHidden, setText, setTitle } from './dom';
import { t, tn, type Key } from './i18n';

/** What the questions ask of the window around them. */
export interface SpeedrunHost {
  /** Shows a worker's conversation beside the questions; false when that worker is not there any more. */
  openWorker(name: string): boolean;
  openUrl(url: string): void;
  save(patch: { speedrun: boolean }): void;
  /** The conversation is in view again. */
  back(): void;
  /** The decisions already taken. */
  past(): void;
  /** Something is open over the window: the keys are not the questions'. */
  blocked(): boolean;
}

/** Where the answers wait until they are sent: they outlive the view, the window and the app. */
const DRAFTS_KEY = 'speedrunDrafts';
/** Right after something moved or came under the pointer, a second click or Enter was meant for what stood there. */
const GUARD_MS = 300;

/** Where the keys act: a question's row (its card's id) or the button that sends; null: nothing to answer. */
type Place = number | 'send' | null;

/** A line of the table. Without its `card`, the question went: `was` as it stood, `gone` what the user had for it. */
interface Row {
  key: string;
  id: number;
  /** Its topic: the lines of one stand together. */
  group: string;
  title: string;
  card: DecisionCard | null;
  was: DecisionCard | null;
  gone: GoneAnswer | null;
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

function readDrafts(): AnswerDrafts {
  try {
    return parseDrafts(localStorage.getItem(DRAFTS_KEY));
  } catch {
    return {};
  }
}

/** Puts these children in this order, touching only those that change: a field being typed in is never taken out. */
function sync(parent: HTMLElement, children: HTMLElement[]): void {
  const wanted = new Set<Element>(children);
  for (const el of [...parent.children]) if (!wanted.has(el)) el.remove();
  children.forEach((el, i) => {
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
  });
}

/**
 * The speedrun mode (docs/speedrun.md): in the master's pane, a table of the questions that wait instead of the
 * conversation, each with its answers in its row. Nothing leaves before one button sends every answer to the master in
 * one message.
 */
export class SpeedrunView {
  /** The switch, for the master's header; its badge counts what waits whether the mode is on or not. */
  readonly button = h('button', 'ph-settings ph-cap ph-speedrun');
  private readonly badge = h('b', 'ph-count');
  private readonly root = h('section', 'speedrun');
  private readonly body = h('div', 'sr-body');
  private readonly stage = h('div', 'sr-stage');
  private readonly list = h('ul', 'sr-rows');
  /** Says the question to a screen reader when the keys reach another one. */
  private readonly live = h('div', 'sr-live');
  private readonly peekCount = h('span', 'sr-peek-count');
  private on = false;
  private peeking = false;
  /** The table is open for a card the user came to answer, the mode off: it closes on the way back or once sent. */
  private visiting = false;
  /** The hub's state came: before it, a kept answer without its question is not gone, its question is not known yet. */
  private known = false;
  private questions: DecisionCard[] = [];
  /** The questions that went under the user's eyes: each keeps its line, so that no other moves. */
  private readonly ghosts = new Map<number, DecisionCard>();
  /** Where each topic stands in the table, for as long as it has a line there. */
  private readonly groups = new Map<string, number>();
  /** Questions that came above the one being answered: not passed over, never seen. */
  private readonly late = new Set<number>();
  /** The lines as last drawn: where one stood that left since. */
  private order: number[] = [];
  /** The queue as it was last given. */
  private state: [DecisionCard[], ClosedDecision[]] | null = null;
  /** The permission requests that wait: answered where they are asked, never here. */
  private asks: DecisionCard[] = [];
  private closed: ClosedDecision[] = [];
  private drafts = readDrafts();
  private at: Place = null;
  /** The card whose words field is open. */
  private open: number | null = null;
  /** The card whose words the field holds, open or not: a dictation still settles there after it closed. */
  private field: DecisionCard | null = null;
  /** What the field held when it opened: found again as it was, it says nothing new. */
  private opened = '';
  private readonly unfolded = new Set<number>();
  /** null: being read; 'failed': it could not be. */
  private readonly details = new Map<number, DecisionDetail | 'failed' | null>();
  /** The questions whose answer just left, until the hub's state says so too. */
  private readonly left = new Map<number, string>();
  /** The questions being sent. */
  private leaving = new Set<number>();
  private sending = false;
  /** The answers about to leave, as they stood when the user was asked to confirm those that cannot be undone. */
  private confirming = '';
  private sentCount = 0;
  private error = '';
  private hint: { id: number; text: string } | null = null;
  private movedAt = -GUARD_MS;
  /** The keys went elsewhere since the last redraw: that row comes into view, and is said. */
  private moved = false;
  private focusWords = false;
  /** One field for every question, so that neither the caret nor a dictation is lost. */
  private readonly input = h('textarea', 'sr-reply-input');
  private readonly words = h('div', 'sr-words');
  /** The composer's dictation, on that field: the same engine, settings and microphone. */
  private readonly voice: DictationUi;
  private drawn = '';
  /** What is on screen, by name, with the state it was drawn from: only what changed is drawn again. */
  private readonly pieces = new Map<string, { state: string; el: HTMLElement }>();
  private readonly used = new Set<string>();

  constructor(
    private readonly pane: HTMLElement,
    private readonly hub: HubApi,
    private readonly host: SpeedrunHost,
  ) {
    mark(this.button, 'nav.decisions');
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

    const cols = h('div', 'sr-cols');
    cols.setAttribute('aria-hidden', 'true');
    cols.append(h('span', '', t('speedrun.col.topic')), h('span', '', t('speedrun.col.question')), h('span', '', t('speedrun.col.answer')));
    this.stage.append(cols, this.list);

    this.live.setAttribute('aria-live', 'polite');
    this.root.tabIndex = -1;
    this.root.setAttribute('aria-label', t('speedrun.title'));
    this.root.append(bar, this.body, this.live);
    pane.prepend(this.root);

    this.input.rows = 2;
    this.input.placeholder = t('speedrun.words');
    this.input.setAttribute('aria-label', t('speedrun.words'));
    this.input.addEventListener('keydown', (e) => this.wordsKey(e));
    this.input.addEventListener('input', () => this.typed());
    this.voice = createDictationUi({
      input: this.input,
      terms: () => this.terms(),
      note: (text) => this.say(this.open, text),
      changed: () => this.typed(),
      refocus: () => this.covering && this.open !== null,
    });
    // The composer's button, with words: what it does, then what it is doing, as its colour says.
    this.voice.button.classList.add('sr-mic');
    this.voice.button.append(h('span', 'sr-mic-idle', t('dictation.label')), h('span', 'sr-mic-on', t('dictation.listening')), h('span', 'sr-mic-wait', t('dictation.transcribing')));
    const foot = h('div', 'sr-words-bar');
    foot.append(this.voice.button, this.control('sr-ok', 'words', t('speedrun.words.keep'), () => this.guarded(() => this.keepWords(false)), '↵'));
    this.words.append(this.voice.field, foot);

    // Away from the window nobody is answering: the lines kept only to hold the others still can go.
    window.addEventListener('blur', () => {
      if (this.ghosts.size === 0) return;
      this.sweep();
      this.render();
    });
  }

  /** The mode as the settings kept it. */
  restore(on: boolean): void {
    this.on = on;
    this.apply();
  }

  /** Whether the questions stand where the master's conversation is. */
  get covering(): boolean {
    return (this.on && !this.peeking) || this.visiting;
  }

  /** The table on this card's line, from the conversation: the mode stays as the user set it. */
  show(id: number): void {
    if (!this.covering) {
      if (this.on) this.peeking = false;
      else this.visiting = true;
      this.sentCount = 0;
      this.sweep();
    }
    if (this.questions.some((c) => c.id === id)) this.go(id);
    this.apply();
    this.focusRoot();
  }

  /** The master's conversation comes in view: something was just put in its message field. */
  uncover(): void {
    if (this.covering) this.peek(true);
  }

  /** Back to the conversation the user came from. */
  private leave(): void {
    this.visiting = false;
    this.sweep();
    this.apply();
    this.host.back();
  }

  toggle(): void {
    if (this.visiting) return this.leave();
    this.on = !this.on;
    this.peeking = false;
    this.host.save({ speedrun: this.on });
    this.sentCount = 0;
    this.confirming = '';
    this.sweep();
    this.apply();
    if (this.on) this.focusRoot();
  }

  /** The queue's cards at each state of the hub. */
  update(cards: DecisionCard[], closed: ClosedDecision[]): void {
    // The hub's state comes many times a second; the queue in it is the very same until a card changes.
    if (this.state?.[0] === cards && this.state[1] === closed) return;
    this.state = [cards, closed];
    const waiting = questionsOf(cards);
    const waits = (id: number, asked: string) => waiting.some((c) => c.id === id && askedOf(c) === asked);
    for (const [id, asked] of this.left) if (!waits(id, asked)) this.left.delete(id);
    const seen = this.covering && document.hasFocus();
    for (const c of this.questions) {
      if (waits(c.id, askedOf(c)) || this.leaving.has(c.id)) continue;
      const stays = seen || this.open === c.id || !!draftOf(this.drafts, c);
      if (stays) this.ghosts.set(c.id, c);
      // Its line, or the detail open under it, goes: the lines below move up.
      if (this.unfolded.delete(c.id) || !stays) this.movedAt = performance.now();
    }
    for (const [id, c] of this.ghosts) if (waits(id, askedOf(c))) this.ghosts.delete(id);
    const had = new Set(this.questions.map((c) => c.id));
    this.questions = waiting.filter((c) => !this.left.has(c.id));
    this.arrange();
    if (typeof this.at === 'number') for (const c of this.around(this.at).above) if (!had.has(c.id)) this.late.add(c.id);
    for (const id of this.late) if (!this.questions.some((c) => c.id === id)) this.late.delete(id);
    this.asks = cards.filter((c) => isActive(c) && c.source === 'permission');
    this.closed = closed;
    this.known = true;
    this.keep(keptDrafts(this.drafts, this.questions, closed));
    const n = this.questions.length;
    const pending = waitingOf(cards).filter((c) => !this.left.has(c.id)).length;
    setText(this.badge, String(pending));
    setHidden(this.badge, pending === 0);
    setTitle(this.button, pending > 0 ? `${t('speedrun.button.title')} · ${tn('topics.waiting', pending)}` : t('speedrun.button.title'));
    setText(this.peekCount, n > 0 ? tn('speedrun.count', n) : t('speedrun.empty'));
    this.render();
  }

  /** A key pressed anywhere in the window; true when it was the questions'. */
  key(e: KeyboardEvent): boolean {
    if ((!this.on && !this.visiting) || e.ctrlKey || e.metaKey || e.altKey || this.host.blocked() || typing(e.target)) return false;
    const k = /^(?:Digit|Numpad)([1-4])$/.exec(e.code)?.[1] ?? e.key.toLowerCase();
    if (this.peeking) {
      // The conversation is in view: only the way back is the questions' (Escape stops the master's turn there).
      if (k !== 'm') return false;
      if (!e.repeat) this.peek(false);
      e.preventDefault();
      return true;
    }
    // A button that has the focus answers to its own keys; held, it presses once.
    if ((k === 'enter' || k === ' ') && e.target instanceof HTMLButtonElement) {
      if (!e.repeat || !this.root.contains(e.target)) return false;
    } else if (k === 'enter' && e.target !== document.body && !this.root.contains(e.target as Node)) return false;
    else if (!this.takesKey(k, e)) return false;
    e.preventDefault();
    return true;
  }

  private takesKey(k: string, e: KeyboardEvent): boolean {
    const card = this.current();
    const does = questionKey(card ? answersOf(card) : { shape: 'open', rest: [] }, k);
    if (does?.do === 'up' || does?.do === 'down') return this.step(does.do === 'down' ? 1 : -1), true;
    if (e.repeat) return false;
    if (k === 'm') return this.peek(true), true;
    if (k === 'escape') return this.closeOne();
    if (k === 'enter') return this.enter(), true;
    if (!card || !does) return false;
    if (does.do === 'answer') this.answer(card, does.option, true);
    else if (does.do === 'other') this.openWords(card);
    else if (does.do === 'voice') this.dictate(card, e.code);
    else this.toggleDetail(card);
    return true;
  }

  private guarded(run: () => void): void {
    if (performance.now() - this.movedAt >= GUARD_MS) run();
  }

  private focusRoot(): void {
    this.root.focus({ preventScroll: true });
  }

  private apply(): void {
    const shown = this.on || this.visiting;
    this.pane.classList.toggle('speedrun-on', shown);
    this.pane.classList.toggle('speedrun-peek', this.on && this.peeking);
    this.button.classList.toggle('on', shown);
    this.button.setAttribute('aria-pressed', String(shown));
    this.render();
    // The composer the keys were going to is hidden: they are the questions' from now on.
    if (this.covering && this.pane.contains(document.activeElement) && !this.root.contains(document.activeElement)) this.focusRoot();
  }

  private peek(on: boolean): void {
    if (this.visiting && on) return this.leave();
    if (!this.on || this.peeking === on) return;
    this.peeking = on;
    this.sweep();
    this.apply();
    if (!on) this.focusRoot();
  }

  // ---------- the rows, and where the keys act ----------

  private answerOf(card: DecisionCard): DecisionAnswer | null {
    return answerTo(this.drafts, card);
  }

  private answered(): DecisionCard[] {
    return this.questions.filter((c) => this.answerOf(c));
  }

  private gone(): GoneAnswer[] {
    return goneOf(this.drafts, this.questions, this.closed);
  }

  /** The questions in the order of their lines, which is the one the keys follow. */
  private arrange(): void {
    const place = new Map(this.rows().map((r, i) => [r.id, i]));
    this.questions.sort((a, b) => place.get(a.id)! - place.get(b.id)!);
  }

  /** The questions whose line is above this one, and those under it; its own may be gone. */
  private around(id: number): { above: DecisionCard[]; below: DecisionCard[] } {
    const now = this.rows().map((r) => r.id);
    const order = now.includes(id) ? now : this.order;
    const before = new Set(order.slice(0, order.lastIndexOf(id) + 1));
    return { above: this.questions.filter((c) => c.id !== id && before.has(c.id)), below: this.questions.filter((c) => !before.has(c.id)) };
  }

  /** By topic, then oldest first: a new question goes last of its topic, one that went keeps its place. */
  private rows(): Row[] {
    const live = new Set(this.questions.map((c) => c.id));
    const gone = new Map(this.gone().map((g) => [g.id, g]));
    const went = [...new Set([...this.ghosts.keys(), ...gone.keys()])].map((id): Row => {
      const was = this.ghosts.get(id) ?? null;
      return { key: live.has(id) ? `${id}-gone` : String(id), id, group: was ? groupOf(was) : '', title: was?.title ?? gone.get(id)?.title ?? '', card: null, was, gone: gone.get(id) ?? null };
    });
    const lines = [...went, ...this.questions.map((card): Row => ({ key: String(card.id), id: card.id, group: groupOf(card), title: card.title, card, was: null, gone: null }))];
    return byGroup(lines, this.groups);
  }

  /** The question the keys answer. */
  private current(): DecisionCard | null {
    return this.questions.find((c) => c.id === this.at) ?? null;
  }

  /** The first question without an answer under `id`, else one that came above meanwhile, else the button that sends what was answered. */
  private firstLeft(after = 0): Place {
    const unanswered = (c: DecisionCard) => !this.answerOf(c);
    const left = (after ? this.around(after).below : this.questions).find(unanswered) ?? this.questions.find((c) => this.late.has(c.id) && unanswered(c));
    return left?.id ?? (this.answered().length > 0 ? 'send' : (this.questions[0]?.id ?? null));
  }

  private go(at: Place): void {
    if (at === 'send' && this.at !== 'send') this.movedAt = performance.now();
    this.at = at;
    this.moved = true;
  }

  /** The lines kept for a question that went leave, except those where the user had something. */
  private sweep(): void {
    const kept = new Set(this.gone().map((g) => g.id));
    for (const id of this.ghosts.keys()) {
      if (kept.has(id) || this.open === id) continue;
      this.ghosts.delete(id);
      this.movedAt = performance.now();
    }
  }

  /** The user has read what became of these questions. */
  private dismiss(ids: number[]): void {
    if (this.speechEnded()) return;
    if (ids.includes(this.open ?? 0)) this.open = null;
    this.keep(Object.fromEntries(Object.entries(this.drafts).filter(([id]) => !ids.includes(Number(id)) || this.questions.some((c) => c.id === Number(id) && draftOf(this.drafts, c)))));
    for (const id of ids) this.ghosts.delete(id);
    this.movedAt = performance.now();
    this.render();
  }

  /** Nothing moves under a dictation: what was asked ends the speech, and its words settle first. */
  private speechEnded(): boolean {
    if (!isDictating(this.input)) return false;
    stopDictation(this.input);
    return true;
  }

  private step(by: 1 | -1): void {
    if (this.sending || this.speechEnded()) return;
    const at = this.at;
    const to =
      at === null ? this.questions[0]
      : at === 'send' ? (by === -1 ? this.questions.at(-1) : undefined)
      : by === 1 ? this.around(at).below[0]
      : this.around(at).above.at(-1);
    if (to) this.go(to.id);
    else if (by === 1 && this.answered().length > 0) this.go('send');
    else return;
    this.leaveWords();
    this.confirming = '';
    this.render();
    this.focusRoot();
  }

  /** Enter goes to the button that sends, then presses it: it never answers a question. */
  private enter(): void {
    if (this.sending || this.speechEnded()) return;
    if (this.at === 'send') return this.guarded(() => void this.send());
    if (this.questions.length === 0) return this.guarded(() => this.dismiss(this.rows().map((r) => r.id)));
    this.leaveWords();
    if (this.answered().length === 0) return;
    this.go('send');
    this.render();
  }

  /** Escape: the confirmation, then the words, then the row's detail. */
  private closeOne(): boolean {
    if (this.speechEnded()) return true;
    if (this.confirming) this.confirming = '';
    else if (this.open !== null) this.open = null;
    else if (typeof this.at !== 'number' || !this.unfolded.delete(this.at)) return false;
    this.movedAt = performance.now();
    this.hint = null;
    this.render();
    this.focusRoot();
    return true;
  }

  // ---------- answering ----------

  private keep(drafts: AnswerDrafts): void {
    const same = Object.keys(drafts).length === Object.keys(this.drafts).length && Object.entries(drafts).every(([id, d]) => this.drafts[Number(id)] === d);
    if (same) return;
    this.drafts = drafts;
    try {
      localStorage.setItem(DRAFTS_KEY, storedDrafts(drafts));
    } catch {
      // The storage is full or refused: the answers still live as long as the window.
    }
  }

  private write(card: DecisionCard, patch: Partial<AnswerDraft>): void {
    const was = draftOf(this.drafts, card) ?? { asked: askedOf(card), title: card.title, answer: null, text: '' };
    this.keep({ ...this.drafts, [card.id]: { ...was, ...patch } });
  }

  private isLive(card: DecisionCard): boolean {
    return this.questions.some((c) => c.id === card.id && askedOf(c) === askedOf(card));
  }

  /** The words typed so far are kept as they come; taken out of the field, they are taken out of the answer. */
  private typed(): void {
    const card = this.field;
    if (!card) return;
    const text = this.input.value;
    const was = this.answerOf(card);
    const emptied = !text.trim() && !!was && !!wordsOf(was);
    this.write(card, { text, ...(emptied ? { answer: was.kind === 'reply' ? null : { kind: 'choose', option: was.option } } : {}) });
    if (emptied || this.open !== card.id) this.render();
  }

  /** One of the card's options, with the words of its open field if any. By key, the next question without an answer follows. */
  private answer(card: DecisionCard, option: string, next: boolean): void {
    if (this.sending || this.speechEnded()) return;
    const words = this.open === card.id ? this.input.value.trim() : '';
    if (tooLong(words)) return this.sayTooLong(card);
    if (this.open === card.id) this.shut();
    else this.leaveWords();
    this.write(card, { answer: { kind: 'choose', option, ...(words ? { reply: words } : {}) } });
    this.answeredAt(card, next);
  }

  private answeredAt(card: DecisionCard, next: boolean): void {
    this.sentCount = 0;
    this.error = '';
    this.hint = null;
    this.confirming = '';
    if (next) this.go(this.firstLeft(card.id));
    else this.at = card.id;
    this.render();
    if (next) this.focusRoot();
  }

  /** The words of the field are the answer. */
  private keepWords(next: boolean): void {
    const card = this.field;
    if (!card || this.open === null || this.sending || this.speechEnded()) return;
    if (this.isLive(card) && !this.input.value.trim()) return this.input.focus();
    if (tooLong(this.input.value)) return this.sayTooLong(card);
    if (this.isLive(card)) this.write(card, { answer: { kind: 'reply', text: this.input.value.trim() } });
    this.shut();
    this.answeredAt(card, next);
    this.focusRoot();
  }

  /** The field closes because the user went on elsewhere: what they wrote there is their answer, for them to see. */
  private leaveWords(): boolean {
    const card = this.field;
    if (this.open === null || !card) return false;
    const text = this.input.value.trim();
    const wrote = text !== '' && text !== this.opened && this.isLive(card) && !tooLong(text);
    if (wrote) this.write(card, { answer: { kind: 'reply', text } });
    this.shut();
    return wrote;
  }

  private shut(): void {
    this.open = null;
    this.movedAt = performance.now();
  }

  private openWords(card: DecisionCard): void {
    if (this.sending || (this.open !== card.id && this.speechEnded())) return;
    if (this.open === card.id) return this.input.focus();
    this.leaveWords();
    this.at = card.id;
    this.open = card.id;
    this.field = card;
    this.input.value = draftOf(this.drafts, card)?.text ?? '';
    this.opened = this.input.value.trim();
    this.focusWords = true;
    this.moved = true;
    this.hint = null;
    this.confirming = '';
    this.movedAt = performance.now();
    this.render();
  }

  /** V: the field opens and the microphone with it. `key`: its code, still down: held, its release ends the speech. */
  private dictate(card: DecisionCard, key?: string): void {
    if (this.speechEnded() || this.sending) return;
    this.openWords(card);
    const started = startDictation(this.input, key);
    if (started !== 'started') this.say(card.id, t(started === 'off' ? 'speedrun.voice.off' : 'speedrun.voice.busy'));
  }

  private wordsKey(e: KeyboardEvent): void {
    const dictating = isDictating(this.input);
    const does = replyKey(e, dictating);
    if (does) {
      e.preventDefault();
      if (does === 'close') {
        e.stopPropagation();
        this.closeOne();
      } else if (does === 'end-speech') stopDictation(this.input);
      else if (does === 'answer') this.keepWords(true);
      return;
    }
    // An empty field has no use for the arrows: they go where they go outside of it.
    if (dictating || this.input.value !== '' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    this.step(e.key === 'ArrowDown' ? 1 : -1);
    e.preventDefault();
  }

  /** Names the dictation should favour: those of the question. */
  private terms(): string[] {
    const card = this.field;
    return card ? [card.worker, card.repo ? folderName(card.repo) : '', card.topicTitle].filter(Boolean) : [];
  }

  private say(id: number | null, text: string): void {
    if (id === null) return;
    this.hint = { id, text };
    this.render();
  }

  /** The words stay in the field, for the user to shorten. */
  private sayTooLong(card: DecisionCard): void {
    const fmt = (n: number) => n.toLocaleString(document.documentElement.lang || undefined);
    this.say(card.id, t('speedrun.tooLong', { n: fmt(this.input.value.trim().length), max: fmt(DECISION_LIMITS.reply) }));
  }

  private toggleDetail(card: DecisionCard): void {
    this.movedAt = performance.now();
    this.at = card.id;
    this.moved = true;
    if (this.unfolded.delete(card.id)) return this.render();
    this.unfolded.add(card.id);
    // Read again each time: the diff of a branch at work moves.
    if (!this.details.has(card.id)) this.details.set(card.id, null);
    void this.hub
      .decisionDetail(card.id)
      .catch(() => null)
      .then((detail) => {
        this.details.set(card.id, detail ?? 'failed');
        this.render();
      });
    this.render();
  }

  // ---------- sending ----------

  private given(): GivenAnswer[] {
    return this.questions.flatMap((c) => {
      const answer = this.answerOf(c);
      return answer ? [{ id: c.id, asked: askedOf(c), answer }] : [];
    });
  }

  /** The answers that go ahead with something that cannot be undone. */
  private finals(): DecisionCard[] {
    return this.questions.filter((c) => {
      const answer = this.answerOf(c);
      return !!answer && commits(c, answer);
    });
  }

  /** Every answer, in one message. Nothing is forgotten before the hub says the master has it. */
  private async send(): Promise<void> {
    if (this.sending || this.speechEnded()) return;
    // Words too long to be an answer would go with the question they were written for.
    const long = this.questions.find((c) => (this.open === c.id || this.answerOf(c)) && tooLong(draftOf(this.drafts, c)?.text ?? ''));
    if (long) {
      this.openWords(long);
      return this.sayTooLong(long);
    }
    this.go('send');
    this.error = '';
    // Words written in the open field and not confirmed: they join the answers first, so that what leaves was read there.
    if (this.leaveWords()) {
      this.error = t('speedrun.noted');
      this.confirming = '';
      return this.render();
    }
    const given = this.given();
    if (given.length === 0) return this.render();
    const asked = JSON.stringify(given);
    if (this.finals().length > 0 && this.confirming !== asked) {
      this.confirming = asked;
      this.movedAt = performance.now();
      return this.render();
    }
    this.confirming = '';
    this.sending = true;
    this.leaving = new Set(given.map((g) => g.id));
    const seen = this.gone().filter((g) => !g.text).map((g) => g.id);
    this.render();
    let result: DecisionSubmitResult;
    try {
      result = await this.hub.decisionsSubmit(given);
    } catch {
      result = { ok: false, error: 'failed' };
    }
    this.sending = false;
    this.leaving.clear();
    if (result.ok) {
      const done = new Set([...given.map((g) => g.id), ...seen]);
      for (const { id, asked } of given) this.left.set(id, asked);
      this.questions = this.questions.filter((c) => !this.left.has(c.id));
      this.keep(Object.fromEntries(Object.entries(this.drafts).filter(([id]) => !done.has(Number(id)))));
      this.sentCount = given.length;
      this.sweep();
      this.go(this.firstLeft());
      this.movedAt = performance.now();
      if (this.visiting) return this.leave();
    } else this.error = result.error === 'failed' ? t('speedrun.err.failed', { detail: result.detail ?? '' }).trim() : t('speedrun.err.changed');
    this.render();
  }

  // ---------- drawing ----------

  private render(): void {
    if (!this.covering) stopDictation(this.input);
    if ((!this.on && !this.visiting) || !this.known) return;
    const rows = this.rows();
    if (this.open !== null && !rows.some((r) => r.id === this.open)) {
      stopDictation(this.input);
      this.open = null;
    }
    if (this.confirming && this.confirming !== JSON.stringify(this.given())) this.confirming = '';
    // The row the keys were on left: the next one, without a word from the user, takes nothing else.
    if (this.at === null || (typeof this.at === 'number' && !rows.some((r) => r.id === this.at))) this.at = this.firstLeft(this.at ?? 0);
    if (this.at === 'send' && !this.sending && this.answered().length === 0) this.at = this.firstLeft();
    this.order = rows.map((r) => r.id);
    if (typeof this.at === 'number') this.late.delete(this.at);
    // Redrawn only when something changed: a click, a selection or a scrolled detail stay where they are meanwhile.
    const drawn = JSON.stringify([
      rows.map((r) => [r, r.card && this.answerOf(r.card), !r.card && this.noteOf(r), this.unfolded.has(r.id) && (this.details.get(r.id) ?? null)]),
      [...this.unfolded], this.at, this.open, this.sending, this.error, this.hint, this.confirming, this.sentCount, this.asks.map((c) => c.worker), dictationReady(),
    ]);
    if (drawn === this.drawn && !this.moved) return;
    this.drawn = drawn;

    const focused = document.activeElement;
    const inside = focused instanceof HTMLElement && this.root.contains(focused);
    const caret = [this.input.selectionStart, this.input.selectionEnd] as const;
    // What the user is on stays under their eyes and their pointer, whatever changes above it.
    const still = this.words.closest('.sr-row') ?? this.list.querySelector('.sr-row:hover') ?? this.list.querySelector('.sr-row.on');
    const top = still?.getBoundingClientRect().top ?? 0;

    this.used.clear();
    if (rows.length > 0) sync(this.list, rows.map((r, i) => this.rowNode(r, i === 0 || r.group !== rows[i - 1].group)));
    const asks = this.asks.length > 0 ? [this.asksNode()] : [];
    sync(this.body, rows.length > 0 ? [this.topNode(), this.stage, this.footNode(), ...asks] : [this.topNode(), this.restNode(), ...asks]);
    for (const name of [...this.pieces.keys()]) if (!this.used.has(name)) this.pieces.delete(name);

    if (still?.isConnected) {
      this.stage.scrollTop += still.getBoundingClientRect().top - top;
      // Nothing to scroll that far: a question that came above moved it.
      if (Math.abs(still.getBoundingClientRect().top - top) > 1) this.movedAt = performance.now();
    }
    if (this.moved) {
      if (typeof this.at === 'number') this.list.querySelector('.sr-row.on')?.scrollIntoView({ block: 'nearest' });
      setText(this.live, this.said());
    }
    if (this.open !== null && this.focusWords) {
      this.input.focus({ preventScroll: true });
      this.input.setSelectionRange(this.input.value.length, this.input.value.length);
    } else if (inside && document.activeElement !== focused) {
      const again = focused.dataset.k && this.body.querySelector<HTMLElement>(`[data-k="${CSS.escape(focused.dataset.k)}"]`);
      if (focused === this.input && this.input.isConnected) {
        this.input.focus({ preventScroll: true });
        this.input.setSelectionRange(...caret);
      } else if (again) again.focus({ preventScroll: true });
      else this.focusRoot();
    }
    this.focusWords = false;
    this.moved = false;
  }

  /** The element of this name, built again only when the state it shows changed. */
  private piece(name: string, state: unknown, build: () => HTMLElement): HTMLElement {
    this.used.add(name);
    const now = JSON.stringify(state);
    const kept = this.pieces.get(name);
    if (kept?.state === now) return kept.el;
    const el = build();
    this.pieces.set(name, { state: now, el });
    return el;
  }

  /** Where the keys are, in words. */
  private said(): string {
    const card = this.current();
    if (card) return `${t('speedrun.question', { n: this.questions.indexOf(card) + 1, total: this.questions.length })} ${card.title}`;
    return this.at === 'send' ? this.statusText() : this.sentCount > 0 ? tn('speedrun.sent', this.sentCount) : t('speedrun.empty');
  }

  /** A button of the view. `k` names it across redraws, for the focus. */
  private control(cls: string, k: string, label: string, run: () => void, key = ''): HTMLButtonElement {
    const b = h('button', cls);
    b.type = 'button';
    b.dataset.k = k;
    b.disabled = this.sending;
    b.append(h('span', 'sr-label', label));
    if (key) b.append(h('kbd', '', key));
    b.addEventListener('click', (e) => {
      run();
      // Clicked, it does not keep the keys: they stay the table's. Reached with Tab, it does.
      const now = document.activeElement;
      if (e.detail > 0 && (now === document.body || (now instanceof HTMLElement && now.dataset.k === k))) this.focusRoot();
    });
    return b;
  }

  private topNode(): HTMLElement {
    const n = this.questions.length;
    return this.piece('top', [n, this.sending], () => {
      const top = h('header', 'sr-top');
      const look = mark(this.control('sr-link', 'peek', t('speedrun.peek'), () => this.peek(true), 'M'), 'decisions.peek');
      look.title = t('speedrun.peek.title');
      const links = h('div', 'sr-top-links');
      links.append(mark(this.control('sr-link', 'past', t('past.title'), () => this.host.past()), 'decisions.past'), look);
      top.append(h('h2', 'sr-title', n > 0 ? tn('speedrun.count', n) : ''), links);
      return top;
    });
  }

  /** A line: the question and its answers, then what the user opened under it. `first`: of its topic. */
  private rowNode(row: Row, first: boolean): HTMLElement {
    const { key, id, card } = row;
    const li = this.piece(`row-${key}`, null, () => {
      const el = h('li', 'sr-row');
      el.addEventListener('click', () => {
        if (this.at === id || this.sending || !this.questions.some((c) => c.id === id)) return;
        this.at = id;
        this.render();
      });
      return el;
    });
    const here = this.at === id && key === String(id);
    li.classList.toggle('on', here);
    li.classList.toggle('gone', !card);
    li.classList.toggle('first', first);
    if (here) li.setAttribute('aria-current', 'true');
    else li.removeAttribute('aria-current');
    const open = this.open === id && key === String(id);
    const parts = [card ? this.questionNode(card, open) : this.goneNode(row, open)];
    if (open) parts.push(this.words);
    if (this.hint?.id === id && key === String(id)) parts.push(this.piece(`hint-${key}`, this.hint.text, () => this.hintNode(this.hint?.text ?? '')));
    if (card && this.unfolded.has(id)) parts.push(this.piece(`detail-${key}`, [card, this.details.get(id) ?? null, this.sending], () => this.detailNode(card)));
    sync(li, parts);
    return li;
  }

  private topicNode(card: DecisionCard | null): HTMLElement {
    const text = card?.topicTitle || (card?.repo ? folderName(card.repo) : '');
    const topic = h('div', 'sr-topic', text);
    if (text) topic.title = text;
    return topic;
  }

  private questionNode(card: DecisionCard, open: boolean): HTMLElement {
    const given = this.answerOf(card);
    return this.piece(`main-${card.id}`, [card, given, open, this.unfolded.has(card.id), this.sending], () => {
      const main = h('div', 'sr-main');
      const ask = h('div', 'sr-ask');
      ask.append(h('p', 'sr-question', card.title));
      if (card.context[0]) ask.append(h('p', 'sr-context', card.context[0]));
      const meta = h('div', 'sr-meta');
      const advised = card.options.find((o) => o.id === card.recommended)?.label;
      if (advised) {
        const advice = h('span', 'sr-advice', t('speedrun.advice', { option: advised }));
        if (card.reason) advice.title = card.reason;
        meta.append(advice);
      }
      if (given && commits(card, given)) meta.append(h('span', 'sr-tag final', t('speedrun.final')));
      const detail = mark(this.control('sr-link', `detail-${card.id}`, t('speedrun.detail'), () => this.guarded(() => this.toggleDetail(card)), 'D'), 'decisions.detail');
      detail.setAttribute('aria-expanded', String(this.unfolded.has(card.id)));
      meta.append(detail);
      ask.append(meta);
      const words = given && !open ? wordsOf(given) : '';
      if (words) ask.append(h('p', 'sr-mine', `« ${words} »`));
      main.append(this.topicNode(card), ask, this.answersNode(card, given, open));
      return main;
    });
  }

  /** Every answer the card offers, each with its key; the one given is filled. */
  private answersNode(card: DecisionCard, given: DecisionAnswer | null, open: boolean): HTMLElement {
    const { shape, yes, no, rest } = answersOf(card);
    const box = h('div', `sr-answers ${shape}`);
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', card.title);
    const button = (as: string, label: string, key: string, on: boolean, sub: string, run: () => void) => {
      const b = mark(this.control(`sr-answer ${as}`, `answer-${card.id}-${key}`, label, () => this.guarded(run), key), 'decisions.answer');
      b.setAttribute('aria-pressed', String(on));
      if (sub) {
        const line = h('span', 'sr-sub', sub);
        line.title = sub;
        b.append(line);
      }
      box.append(b);
      return b;
    };
    const option = (as: string, o: DecisionOption, key: string, label = o.label) =>
      button(as, label, key, given?.kind === 'choose' && given.option === o.id, label === o.label || o.role ? '' : o.label, () => this.answer(card, o.id, false));
    if (yes) option('yes', yes, 'O', t(shape === 'todo' ? 'speedrun.done' : 'speedrun.yes'));
    if (no) option('no', no, 'N', t('speedrun.no'));
    rest.forEach((o, i) => option('choice', o, String(i + 1)));
    const other = button('other', t(shape === 'open' ? 'speedrun.reply' : 'speedrun.other'), 'A', given?.kind === 'reply', '', () => this.openWords(card));
    other.setAttribute('aria-expanded', String(open));
    return box;
  }

  private noteOf(row: Row): { tag: string; note: string } {
    const was = this.closed.find((c) => c.id === row.id);
    return { tag: t(was?.status === 'decided' ? 'speedrun.gone.answered' : 'speedrun.gone.short'), note: was?.note || t('speedrun.gone') };
  }

  /** The line of a question that went, as tall as it was: it says why, and gives back what the user wrote. */
  private goneNode(row: Row, open: boolean): HTMLElement {
    const { tag, note } = this.noteOf(row);
    const name = `main-${row.key}`;
    return this.piece(name, [row, tag, note, open, this.sending], () => {
      const main = h('div', 'sr-main');
      const height = this.pieces.get(name)?.el.offsetHeight ?? 0;
      if (height > 0) main.style.minHeight = `${height}px`;
      const ask = h('div', 'sr-ask');
      ask.append(h('p', 'sr-question', row.title));
      if (row.was?.context[0]) ask.append(h('p', 'sr-context', row.was.context[0]));
      const meta = h('div', 'sr-meta');
      meta.append(h('span', 'sr-tag', tag), h('span', 'sr-note', note));
      ask.append(meta);
      if (row.gone?.text && !open) ask.append(h('p', 'sr-kept', row.gone.text));
      const box = h('div', 'sr-answers');
      box.append(this.control('sr-answer', `close-${row.id}`, t('speedrun.close'), () => this.guarded(() => this.dismiss([row.id]))));
      main.append(this.topicNode(row.was), ask, box);
      return main;
    });
  }

  /** What explains the question, on demand: the only place where the reason, the worker and the repo are named. */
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
        links.append(this.control('sr-link', `report-${card.id}-${worker}`, t('speedrun.link.report', { worker }), () => this.host.openWorker(worker) || this.say(card.id, t('speedrun.link.gone', { worker }))));
      } else if (link.kind === 'url') {
        const { url } = link;
        const b = this.control('sr-link', `url-${card.id}-${url}`, url.replace(/^https?:\/\//, '').slice(0, 60), () => this.host.openUrl(url));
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

  private statusText(): string {
    const n = this.answered().length;
    if (n > 0) return tn('speedrun.recap', n, { total: this.questions.length });
    return this.sentCount > 0 ? tn('speedrun.sent', this.sentCount) : this.questions.length > 0 ? t('speedrun.recap.none') : '';
  }

  /** How many answers are ready, and the one button that sends them all; before what cannot be undone, it asks once more. */
  private footNode(): HTMLElement {
    const status = this.statusText();
    const asking = this.confirming !== '';
    const finals = asking ? this.finals().map((c) => c.title) : [];
    const left = this.questions.length;
    const ready = this.answered().length > 0;
    return this.piece('foot', [status, finals, asking, left === 0, ready, this.at === 'send', this.sending, this.error], () => {
      const foot = h('footer', asking ? 'sr-send asking' : 'sr-send');
      if (this.error) foot.append(this.hintNode(this.error));
      if (asking) {
        const box = h('div', 'sr-confirm');
        box.setAttribute('role', 'alert');
        box.append(h('p', '', tn('speedrun.confirm', finals.length)), ...finals.map((title) => h('p', 'sr-confirm-title', title)));
        foot.append(box);
      }
      foot.append(h('span', 'sr-count', status));
      if (left === 0) foot.append(this.control('sr-primary', 'close-all', t('speedrun.close'), () => this.guarded(() => this.dismiss(this.rows().map((r) => r.id))), '↵'));
      else {
        if (asking) foot.append(this.control('sr-link', 'back', t('speedrun.confirm.back'), () => this.closeOne(), t('speedrun.key.esc')));
        const go = this.control('sr-primary', 'send', t(this.sending ? 'speedrun.sending' : asking ? 'speedrun.confirm.send' : 'speedrun.send'), () => this.guarded(() => void this.send()), '↵');
        mark(go, 'decisions.send');
        go.classList.toggle('on', this.at === 'send');
        go.disabled = this.sending || !(ready || this.open !== null);
        foot.append(go);
      }
      return foot;
    });
  }

  /** Nothing to answer: what just left, or nothing at all. */
  private restNode(): HTMLElement {
    const title = this.sentCount > 0 ? tn('speedrun.sent', this.sentCount) : t('speedrun.empty');
    return this.piece('rest', title, () => {
      const box = h('div', 'sr-empty');
      box.append(icon(ICONS.check, 'ico sr-empty-ico'), h('h2', 'sr-empty-title', title), h('p', 'sr-empty-sub', t('speedrun.empty.sub')));
      return box;
    });
  }

  /** A permission is answered where it is asked: here, only that one waits, and the way to it. */
  private asksNode(): HTMLElement {
    const [first] = this.asks;
    return this.piece('asks', [this.asks.length, first.worker], () => {
      const line = h('div', 'sr-asks');
      const who = first.worker || t('speedrun.asks.master');
      line.append(h('span', '', tn('speedrun.asks', this.asks.length, { who })), this.control('sr-link', 'asks', t('speedrun.asks.see'), () => (first.worker ? void this.host.openWorker(first.worker) : this.peek(true))));
      return line;
    });
  }
}
