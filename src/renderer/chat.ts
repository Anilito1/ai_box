import DOMPurify from 'dompurify';
import { marked, Renderer } from 'marked';
import { LOCAL_FILE_PREFIX, localFilePath } from '../shared/localFiles';
import { decorateLocalFiles } from './localFiles';
import { decorateMedia, mediaCard, type MediaHost } from './media';
import { mediaType } from '../shared/media';
import {
  ATTACH_LIMITS,
  base64Bytes,
  MENU_MODES,
  type AccountBadge,
  type ChatItem,
  type Effort,
  type Mode,
  type HubApi,
  type ModelOption,
  type ProviderBadge,
  type SessionView,
  isNoticeAct,
} from '../shared/types';
import { FILE_LIMITS, fitsMessage, formatSize, type FileInput } from '../shared/attachments';
import { questionsOf, type DecisionCard } from '../shared/decisions';
import type { AutonomyState } from '../shared/autonomy';
import { chatRows, foldsReport, isRun, isStep, toolsOf, type ChatRow } from '../shared/chatRows';
import { canSend } from '../shared/dictation';
import { HistoryCursor, sentMessages, wantsHistory } from '../shared/inputHistory';
import { effortsFor, splitRecent } from '../shared/models';
import { modelKey } from '../shared/news';
import { hiddenStep, madeFiles } from '../shared/quietView';
import { isProviderId } from '../shared/providers';
import { asFile, fileChip, fileInput, toAttachment, type Attachment } from './attachments';
import { Avatar } from './avatar';
import { cliUpdateBox } from './cliUpdate';
import { clockText, copyButton, displayName, failed, fmtPct, fmtTokens, h, icon, ICONS, level, mark, oneLine, openLightbox, openMenu, setClass, setHidden, setText, setTitle, statusDot, statusLabel, techDetails } from './dom';
import { backHint, decidedText, pickedByHand } from './decided';
import { cancelDictation, createDictationUi, isAwaited, isDictating, isSending, leaveDictation, returnDictation, sendDictation, stopDictation } from './dictation';
import { openFileActions, type FileOpener } from './fileActions';
import { effortLabel, LANG, PLATFORM, t, tn } from './i18n';
import { favoritePicker } from './favoritePicker';
import { mascotMark, sessionMascot } from './mascot';
import { FindBar } from './find';
import { Older } from './older';
import { shortcut } from './palette';
import { openSketch } from './sketch';
import { captureKeys, onCaptureState, startCapture } from './capture';
import { RemoteControl } from './remote';
import { SlashMenu } from './slash';
import { StepLine } from './stepLine';
import { Stream, type Place } from './stream';
import { noteKey, notePress } from './track';
import { draftKeyOf, draftSession } from './viewState';
import { activityOf, lastOf, stepOf, WorkingLine } from './working';

const linkRenderer = new Renderer();
const localHref = (href: string) => {
  let target = href;
  try { target = decodeURIComponent(target); } catch { /* Main rejects malformed paths. */ }
  const path = localFilePath(target);
  return (path === null ? href : LOCAL_FILE_PREFIX + encodeURIComponent(path)).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
};
linkRenderer.link = function (token) {
  return `<a href="${localHref(token.href)}">${this.parser.parseInline(token.tokens)}</a>`;
};
// An image the model writes (`![](…)`) is a link to it: a local file or a web address is shown by decorateMedia, after
// main's check or the user's click, never loaded by the page itself. Inline data stays an image.
linkRenderer.image = function (token) {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(token.href)) return Renderer.prototype.image.call(this, token);
  const label = (token.text || token.href.split(/[\\/]/).pop() || token.href).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<a href="${localHref(token.href)}">${label}</a>`;
};

// Model output is untrusted: no inline styles, app classes, data attributes or form controls, so it cannot overlay or mimic
// the app's own UI.
const markdown = (text: string): string =>
  DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, renderer: linkRenderer }), {
    FORBID_ATTR: ['style', 'class'],
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
  });

// Rendered Markdown by item, so switching back to a conversation or re-sending an unchanged item skips the parser.
/** Work done once an element first shows on screen (a closed step's body never does), then forgotten. */
const seenWork = new WeakMap<Element, () => void>();
const seen = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    seen.unobserve(e.target);
    seenWork.get(e.target)?.();
  }
}, { rootMargin: '200px' });
const whenSeen = (el: Element, work: () => void) => {
  seenWork.set(el, work);
  seen.observe(el);
};
const HTML_CACHE_MAX = 4000;
const htmlCache = new Map<string, { text: string; html: string }>();

function cachedMarkdown(key: string, text: string): string {
  const hit = htmlCache.get(key);
  if (hit?.text === text) return hit.html;
  const html = markdown(text);
  htmlCache.delete(key);
  htmlCache.set(key, { text, html });
  if (htmlCache.size > HTML_CACHE_MAX) htmlCache.delete(htmlCache.keys().next().value as string);
  return html;
}

/**
 * End of the reply's last finished block: what comes before it no longer changes as the reply streams. A block ends at
 * a blank line or a closing fence, once the next line starts flush left outside any fence (an indented line may still
 * belong to the block above: a list item's paragraph or code).
 */
function stableEnd(text: string): number {
  let end = 0;
  let candidate = -1;
  let fence = '';
  let at = 0;
  for (;;) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) return end; // The last line is still being written.
    const line = text.slice(at, nl);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
    if (fence) {
      // Closed by the same character, at least as long, with nothing after it.
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = '';
        candidate = nl + 1;
      }
    } else if (line.trim() === '') {
      candidate = nl + 1;
    } else {
      if (candidate >= 0 && !/^\s/.test(line)) end = candidate;
      candidate = -1;
      if (marker) fence = marker;
    }
    at = nl + 1;
  }
}

type Items = Map<string, ChatItem>;

const isMessage = (item: ChatItem) => !isStep(item);

/** Questions shown over the field; the table has them all. */
const ASKS_SHOWN = 3;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** What each button of the composer shows: its content is built again only when that changes, not at each render. */
const shownIn = new WeakMap<HTMLButtonElement, string>();
function setButton(button: HTMLButtonElement, key: string, content: () => Node[]): void {
  if (shownIn.get(button) === key) return;
  shownIn.set(button, key);
  button.replaceChildren(...content());
}

const modeLabel = (mode: Mode) => t(`mode.${mode}`);
/** The model menu's Favourites tab: never a provider's id (a slug starts with a letter). */
const FAVORITES_TAB = '*';
const modeHint = (mode: Mode) => (mode === 'dontAsk' ? '' : t(`modeHint.${mode}`));

/** One conversation panel: header, message stream and composer (VS Code extension layout). */
/** Who runs a session's model, as the app names them: the provider's label, else its account's name; '' when unknown. */
export function providerName(s: SessionView, accounts: AccountBadge[], providers: ProviderBadge[]): string {
  const badge = accounts.find((a) => a.id === s.account);
  return providers.find((p) => p.id === badge?.provider)?.label ?? badge?.name ?? '';
}

export class ChatView {
  private readonly head: { dot: HTMLSpanElement; name: HTMLSpanElement; status: HTMLSpanElement; mission: HTMLSpanElement; cwd: HTMLSpanElement };
  private readonly stream: Stream;
  private readonly empty: HTMLDivElement;
  private readonly input: HTMLTextAreaElement;
  private readonly modeBtn: HTMLButtonElement;
  private readonly modelBtn: HTMLButtonElement;
  private readonly ctx: { root: HTMLSpanElement; arc: SVGCircleElement; text: HTMLSpanElement };
  private readonly sendBtn: HTMLButtonElement;
  private readonly sketchBtn = h('button', 'cbtn cbtn-icon');
  private readonly micBtn: HTMLButtonElement;
  private readonly attachStrip = h('div', 'attachments');
  private readonly attachNote = h('div', 'attach-note');
  private readonly fileInput = h('input');
  private readonly working = new WorkingLine((url) => this.hub.openExternal(url), (id) => this.hub.analyze(id));
  private readonly slash: SlashMenu;
  private readonly remote: RemoteControl;
  /** The autonomy button, the master's pane only: the state last shown (see setAutonomy). */
  private readonly autonomyBtn = h('button', 'cbtn cbtn-icon cbtn-autonomy');
  private autonomyKey = '';
  private autonomyMinutes = 20;
  /** The session's Clawd, large, in the header of a panel that asks for one. */
  private readonly mascot: Avatar | null;
  /** Hidden steps: the one under way, under the mission. The master's is on its card (app.ts). */
  private readonly stepLine = new StepLine(h('div', 'ph-step step-line'));
  private showSteps = true;
  /** Where one was reading, by conversation and topic; none: at its end. */
  private readonly places = new Map<string, Place & { unread: boolean }>();
  /** Goes to the end of the conversation; says when messages came there meanwhile. */
  private readonly jump = h('button', 'chat-jump');
  private unread = false;
  /** The questions that wait for the user; those of the topic in view are shown over the field. */
  private cards: DecisionCard[] = [];
  private allCards: DecisionCard[] | null = null;
  private asksKey = '[]';
  private readonly asks = h('div', 'composer-asks');
  /** Leads to a question's answers. */
  onAnswer: (card: number) => void = () => undefined;
  /** The reply being streamed: its finished blocks stay put, only the block being written is redrawn. */
  private live: { id: string; stable: HTMLElement; tail: HTMLElement; source: string } | null = null;
  /** Where the arrow keys are in the messages sent here (see inputHistory). */
  private readonly history = new HistoryCursor();
  private readonly older: Older;
  private readonly find: FindBar;
  private olderById = new Map<string, ChatItem>();
  /** The steps, runs and long reports the user opened, by their id. */
  private readonly opened = new Set<string>();
  private readonly drafts = new Map<string, { text: string; attachments: Attachment[] }>();
  private attachments: Attachment[] = [];
  /** Images still being decoded or re-encoded: sending waits for them so none is dropped. */
  private preparing = 0;
  private submitting = false;
  /** Where the dictation asked to be sent was spoken; `gone`: the topics removed while its words were awaited. */
  private spoken: { id: string; topic: string | null; key: string; gone: string[] } | null = null;
  private noteTimer = 0;
  private session: SessionView | null = null;
  private items: Items | undefined;
  private models: ModelOption[] = [];
  /** The models of the accounts that list their own (Codex), by account id. */
  private catalogs: Record<string, ModelOption[]> = {};
  /** The providers, connected or not: what the provider button offers. */
  private providers: ProviderBadge[] = [];
  /** Accounts a worker can be moved to; the menu only shows with more than the usual one. */
  private accounts: AccountBadge[] = [];
  /** The master's topic shown (its items only) and written in; null: everything. */
  private topic: { id: string; title: string } | null = null;

  constructor(
    pane: HTMLElement,
    private readonly hub: HubApi,
    private readonly emptyText: string,
    /** Given for a panel that can be hidden: adds a close button to its header. */
    onClose?: () => void,
    mascot = false,
    /** Takes the place of the folder chip at the end of the header; the folder moves to the name's tooltip. */
    private readonly action?: HTMLElement,
    /** What one may ask, under the empty view's text: a click writes it in the composer. */
    private readonly examples: string[] = [],
  ) {
    this.mascot = mascot ? new Avatar('stage') : null;
    const head = h('div', this.mascot ? 'pane-head portrait' : 'pane-head');
    this.head = { dot: h('span', 'dot'), name: h('span', 'ph-name'), status: h('span', 'ph-status'), mission: h('span', 'ph-mission'), cwd: h('span', 'ph-cwd') };
    if (this.mascot) {
      // The mascot stands for the status dot; the mission gets a line of its own beside it.
      const title = h('div', 'ph-title');
      title.append(this.head.name, this.head.status, this.head.cwd);
      const text = h('div', 'ph-text');
      text.append(title, this.head.mission, this.stepLine.root);
      this.stepLine.root.hidden = true;
      head.append(this.mascot.root, text);
    } else {
      head.append(this.head.dot, this.head.name, this.head.status, this.head.mission, action ?? this.head.cwd);
    }
    if (onClose) {
      const close = mark(h('button', 'icon-btn ph-close'), 'chat.hide-worker');
      close.title = t('chat.hide');
      close.setAttribute('aria-label', close.title);
      close.append(icon(ICONS.remove));
      close.addEventListener('click', onClose);
      head.append(close);
    }

    this.empty = h('div', 'chat-empty');
    this.fillEmpty();
    this.older = new Older(
      hub,
      () => this.session && { id: this.session.id, topic: this.topic?.id ?? null },
      () => {
        this.stream.hold(() => this.stream.set(this.rows()));
        this.syncEmpty();
      },
    );
    const top = h('div', 'chat-top');
    top.append(this.older.root, this.empty);
    this.stream = new Stream(top, this.working.root, (row) => this.renderRow(row), () => this.syncJump());
    // The click rather than its "toggle" event, which comes later: the step may have been drawn again meanwhile.
    this.older.within(this.stream.root);
    this.stream.root.addEventListener('click', (e) => this.onToggle((e.target as HTMLElement).closest('summary')?.parentElement));
    this.stream.root.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest('a');
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute('href');
      // A double-click's second click opens nothing more (a keyboard Enter has no count).
      if (!href || e.detail > 1) return;
      if (href.startsWith(LOCAL_FILE_PREFIX) && this.session) {
        let path: string;
        try { path = decodeURIComponent(href.slice(LOCAL_FILE_PREFIX.length)); } catch { return; }
        const id = this.session.id;
        const act: FileOpener = (action, digest) => this.hub.openLocalFile(id, path, action, digest);
        void act(e.altKey ? 'reveal' : 'open').then((result) => {
          if (result.ok) return;
          // A script, a program, an unknown type, a protected path: what it is, and what can be done with it.
          if (result.error === 'choose') openFileActions(act, result.file);
          else this.attachError(t(`localFile.${result.error}`), 8000);
        }).catch(() => this.attachError(t('localFile.failed'), 8000));
      } else if (/^https?:\/\//i.test(href)) this.hub.openExternal(href);
    });

    // Grows with its text through CSS (field-sizing), without measuring on every keystroke.
    this.input = h('textarea', 'composer-input');
    this.input.rows = 1;
    this.slash = new SlashMenu(this.input, hub, {
      session: () => this.session,
      models: () => (this.session ? this.modelsFor(this.session) : this.models),
      openModelMenu: () => this.openModelMenu(),
      openModeMenu: (bypass) => this.openModeMenu(bypass),
      // A sentence on where to do it instead: longer to read than an attachment's error.
      note: (text) => this.attachError(text, 8000),
      clearText: () => {
        this.input.value = '';
        this.syncSend();
      },
      openRemote: () => this.remote.open(),
    });
    this.remote = new RemoteControl(hub, (s) => this.slash.askRemote(s));
    this.input.addEventListener('input', () => {
      this.syncSend();
      this.slash.update();
    });
    this.input.addEventListener('blur', () => this.slash.close());
    this.input.addEventListener('keydown', (e) => {
      const enter = e.key === 'Enter' && !e.shiftKey && !e.isComposing;
      // Words still being recognised: the menu and the history leave them alone, and Enter sends them once they are in.
      if (isDictating(this.input)) {
        if (enter) {
          e.preventDefault();
          if (e.repeat) return;
          noteKey(e, 'key.send');
          this.sendSpoken();
        }
        return;
      }
      if (this.slash.onKey(e)) return;
      if (this.browseHistory(e)) return;
      if (enter) {
        e.preventDefault();
        // A held key repeats: it must not send what a dictation has just settled.
        if (e.repeat) return;
        if (this.sendable()) noteKey(e, 'key.send');
        void this.submit();
      } else if (e.key === 'Escape' && this.isBusy()) {
        e.preventDefault();
        noteKey(e, 'key.stop');
        this.interrupt();
      }
    });
    this.input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      // An image copied from a page or a document may also carry text, which still pastes as usual. Files copied in the
      // explorer have a path: the text that comes with them (their names, in the Finder) is not pasted.
      if (!e.clipboardData?.getData('text/plain') || files.every((f) => this.hub.pathOf(f))) e.preventDefault();
      void this.addFiles(files);
    });

    this.fileInput.type = 'file';
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;
    this.fileInput.addEventListener('change', () => {
      void this.addFiles([...(this.fileInput.files ?? [])]);
      this.fileInput.value = '';
    });
    const attachBtn = mark(h('button', 'cbtn cbtn-icon'), 'composer.attach');
    attachBtn.title = t('chat.attach', { mod: PLATFORM === 'darwin' ? '⌘' : 'Ctrl' });
    attachBtn.setAttribute('aria-label', t('chat.attachShort'));
    attachBtn.append(icon(ICONS.attach));
    attachBtn.addEventListener('click', () => this.fileInput.click());
    mark(this.sketchBtn, 'composer.sketch');
    this.sketchBtn.title = t('sketch.button');
    this.sketchBtn.setAttribute('aria-label', t('sketch.title'));
    this.sketchBtn.setAttribute('aria-haspopup', 'dialog');
    this.sketchBtn.append(icon(ICONS.sketch));
    // The draft shown when the sketch is attached: the window is modal, so it is the one it was drawn for.
    this.sketchBtn.addEventListener('click', () =>
      openSketch(async (file, closed) => {
        const refused = await this.addFiles([file], closed);
        if (!refused && !closed()) this.input.focus();
        return refused;
      }),
    );
    this.attachStrip.hidden = true;
    this.attachNote.hidden = true;

    pane.dataset.drop = t('chat.drop');
    pane.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      pane.classList.add('drop-target');
    });
    pane.addEventListener('dragleave', (e) => {
      if (!pane.contains(e.relatedTarget as Node | null)) pane.classList.remove('drop-target');
    });
    pane.addEventListener('drop', (e) => {
      pane.classList.remove('drop-target');
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      // A folder comes as a file the app cannot read: said here rather than after sending.
      const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
      const files = items.flatMap((i) => (i.webkitGetAsEntry()?.isDirectory ? [] : [i.getAsFile()].filter((f) => f !== null)));
      if (files.length < items.length) this.attachError(t('chat.noFolders'), 8000);
      void this.addFiles(files);
      this.input.focus();
    });

    this.modeBtn = mark(h('button', 'cbtn'), 'composer.mode');
    this.modeBtn.addEventListener('click', () => this.openModeMenu());
    this.modelBtn = mark(h('button', 'cbtn cbtn-model'), 'composer.model');
    this.modelBtn.addEventListener('click', () => this.openModelMenu());
    // The same "/" menu as typing it, for those who look for the commands rather than know them.
    const slashBtn = mark(h('button', 'cbtn cbtn-icon cbtn-slash', '/'), 'composer.slash');
    slashBtn.title = t('slash.button');
    slashBtn.setAttribute('aria-label', t('slash.title'));
    slashBtn.setAttribute('aria-haspopup', 'listbox');
    // The field keeps the focus: the menu reads its keys.
    slashBtn.addEventListener('mousedown', (e) => e.preventDefault());
    slashBtn.addEventListener('click', () => isDictating(this.input) || this.slash.toggle());

    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('viewBox', '0 0 18 18');
    ring.setAttribute('class', 'ring');
    const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    const arc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    for (const c of [track, arc]) {
      c.setAttribute('cx', '9');
      c.setAttribute('cy', '9');
      c.setAttribute('r', '7');
    }
    track.setAttribute('class', 'ring-track');
    arc.setAttribute('class', 'ring-arc');
    ring.append(track, arc);
    const ctxRoot = h('span', 'ctx');
    const ctxText = h('span');
    ctxRoot.append(ring, ctxText);
    this.ctx = { root: ctxRoot, arc, text: ctxText };

    this.sendBtn = h('button', 'send');
    this.sendBtn.addEventListener('click', (e) => {
      if (isDictating(this.input)) return this.sendSpoken();
      // The second click of a double one never interrupts the turn the first one's message started.
      if (this.isBusy() && !this.hasContent()) return e.detail > 1 ? undefined : this.interrupt();
      void this.submit();
    });

    const voice = createDictationUi({
      input: this.input,
      terms: () => this.dictationTerms(),
      // Long enough to read: it may say that nothing was sent.
      note: (text) => this.attachError(text, 8000),
      changed: () => this.syncSend(),
    });
    // Autonomy check rounds, right of the "/" button and on the master's pane only: it turns them on and off.
    mark(this.autonomyBtn, 'composer.autonomy');
    this.autonomyBtn.hidden = true;
    this.autonomyBtn.type = 'button';
    this.autonomyBtn.append(icon(ICONS.autonomy));
    const captureBtn = h('button', 'cbtn cbtn-icon cbtn-capture');
    captureBtn.dataset.track = 'capture.start';
    captureBtn.hidden = true;
    captureBtn.setAttribute('aria-label', t('capture.title'));
    captureBtn.append(icon(ICONS.capture));
    captureBtn.addEventListener('click', () => void startCapture(this.session?.id ?? null));
    onCaptureState((state) => {
      captureBtn.hidden = !state.supported;
      const keys = captureKeys(state);
      captureBtn.title = t('capture.button') + (keys ? ` (${keys})` : '');
    });
    this.autonomyBtn.addEventListener('click', () => {
      const next = this.autonomyBtn.getAttribute('aria-pressed') !== 'true';
      this.setAutonomy({ enabled: next, minutes: this.autonomyMinutes, nextAt: null, pending: false, latest: false });
      void this.hub.saveSettings({ autonomy: { enabled: next } });
    });
    const bar = h('div', 'composer-bar');
    this.micBtn = voice.button;
    bar.append(attachBtn, this.sketchBtn, captureBtn, this.modeBtn, this.remote.chip, this.modelBtn, slashBtn, this.autonomyBtn, h('span', 'spacer'), ctxRoot, voice.button, this.sendBtn);
    const box = h('div', 'composer-box');
    box.append(this.slash.root, this.remote.panel, this.attachStrip, this.attachNote, this.slash.confirmation, voice.field, bar, this.fileInput);
    box.addEventListener('mousedown', (e) => {
      if (e.target === box) e.preventDefault();
    });
    box.addEventListener('click', (e) => {
      if (e.target === box) this.input.focus();
    });
    const composer = h('div', 'composer');
    mark(this.jump, 'chat.to-end');
    this.jump.type = 'button';
    this.jump.hidden = true;
    this.jump.append(icon(ICONS.chevron, 'ico small'), h('span'));
    this.jump.addEventListener('click', () => {
      this.stream.toEnd();
      this.input.focus();
    });
    this.asks.hidden = true;
    composer.append(this.jump, this.asks, box);

    this.find = new FindBar({
      items: () => this.listed(),
      older: () => this.older.more(),
      reveal: (id) => this.reveal(id),
      bring: (range) => this.stream.bring(range),
      leave: () => this.input.focus(),
    });
    pane.append(head, this.find.root, this.stream.root, composer);
  }

  get sessionId(): string | null {
    return this.session?.id ?? null;
  }

  /** The text being written, by session and topic (draftKey). */
  draftTexts(): Record<string, string> {
    const texts = Object.fromEntries([...this.drafts].map(([key, d]) => [key, d.text]));
    if (this.session) texts[this.draftKey()] = this.input.value;
    return Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== ''));
  }

  /** The drafts of a page that was loaded again: before its first session shows. */
  restoreDrafts(texts: Record<string, string>): void {
    for (const [key, text] of Object.entries(texts)) this.drafts.set(key, { text, attachments: [] });
  }

  /** Releases the drafts (and their images) of a session that no longer exists. */
  forget(id: string): void {
    if (this.spoken?.id === id && isAwaited(this.input)) cancelDictation(this.input);
    for (const key of this.drafts.keys()) if (draftSession(key) === id) this.drafts.delete(key);
    for (const key of this.places.keys()) if (key.startsWith(`${id}\n`)) this.places.delete(key);
    this.older.forget(id);
    for (const key of htmlCache.keys()) if (key.startsWith(`${id}\n`)) htmlCache.delete(key);
  }

  focus(): void {
    this.input.focus();
  }

  /** Shows only the items of one of the master's topics (null: all of them); what is sent then is written in it. */
  setTopic(topic: { id: string; title: string } | null): void {
    const changed = topic?.id !== this.topic?.id;
    if (changed) {
      this.keepPlace();
      this.keepDraft();
    }
    this.topic = topic;
    if (changed) this.openDraft();
    this.renderChrome();
    this.renderAsks();
    if (!changed) return;
    this.fillEmpty();
    this.open(this.items);
  }

  private fillEmpty(): void {
    this.empty.textContent = this.topic ? t('topics.empty', { title: this.topic.title }) : this.emptyText;
    if (this.topic || this.examples.length === 0) return;
    const row = h('div', 'chat-examples');
    for (const example of this.examples) {
      const b = h('button', 'btn small', example);
      b.addEventListener('click', () => this.useExample(example));
      row.append(b);
    }
    this.empty.append(row);
  }

  /** Written, never sent; what is already being written stays. */
  private useExample(example: string): void {
    const text = example.replace('…', '');
    if (!this.input.value.trim() || this.examples.some((other) => other.replace('…', '') === this.input.value)) {
      this.input.value = text;
      this.input.setSelectionRange(text.length, text.length);
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    this.input.focus();
  }

  /** The hub's cards at each of its states: the very same list until one changes. */
  setCards(cards: DecisionCard[]): void {
    if (cards === this.allCards) return;
    this.allCards = cards;
    const before = new Set(this.cards.map((c) => c.id));
    this.cards = questionsOf(cards);
    const now = new Set(this.cards.map((c) => c.id));
    for (const item of this.items?.values() ?? []) if (item.kind === 'notice' && item.card && before.has(item.card) !== now.has(item.card)) this.stream.update(item.id);
    this.renderAsks();
  }

  /** The questions of the topic in view, with the way to answer each. */
  private renderAsks(): void {
    const mine = this.topic ? this.cards.filter((c) => c.topic === this.topic?.id) : [];
    const key = JSON.stringify(mine.map((c) => [c.id, c.title]));
    if (key === this.asksKey) return;
    this.asksKey = key;
    this.asks.hidden = mine.length === 0;
    this.asks.replaceChildren(
      ...mine.slice(0, ASKS_SHOWN).map((c) => {
        const row = h('div', 'ask-row');
        const text = h('span', 'ask-text', c.title);
        text.title = c.title;
        row.append(text, this.answerButton(c));
        return row;
      }),
      ...(mine.length > ASKS_SHOWN ? [h('div', 'ask-more', tn('chat.moreAsks', mine.length - ASKS_SHOWN))] : []),
    );
  }

  private answerButton(card: DecisionCard): HTMLButtonElement {
    const btn = mark(h('button', 'btn small', t('chat.answer')), 'chat.answer');
    btn.type = 'button';
    btn.setAttribute('aria-label', `${t('chat.answer')} : ${card.title}`);
    btn.addEventListener('click', () => this.onAnswer(card.id));
    return btn;
  }

  private shows(item: ChatItem): boolean {
    return this.inTopic(item) && (this.showSteps || !hiddenStep(item, this.session?.role ?? 'master'));
  }

  /** The steps in the conversation, or out of it: they stay among its items, to come back where they were. */
  setShowSteps(on: boolean): void {
    if (on === this.showSteps) return;
    const place = this.stream.place();
    this.showSteps = this.working.showSteps = on;
    setHidden(this.stepLine.root, on);
    this.stepLine.clear();
    this.find.close();
    this.live = null;
    // Nearly every row changes: drawn afresh by boxes, as when the conversation opens.
    this.stream.clear();
    this.stream.set(this.rows());
    if (!place || !this.stream.goTo(place, true)) this.stream.toEnd();
    this.syncEmpty();
    this.syncWorking();
    this.syncJump();
    this.older.watch();
  }

  private inTopic(item: ChatItem): boolean {
    return !this.topic || item.topic === this.topic.id || !!item.also?.includes(this.topic.id);
  }

  /** Shows a session; switching to another one rebuilds the stream and restores its draft. */
  show(session: SessionView | undefined, items: Items | undefined, models: ModelOption[], accounts: AccountBadge[] = [], catalogs: Record<string, ModelOption[]> = {}, providers: ProviderBadge[] = []): void {
    this.models = models;
    this.providers = providers;
    this.catalogs = catalogs;
    this.accounts = accounts;
    const switched = (session?.id ?? null) !== this.sessionId;
    const previous = this.session;
    if (switched) {
      this.keepPlace();
      this.keepDraft();
    }
    this.session = session ?? null;
    this.items = items;
    if (!session) this.mascot?.dispose(); // Hidden panel: its Clawd leaves the stage.
    if (switched) {
      this.stepLine.clear();
      // Another conversation in the same panel: it fades in rather than replacing the last one in a flash.
      if (session && previous && !reducedMotion.matches) this.stream.root.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      this.openDraft();
      this.open(items);
    } else {
      const [was, now] = [previous?.waiting ?? [], session?.waiting ?? []];
      for (const id of new Set([...was, ...now])) if (was.includes(id) !== now.includes(id)) this.stream.update(id);
    }
    this.renderChrome();
    this.remote.update(this.session, switched);
    this.syncWorking();
  }

  private draftKey(): string {
    return draftKeyOf(this.sessionId ?? '', this.topic?.id ?? null);
  }

  /** Puts aside what is being written, before its conversation or its topic leaves the composer. A dictation ends with them,
   * unless it was asked to be sent. */
  private keepDraft(): void {
    leaveDictation(this.input);
    // A menu opened by its button holds the text it found: closed, it gives it back.
    this.slash.close();
    if (!this.session) return;
    if (this.input.value || this.attachments.length || this.preparing) this.drafts.set(this.draftKey(), { text: this.input.value, attachments: this.attachments });
    else this.drafts.delete(this.draftKey());
  }

  /** Back in the composer: what was being written in the conversation and the topic now in view. */
  private openDraft(): void {
    const draft = this.session ? this.drafts.get(this.draftKey()) : undefined;
    this.input.value = draft?.text ?? '';
    this.attachments = draft?.attachments ?? [];
    this.renderAttachments();
    this.slash.reset();
    this.history.reset();
    if (this.spoken?.key === this.draftKey()) returnDictation(this.input);
    this.syncSend();
  }

  /** One of the topics is gone (deleted, or its conversation cleared): what was being written in it joins the draft of all of them. */
  topicGone(topic: string): void {
    if (!this.session) return;
    const from = draftKeyOf(this.session.id, topic);
    // A dictation is still to settle into a draft: the drafts are merged once it has.
    if (this.spoken && isAwaited(this.input)) {
      this.spoken.gone.push(topic);
      return;
    }
    const draft = this.drafts.get(from);
    if (!draft) return;
    this.drafts.delete(from);
    if (!this.topic) this.keepDraft();
    const to = draftKeyOf(this.session.id, null);
    const all = this.drafts.get(to);
    const attachments = all?.attachments.length ? [...all.attachments, ...draft.attachments] : draft.attachments;
    if (attachments.length > ATTACH_LIMITS.count) this.attachError(t('chat.maxAttachments', { n: ATTACH_LIMITS.count }));
    this.drafts.set(to, { text: [all?.text, draft.text].filter(Boolean).join('\n\n'), attachments: attachments.slice(0, ATTACH_LIMITS.count) });
    if (!this.topic) this.openDraft();
  }

  private placeKey(): string {
    return `${this.sessionId ?? ''}\n${this.topic?.id ?? ''}`;
  }

  /** Remembers where one is reading, before the conversation, its topic or its panel leaves the screen. */
  keepPlace(): void {
    const place = this.session && this.stream.place();
    if (place) this.places.set(this.placeKey(), { ...place, unread: this.unread });
    else if (place === null) {
      this.places.delete(this.placeKey());
      this.older.letGo();
    }
  }

  /** Another conversation or topic in view: where it was left, else at its end. */
  private open(items: Items | undefined): void {
    this.find.close();
    this.items = items;
    this.live = null;
    this.stream.clear();
    this.stream.set(this.rows());
    this.syncEmpty();
    this.syncWorking();
    const place = this.places.get(this.placeKey());
    this.unread = !!place && (place.unread || this.newsAfter(place.ids[place.ids.length - 1]));
    if (!place || !this.stream.goTo(place, true)) this.stream.toEnd();
    this.syncJump();
    this.older.watch();
  }

  /** The conversation in view, sent whole again: what did not change stays as it is, opened steps and place included. */
  reset(items: Items | undefined): void {
    const before = this.items;
    this.items = items;
    this.live = null;
    this.stream.hold(() => this.stream.set(this.rows()));
    for (const item of items?.values() ?? []) if (this.shows(item) && JSON.stringify(before?.get(item.id)) !== JSON.stringify(item)) this.stream.update(item.id);
    this.syncEmpty();
    this.syncWorking();
    this.syncJump();
    this.older.watch();
  }

  /** The conversation (in view or not) was sent whole again: what was read before it may not be its own any more. */
  startsOver(id: string): void {
    this.older.forget(id);
  }

  /** Items left the conversation (the oldest of a long one), already out of its map. */
  remove(items: ChatItem[], oldest: boolean): void {
    if (this.live && items.some((item) => item.id === this.live?.id)) this.live = null;
    if (oldest) this.older.left(this.sessionId ?? '', items.filter((item) => this.inTopic(item)), !this.stream.following);
    this.stream.hold(() => this.stream.set(this.rows()));
    this.syncEmpty();
    this.older.watch();
  }

  /** Worth a word to one who reads higher up: a message; without the steps, all that is left. */
  private isNews(item: ChatItem): boolean {
    return this.shows(item) && (!this.showSteps || isMessage(item));
  }

  /** News after this item in the conversation in view. */
  private newsAfter(id: string): boolean {
    const all = [...(this.items?.values() ?? [])].filter((item) => this.inTopic(item));
    return all.slice(all.findIndex((item) => item.id === id) + 1).some((item) => this.isNews(item));
  }

  private syncJump(): void {
    if (this.stream.following) this.unread = false;
    setHidden(this.jump, this.stream.following);
    setClass(this.jump, this.unread ? 'chat-jump unread' : 'chat-jump');
    setText(this.jump.lastElementChild as HTMLElement, t(this.unread ? 'chat.newMessages' : 'chat.toEnd'));
  }

  /** What the conversation shows: the items of the topic in view, those read from the disk first. */
  private listed(): ChatItem[] {
    const held = [...(this.items?.values() ?? [])].filter((item) => this.shows(item));
    return [...this.older.items.filter((item) => !this.items?.has(item.id) && this.shows(item)), ...held];
  }

  private rows(): ChatRow[] {
    this.olderById = new Map(this.older.items.map((item) => [item.id, item]));
    // The few left without the steps stand alone: nothing among them folds.
    return this.showSteps ? chatRows(this.listed()) : this.listed().map((item) => ({ key: item.id, ids: [item.id] }));
  }

  /** Nothing to show, now that all there is has been read. */
  private syncEmpty(): void {
    setHidden(this.empty, this.stream.size > 0 || !this.older.over);
  }

  upsert(items: ChatItem[]): void {
    let moved = false;
    let folded = false;
    for (const item of items) {
      const shown = this.shows(item);
      if (shown !== this.stream.has(item.id)) {
        moved = true;
        if (!this.stream.following && this.isNews(item)) this.unread = true;
        // Filed under another topic (or not yet): out of this view.
        if (!shown && this.live?.id === item.id) this.live = null;
      } else if (!shown) continue;
      else if (item.kind === 'assistant' && item.live && this.live?.id === item.id) this.streamLive(item.text);
      else {
        this.stream.update(item.id);
        folded ||= isStep(item);
      }
    }
    // Steps fold as others follow them, or come out of their run: what one reads higher up stays where it is.
    if (this.stream.following) {
      if (moved || folded) this.stream.set(this.rows(), true);
    } else if (moved || folded) this.stream.hold(() => this.stream.set(this.rows(), true));
    this.syncEmpty();
    this.syncWorking();
    this.syncJump();
  }

  /** Working line at the end of the stream, driven by the session status and its latest item. */
  private syncWorking(): void {
    const s = this.session;
    const last = lastOf(this.items);
    this.working.update(s, activityOf(last));
    if (this.mascot && !this.showSteps) {
      const step = stepOf(s, last);
      if (step === null) this.stepLine.clear();
      else this.stepLine.show(step);
    }
    if (s) this.mascot?.update(s, last, sessionMascot(s, this.accounts));
  }

  // ---------- chrome (header + composer state) ----------

  private isBusy(): boolean {
    return this.session?.status === 'busy' || this.session?.status === 'attention';
  }

  /** The rounds' state from the hub snapshot: on/off colour, tooltip with the next round, aria-pressed. */
  setAutonomy(a: AutonomyState): void {
    const key = JSON.stringify(a);
    if (key === this.autonomyKey) return;
    this.autonomyKey = key;
    this.autonomyMinutes = a.minutes;
    const on = a.enabled;
    this.autonomyBtn.className = `cbtn cbtn-icon cbtn-autonomy${on ? ' on' : ''}`;
    this.autonomyBtn.setAttribute('aria-pressed', String(on));
    this.autonomyBtn.setAttribute('aria-label', t('autonomy.button'));
    const title = t('autonomy.title', { minutes: a.minutes });
    const next = !on ? '' : a.pending ? t('autonomy.pending') : a.nextAt ? t(a.latest ? 'autonomy.latest' : 'autonomy.next', { time: new Date(a.nextAt).toLocaleTimeString(LANG, { hour: '2-digit', minute: '2-digit' }) }) : '';
    this.autonomyBtn.title = next ? `${title} · ${next}` : title;
  }

  private renderChrome(): void {
    const s = this.session;
    if (!s) return;
    setClass(this.head.dot, statusDot(s));
    setText(this.head.name, displayName(s));
    setText(this.head.status, statusLabel(s));
    this.head.status.classList.toggle('error', failed(s));
    setText(this.head.mission, s.role === 'worker' ? oneLine(s.mission) : '');
    setTitle(this.head.mission, s.mission);
    setText(this.head.cwd, s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd);
    setTitle(this.head.cwd, s.cwd);
    setTitle(this.head.name, this.action ? t('chat.cwdTitle', { cwd: s.cwd }) : '');

    const placeholder =
      s.status === 'exited'
        ? t(s.post ? 'chat.asleepPlaceholder' : 'chat.closedPlaceholder')
        : s.role === 'master'
          ? this.topic
            ? t('topics.placeholder', { title: this.topic.title })
            : t('chat.masterPlaceholder')
          : t('chat.workerPlaceholder');
    if (this.input.placeholder !== placeholder) {
      this.input.placeholder = placeholder;
      this.input.setAttribute('aria-label', placeholder);
    }

    setButton(this.modeBtn, s.mode ?? '', () => [icon(ICONS.shield), h('span', '', s.mode ? modeLabel(s.mode) : t('chat.modeDefault'))]);
    this.modeBtn.classList.toggle('danger', s.mode === 'bypassPermissions');
    setTitle(this.modeBtn, s.mode ? modeHint(s.mode) : t('chat.modeTitle'));
    // One button for the provider and the model: "DeepSeek · V4 Pro", the effort beside it.
    const provider = providerName(s, this.accounts, this.providers);
    const shown = provider && s.modelLabel.startsWith(provider) ? s.modelLabel.slice(provider.length).trim() || s.modelLabel : s.modelLabel;
    const note = s.fallbackFrom ? t('chat.fallbackFrom', { name: this.accounts.find((a) => a.id === s.fallbackFrom)?.name ?? s.fallbackFrom }) : s.accountPending ? t('chat.accountPending') : '';
    const muted = [s.effort ? effortLabel(s.effort) : '', s.ultracode && s.ultracodeAccess === 'allowed' ? t('chat.ultracode') : '', note].filter(Boolean).join(' · ');
    const news = this.providers.some((p) => p.connected && p.news.unseen);
    // Picked by hand on a worker: it holds against its post's settings and the master, so it shows without a hover.
    const held = pickedByHand(s);
    setButton(this.modelBtn, JSON.stringify([provider, shown, muted, news, held]), () => [
      ...(provider ? [h('span', 'cbtn-provider', provider)] : []),
      h('span', '', shown),
      h('span', 'cbtn-muted', muted),
      ...(held ? [icon(ICONS.user, 'ico small cbtn-held')] : []),
      icon(ICONS.chevron, 'ico small'),
      ...(news ? [h('span', 'news-dot')] : []),
    ]);
    setTitle(this.modelBtn, `${t('chat.modelTitle')}\n${decidedText(s)}`);
    this.modelBtn.classList.toggle('warn', s.fallbackFrom !== '');

    const m = s.metrics;
    const pct = m?.contextPct ?? null;
    const circumference = 2 * Math.PI * 7;
    const dashes = `${(circumference * Math.min(100, pct ?? 0)) / 100} ${circumference}`;
    if (this.ctx.arc.getAttribute('stroke-dasharray') !== dashes) this.ctx.arc.setAttribute('stroke-dasharray', dashes);
    setClass(this.ctx.root, `ctx ${level(pct)}`);
    setText(this.ctx.text, fmtPct(pct, m?.estimated));
    setTitle(this.ctx.root, m && m.contextSize ? t('chat.context', { used: fmtTokens(m.contextTokens), size: fmtTokens(m.contextSize) }) : t('chat.contextShort'));
    setHidden(this.autonomyBtn, s.role !== 'master');
    this.syncSend();
  }

  /** Names the speech engine should favour: the session's repo, its branch and its own name. */
  private dictationTerms(): string[] {
    const s = this.session;
    if (!s) return [];
    const repo = s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? '';
    return [repo, s.tree?.branch ?? '', s.name, ...(s.tree?.branch ?? '').split(/[/_-]/)].filter((x) => x.length > 2);
  }

  private hasContent(): boolean {
    return this.input.value.trim() !== '' || this.attachments.length > 0;
  }

  private sendable(): boolean {
    return canSend({ hasContent: this.hasContent(), preparing: this.preparing, dictating: isDictating(this.input) });
  }

  private syncSend(): void {
    const dictating = isDictating(this.input);
    const waiting = dictating && isSending(this.input);
    const stop = !dictating && this.isBusy() && !this.hasContent() && this.preparing === 0;
    setButton(this.sendBtn, stop ? 'stop' : 'send', () => [icon(stop ? ICONS.stop : ICONS.send)]);
    this.sendBtn.classList.toggle('stop', stop);
    mark(this.sendBtn, stop ? 'composer.stop' : 'composer.send');
    // During a dictation it sends what is being said: on over an empty field too, off once asked.
    const disabled = !stop && (dictating ? waiting || this.preparing > 0 : !this.sendable());
    if (this.sendBtn.disabled !== disabled) this.sendBtn.disabled = disabled;
    setTitle(this.sendBtn, stop ? t('chat.interrupt') : waiting ? t('dictation.transcribing') : this.preparing > 0 ? t('chat.preparing') : t('chat.send'));
  }

  /** Up/down in the field recall the messages already sent here; the draft comes back after the newest. */
  private browseHistory(e: KeyboardEvent): boolean {
    const input = this.input;
    const dir = wantsHistory(e, input.value, input.selectionStart, input.selectionEnd);
    if (!dir) return false;
    const sent = sentMessages([...(this.items?.values() ?? [])].filter((item) => this.shows(item)).map((item) => ({ kind: item.kind, text: item.kind === 'user' ? item.text : undefined })));
    const next = this.history.step(dir, input.value, sent);
    if (next === null) return false;
    e.preventDefault();
    input.value = next;
    input.setSelectionRange(next.length, next.length);
    input.scrollTop = input.scrollHeight;
    this.syncSend();
    return true;
  }

  /** Send during a dictation: the speech ends and, once its words are in, everything leaves from where it was spoken. */
  private sendSpoken(): void {
    if (!this.session || isSending(this.input)) return;
    // Attachments still being read: the speech ends, and the send waits for the user.
    if (this.preparing > 0) return stopDictation(this.input);
    const gone = this.spoken && isAwaited(this.input) ? this.spoken.gone : [];
    const spoken = { id: this.session.id, topic: this.topic?.id ?? null, key: this.draftKey(), gone };
    this.spoken = spoken;
    sendDictation(this.input, (text, send) => void this.heard(spoken, text, send));
    this.syncSend();
  }

  private async heard({ id, topic, key, gone }: NonNullable<ChatView['spoken']>, text: string, send: boolean): Promise<void> {
    // An attachment added during the wait and still being read would be left behind; a removed topic takes no message.
    const held = send && (this.preparing > 0 || (topic !== null && gone.includes(topic)));
    if (held) this.attachError(t('dictation.notSent'), 8000);
    if (this.draftKey() !== key) await this.sendAway(id, topic, key, text, send && !held);
    else if (send && !held) await this.submit();
    for (const removed of gone) this.topicGone(removed);
  }

  /** The words of a dictation whose conversation left the composer meanwhile: they leave from its own draft. */
  private async sendAway(id: string, topic: string | null, key: string, text: string, send: boolean): Promise<void> {
    const attachments = this.drafts.get(key)?.attachments ?? [];
    // The draft holds them until they have left.
    if (text || attachments.length || this.preparing) this.drafts.set(key, { text, attachments });
    else this.drafts.delete(key);
    if (!send || (!text.trim() && attachments.length === 0)) return;
    // A "/" command runs in the conversation on screen: it waits for the user in its own draft.
    if (text.trim().startsWith('/')) return this.attachError(t('dictation.notSentAway'), 8000);
    let files: FileInput[];
    try {
      files = await this.filesOf(attachments);
    } catch (err) {
      return this.attachError(err instanceof Error ? err.message : String(err));
    }
    // Opened again while the files were read: it is in the composer, the user's to send.
    if (this.draftKey() === key) return;
    this.post(id, text.trim(), attachments, topic, files);
    this.drafts.delete(key);
  }

  private filesOf(attachments: Attachment[]): Promise<FileInput[]> {
    return Promise.all(attachments.flatMap((a) => (a.kind === 'file' ? [fileInput(a)] : [])));
  }

  private post(id: string, text: string, attachments: Attachment[], topic: string | null, files: FileInput[]): void {
    this.hub.send(id, text, attachments.flatMap((a) => (a.kind === 'image' ? [a.image] : [])), topic, files);
  }

  /** A "/" command runs here (or is refused with a note, nothing sent); anything else goes to the session. */
  private submit(): Promise<void> {
    if (!this.sendable() || !this.session || this.submitting) return Promise.resolve();
    const id = this.session.id;
    const draft = this.draftKey();
    const text = this.input.value;
    const attachments = [...this.attachments];
    const topic = this.topic?.id ?? null;
    // Claude Code's commands may still be loading: one submit at a time.
    this.submitting = true;
    return this.slash
      .intercept(text.trim())
      .then(async (r) => {
        // Another conversation or topic was opened while the commands loaded: the draft stays where it was.
        if (r.handled || this.draftKey() !== draft) return;
        let files: FileInput[];
        try {
          files = await this.filesOf(attachments);
        } catch (err) {
          return this.attachError(err instanceof Error ? err.message : String(err));
        }
        if (this.draftKey() !== draft) return;
        this.post(id, r.text, attachments, topic, files);
        // Only what was sent leaves the composer: text typed or images added meanwhile stay.
        if (this.input.value === text) this.input.value = '';
        this.history.reset();
        for (const a of attachments) {
          const i = this.attachments.indexOf(a);
          if (i >= 0) this.attachments.splice(i, 1);
        }
        this.renderAttachments();
        this.syncSend();
        this.stream.toEnd();
      })
      .finally(() => (this.submitting = false));
  }

  /**
   * Adds files to the draft they were picked for, even if another session is shown by the time they are ready. Returns
   * why one was refused (the last one), which the draft says too, for a moment; null when all are in. `closed`: the window
   * they come from was closed meanwhile, and what was not ready stays out.
   */
  private async addFiles(files: File[], closed = () => false): Promise<string | null> {
    const target = this.attachments;
    const batch = files.slice(0, ATTACH_LIMITS.count);
    let refused: string | null = null;
    const refuse = (text: string, ms?: number) => this.attachError((refused = text), ms);
    if (files.length > batch.length) refuse(t('chat.maxAttachments', { n: ATTACH_LIMITS.count }));
    this.preparing += batch.length;
    this.syncSend();
    for (const file of batch) {
      try {
        const pathOf = (f: File) => this.hub.pathOf(f);
        let attachment = await toAttachment(file, pathOf);
        if (closed()) continue;
        // Checked once ready: concurrent pastes or drops all fill the same draft.
        const imageBytes = (list: Attachment[]) => list.reduce((sum, a) => sum + (a.kind === 'image' ? base64Bytes(a.image.data) : 0), 0);
        // One image too many for the message: it goes as a file, which the session opens by its path.
        if (imageBytes([...target, attachment]) > ATTACH_LIMITS.totalBytes && pathOf(file)) attachment = asFile(file, pathOf);
        const all = [...target, attachment];
        const images = imageBytes(all);
        const pasted = all.reduce((sum, a) => sum + (a.kind === 'file' && !a.path ? a.size : 0), 0);
        if (target.length >= ATTACH_LIMITS.count) refuse(t('chat.maxAttachments', { n: ATTACH_LIMITS.count }));
        else if (images > ATTACH_LIMITS.totalBytes) refuse(t('chat.tooHeavy'));
        else if (pasted > FILE_LIMITS.dataTotalBytes) refuse(t('chat.pastedTooHeavy'));
        // Said now rather than once the message has gone without it.
        else if (attachment.kind === 'file' && attachment.path && !fitsMessage(target.reduce((sum, a) => sum + (a.kind === 'file' && a.path ? a.size : 0), 0), attachment.size))
          refuse(t('chat.fileOverLimit', { name: attachment.name, max: formatSize(FILE_LIMITS.copyBytes, LANG) }), 8000);
        else target.push(attachment);
      } catch (err) {
        if (!closed()) refuse(err instanceof Error ? err.message : String(err));
      } finally {
        this.preparing--;
        this.renderAttachments();
        this.syncSend();
      }
    }
    return refused;
  }

  private renderAttachments(): void {
    this.attachStrip.hidden = this.attachments.length === 0;
    this.attachStrip.replaceChildren(
      ...this.attachments.map((a) => {
        const chip = a.kind === 'image' ? h('div', 'attach') : fileChip(a, 'attach attach-file', a.type);
        if (a.kind === 'image') {
          const img = h('img');
          img.src = a.url;
          img.alt = t('chat.image');
          img.addEventListener('click', () => openLightbox(a.url));
          chip.append(img);
        }
        const remove = h('button', 'attach-remove');
        remove.title = t('chat.removeShort');
        remove.setAttribute('aria-label', t(a.kind === 'image' ? 'chat.removeImage' : 'chat.removeFile'));
        remove.append(icon(ICONS.remove));
        remove.addEventListener('click', () => {
          this.attachments.splice(this.attachments.indexOf(a), 1);
          this.renderAttachments();
          this.syncSend();
          this.input.focus();
        });
        chip.append(remove);
        return chip;
      }),
    );
  }

  private attachError(text: string, ms = 4000): void {
    this.attachNote.textContent = text;
    this.attachNote.hidden = false;
    window.clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => (this.attachNote.hidden = true), ms);
  }

  private interrupt(): void {
    if (this.session) this.hub.interrupt(this.session.id);
  }

  /** `bypass`: opens straight on the confirmation that "Allow everything" asks for (/mode bypass). */
  private openModeMenu(bypass = false): void {
    const s = this.session;
    if (!s) return;
    let confirm = () => {};
    openMenu(this.modeBtn, (menu, close) => {
      confirm = () => this.confirmBypass(menu, s.id, close);
      menu.append(h('div', 'menu-label', t('chat.modeMenu')));
      for (const mode of MENU_MODES) {
        const row = this.menuRow(modeLabel(mode), modeHint(mode), s.mode === mode);
        row.classList.toggle('danger', mode === 'bypassPermissions');
        row.addEventListener('click', () => {
          if (mode === 'bypassPermissions' && s.mode !== mode) return this.confirmBypass(menu, s.id, close);
          this.hub.setMode(s.id, mode);
          close();
        });
        menu.append(row);
      }
    });
    if (bypass) confirm();
  }

  /** Same explicit confirmation as in the settings before a session runs without any approval. */
  private confirmBypass(menu: HTMLElement, id: string, close: () => void): void {
    const box = h('div', 'menu-confirm');
    const label = h('label', 'menu-confirm-text');
    const check = h('input');
    check.type = 'checkbox';
    label.append(check, h('span', '', t('setup.mode.bypassConfirm')));
    const enable = h('button', 'btn danger', t('setup.mode.bypassEnable'));
    enable.disabled = true;
    check.addEventListener('change', () => (enable.disabled = !check.checked));
    enable.addEventListener('click', () => {
      this.hub.setMode(id, 'bypassPermissions');
      close();
    });
    const cancel = h('button', 'btn ghost', t('setup.cancel'));
    cancel.addEventListener('click', close);
    const row = h('div', 'menu-confirm-actions');
    row.append(enable, cancel);
    box.append(label, row);
    menu.replaceChildren(h('div', 'menu-label', t('mode.bypassPermissions')), box);
    check.focus();
  }

  /** The models a session can pick: its account's own list (Codex), else Claude's. */
  private modelsFor(s: SessionView): ModelOption[] {
    return this.catalogs[s.account] ?? this.models;
  }

  /** The model menu on its Favourites tab (the shortcut's); false when this pane shows no conversation. */
  openFavorites(): boolean {
    if (!this.session || this.modelBtn.offsetParent === null) return false;
    this.openModelMenu(true);
    return true;
  }

  /** A command of the message field, from elsewhere; false when this pane shows no conversation. */
  use(what: 'sketch' | 'dictation'): boolean {
    if (!this.session || this.modelBtn.offsetParent === null) return false;
    this.input.focus();
    (what === 'sketch' ? this.sketchBtn : this.micBtn).click();
    return true;
  }

  /**
   * A capture and its words join the draft shown now, after what it holds, even if another one is shown by the time the
   * picture is ready; a sentence when it cannot take them, and nothing changes. `closed`: the user gave up meanwhile.
   */
  async addCapture(file: File, text: string, closed: () => boolean): Promise<string | null> {
    if (isDictating(this.input)) return t('capture.dictating');
    const key = this.draftKey();
    const refused = await this.addFiles([file], closed);
    if (refused || closed()) return refused;
    const joined = (was: string) => (was.trim() ? `${was}\n${text}` : text);
    if (this.draftKey() !== key) {
      const draft = this.drafts.get(key);
      // Its topic or its session went with its draft.
      if (!draft) return t('capture.gone');
      if (text) draft.text = joined(draft.text);
      return null;
    }
    if (text) {
      this.input.value = joined(this.input.value);
      this.input.setSelectionRange(this.input.value.length, this.input.value.length);
      this.history.reset();
      this.syncSend();
    }
    this.input.focus();
    return null;
  }

  /** A message was just sent here from elsewhere: it is followed, as one sent from this field. */
  showEnd(): void {
    this.stream.toEnd();
  }

  /** The search in this conversation; false when this pane shows none. */
  openFind(): boolean {
    if (!this.session || this.stream.root.offsetParent === null) return false;
    this.find.open();
    return true;
  }

  private openModelMenu(favorites = false): void {
    const s = this.session;
    if (!s) return;
    const badge = this.accounts.find((a) => a.id === s.account);
    // A session on an older, hand-made account that pins its model: only its effort is picked here.
    const pinned = !!badge?.pinned;
    const current = badge?.provider ?? '';
    let tab: string = favorites ? FAVORITES_TAB : current || this.providers.find((p) => p.connected)?.id || '';
    const openSettings = (close: () => void) => {
      close();
      window.dispatchEvent(new CustomEvent('hub:open-settings', { detail: 'accounts' }));
    };
    // The providers whose older models are unfolded behind "See more".
    const unfolded = new Set<string>();
    // The effort picked on a provider's tab the session is not on yet: it goes with the model picked next.
    let nextEffort: Effort | null = null;
    // The effort just picked for the session itself: the menu stays open, the button shows it before the session reports back.
    let applied: Effort | null = null;
    // Same for Ultracode, a switch of the session itself.
    let ultracode: boolean | null = null;
    // What was new at each provider when its tab was first shown: the tags stay while the menu is open, though the
    // providers are told they were seen at once (the next menu has none).
    const looked = new Map<string, string[]>();
    const lookAt = (id: string) => {
      const p = this.providers.find((x) => x.id === id);
      if (!p?.connected || looked.has(id)) return;
      looked.set(id, p.news.models);
      if (p.news.unseen && isProviderId(p.id)) this.hub.ackNews(p.id);
    };
    openMenu(this.modelBtn, (menu, close) => {
      const draw = () => {
        lookAt(tab);
        menu.replaceChildren();
        // Only the models list scrolls: the provider above and the effort below stay in view, however long the list.
        const root = h('div', 'model-menu');
        menu.append(root);
        // The provider first: the models below are its models. One that is not connected is greyed, and leads to Settings.
        const tabs = h('div', 'segmented provider-tabs');
        // The user's favourites first: the models starred at every connected provider, in one list.
        const star = mark(h('button', tab === FAVORITES_TAB ? 'seg seg-fav active' : 'seg seg-fav'), 'composer.favorites');
        star.append(icon(ICONS.star));
        star.title = t('fav.tab', { key: shortcut('M', true) });
        star.setAttribute('aria-label', t('fav.title'));
        star.addEventListener('click', () => {
          tab = FAVORITES_TAB;
          draw();
        });
        tabs.append(star);
        for (const p of this.providers) {
          const b = h('button', p.id === tab ? 'seg active' : 'seg');
          b.append(mascotMark(p.id, 'seg-pic', p.label, p.models.map((m) => m.value)), p.label);
          b.classList.toggle('off', !p.connected);
          b.title = p.connected ? '' : t('chat.providerOff');
          if (p.connected && p.id !== tab && !looked.has(p.id) && p.news.unseen) {
            b.append(h('span', 'news-dot'));
            b.title = t('chat.newTip', { provider: p.label });
          }
          b.addEventListener('click', () => {
            if (!p.connected) return openSettings(close);
            tab = p.id;
            draw();
          });
          tabs.append(b);
        }
        root.append(tabs);
        if (tab === FAVORITES_TAB) {
          const picker = favoritePicker({
            providers: this.providers,
            current: { provider: current, model: s.model },
            pick: (provider, model) => {
              if (provider === current) this.hub.setModel(s.id, model);
              else this.hub.setProviderModel(s.id, provider, model);
              close();
            },
            manage: () => openSettings(close),
          });
          root.append(picker.el);
          // The menu shows once built: the field takes the keys then.
          queueMicrotask(() => picker.field.focus());
          return;
        }
        const models = tab === current ? this.modelsFor(s) : (this.providers.find((p) => p.id === tab)?.models ?? []);
        root.append(h('div', 'menu-label', t('chat.model')));
        const list = h('div', 'menu-models');
        root.append(list);
        if (pinned && tab === current) list.append(h('div', 'menu-note', t('chat.modelBridged', { model: s.modelLabel })));
        else if (models.length === 0) list.append(h('div', 'menu-note', t('chat.modelsLater')));
        // The newest models of each family first, the model in use among them; the others behind "See more".
        const split = splitRecent(pinned && tab === current ? [] : models, tab === current ? s.model : '');
        // A new model is shown at once, even if it would be under "See more".
        const newKeys = new Set(looked.get(tab) ?? []);
        const isNew = (m: ModelOption) => newKeys.has(modelKey(m));
        const shownFirst = new Set([...split.recent, ...split.older.filter(isNew)]);
        const recent = models.filter((m) => shownFirst.has(m));
        const older = split.older.filter((m) => !isNew(m));
        const open = unfolded.has(tab);
        const box = isProviderId(tab) ? cliUpdateBox(tab, this.providers.find((p) => p.id === tab)?.news.cli ?? null) : null;
        if (box) list.append(box);
        const addModel = (model: ModelOption) => {
          const row = this.menuRow(model.label, model.description, tab === current && model.value === s.model, isNew(model));
          row.addEventListener('click', () => {
            // Provider and model in one go: the session moves to the provider if it is not there already.
            if (tab === current) this.hub.setModel(s.id, model.value);
            else if (nextEffort) {
              this.hub.setEffort(s.id, nextEffort);
              this.hub.setProviderModel(s.id, tab, model.value);
            } else this.hub.setProviderModel(s.id, tab, model.value);
            close();
          });
          list.append(row);
        };
        for (const model of open ? [...recent, ...older] : recent) addModel(model);
        if (older.length) {
          const more = h('button', 'menu-more', open ? t('chat.modelsLess') : t('chat.modelsMore', { n: older.length }));
          more.setAttribute('aria-expanded', String(open));
          more.addEventListener('click', () => {
            if (open) unfolded.delete(tab);
            else unfolded.add(tab);
            draw();
          });
          list.append(more);
        }
        // The effort of the model the session runs, on its provider's tab. On another provider's tab it is the effort the
        // session takes when a model of that provider is picked: chosen first, applied with the model.
        const fresh = tab !== current;
        const shown = fresh ? (recent.find((m) => m.value !== 'default') ?? models[0]) : models.find((m) => m.value === s.model);
        const efforts = effortsFor(models, shown?.value ?? s.model);
        if (efforts.length > 0 && !(fresh && models.length === 0)) {
          root.append(h('div', 'menu-sep'), h('div', 'menu-label', t('chat.effort')));
          const seg = h('div', 'segmented efforts');
          const active = fresh ? nextEffort : (applied ?? s.effort);
          for (const effort of efforts) {
            const b = mark(h('button', effort === active ? 'seg active' : 'seg', effortLabel(effort)), 'composer.effort');
            b.addEventListener('click', () => {
              if (fresh) {
                nextEffort = effort;
                return draw();
              }
              this.hub.setEffort(s.id, effort);
              applied = effort;
              draw();
            });
            seg.append(b);
          }
          root.append(seg);
        }
        // Ultracode belongs to Claude Code: on Anthropic's tab, for a session that runs there. Hidden on a Pro plan; shown
        // but off when the plan is not known.
        if (tab === current && current === 'anthropic' && s.ultracodeAccess !== 'hidden') {
          const known = s.ultracodeAccess === 'allowed';
          const on = known && (ultracode ?? s.ultracode);
          const old = s.ultracodeAccess === 'outdated';
          const row = this.menuRow(t('chat.ultracode'), t(known ? 'chat.ultracode.hint' : old ? 'chat.ultracode.old' : 'chat.ultracode.unknown'), on);
          row.setAttribute('role', 'switch');
          row.setAttribute('aria-checked', String(on));
          row.disabled = !known;
          if (!known) row.title = t(old ? 'chat.ultracode.old' : 'chat.ultracode.unknownTip');
          row.addEventListener('click', () => {
            ultracode = !on;
            this.hub.setUltracode(s.id, ultracode);
            draw();
          });
          root.append(h('div', 'menu-sep'), row);
        }
        root.append(h('div', 'menu-sep'), h('div', 'menu-note decided', decidedText(s)));
        if (s.modelBy === 'user' || s.effortBy === 'user') {
          const back = this.menuRow(t('decided.back'), t(backHint(s)), false);
          back.addEventListener('click', () => {
            this.hub.resetChoice(s.id);
            close();
          });
          root.append(back);
        } else if (s.userAccount) {
          const back = this.menuRow(t('chat.accountUsual'), t('chat.accountUsual.hint'), false);
          back.addEventListener('click', () => {
            this.hub.setAccount(s.id, '');
            close();
          });
          root.append(back);
        }
        if (this.providers.some((p) => !p.connected)) {
          const add = this.menuRow(t('chat.providerConnect'), t('chat.providerConnect.hint'), false);
          add.addEventListener('click', () => openSettings(close));
          root.append(h('div', 'menu-sep'), add);
        }
        root.append(h('div', 'menu-note', t('chat.accountNote')));
      };
      draw();
    });
  }

  private menuRow(label: string, hint: string, checked: boolean, isNew = false): HTMLButtonElement {
    const row = h('button', checked ? 'menu-row checked' : 'menu-row');
    const text = h('span', 'menu-text');
    const title = h('span', 'menu-title', label);
    if (isNew) title.append(h('span', 'news-tag', t('chat.new')));
    text.append(title);
    if (hint) text.append(h('span', 'menu-hint', hint));
    row.append(checked ? icon(ICONS.check) : h('span', 'ico'), text);
    return row;
  }

  // ---------- stream ----------

  private renderRow(row: ChatRow): HTMLElement {
    const items = row.ids.map((id) => (this.items?.get(id) ?? this.olderById.get(id)) as ChatItem);
    return isRun(row.key) ? this.renderRun(row, items) : this.render(items[0]);
  }

  /** Finished steps on one line; they are drawn once it opens. */
  private renderRun(row: ChatRow, items: ChatItem[]): HTMLElement {
    const run = this.foldable(row.key, 'step run', [row.key, ...row.ids].some((id) => this.opened.has(id)), () => items.map((item) => this.render(item)));
    run.firstElementChild?.append(h('span', 'step-name', tn('chat.steps', items.length)), h('span', 'step-summary', toolsOf(items)));
    return run;
  }

  /** One line that opens on more, drawn then. It stays as the user left it when it is drawn again. */
  private foldable(key: string, cls: string, open: boolean, content: () => (Node | string)[]): HTMLDetailsElement {
    const el = h('details', cls);
    const sum = h('summary');
    sum.append(icon(ICONS.chevron, 'ico caret'));
    const body = h('div', 'step-body');
    el.append(sum, body);
    el.dataset.key = key;
    const draw = () => el.open && body.childNodes.length === 0 && body.append(...content());
    el.addEventListener('toggle', draw);
    el.open = open;
    draw();
    return el;
  }

  /** A step or a run opened or closed: remembered, for when it is drawn again or joins a run. */
  private onToggle(el: HTMLElement | null | undefined): void {
    const key = el?.dataset.key;
    if (!key || !(el instanceof HTMLDetailsElement)) return;
    if (!el.open) return void this.opened.add(key);
    this.opened.delete(key);
    if (isRun(key)) for (const step of el.querySelectorAll<HTMLElement>('[data-key]')) this.opened.delete(step.dataset.key as string);
  }

  /** An item in the page, out of what folds it: its run, its own line, the end of a long report. */
  private reveal(id: string): HTMLElement | null {
    const item = this.items?.get(id) ?? this.olderById.get(id);
    if (!item) return null;
    const folded = (isStep(item) || item.kind === 'peer') && !this.opened.has(id);
    if (folded) this.opened.add(id);
    const node = this.stream.show(id, folded);
    return node?.dataset.key && isRun(node.dataset.key) ? node.querySelector<HTMLElement>(`[data-key="${CSS.escape(id)}"]`) : node;
  }

  private render(item: ChatItem): HTMLElement {
    switch (item.kind) {
      case 'user': {
        const wrap = h('div', 'msg msg-user');
        const col = h('div', 'user-col');
        if (item.remote) {
          const from = h('div', 'user-from');
          from.append(icon(ICONS.phone, 'ico small'), h('span', '', t(this.session?.remoteApp === 'chatgpt' ? 'chat.fromRemote.chatgpt' : 'chat.fromRemote')));
          col.append(from);
        }
        if (item.images.length > 0) {
          const grid = h('div', 'user-images');
          for (const src of item.images) {
            const img = h('img', 'user-image');
            img.src = src;
            img.alt = t('chat.image');
            img.title = t('chat.enlarge');
            img.addEventListener('click', () => openLightbox(src));
            grid.append(img);
          }
          col.append(grid);
        }
        if (item.files?.length) {
          const row = h('div', 'user-files');
          row.append(...item.files.map((file) => fileChip(file, 'user-file')));
          col.append(row);
          // An image or a video sent as a file is shown like the ones the conversation names, once main allows it.
          const host = this.mediaHost();
          item.files.forEach((file, i) => {
            if (!file.path || !mediaType(file.name)) return;
            const chip = row.children[i];
            void host.resolve(file.path).then((r) => r.ok && chip.replaceWith(mediaCard(r, host)), () => undefined);
          });
        }
        if (item.text) col.append(h('div', 'bubble', item.text), this.actions(item.text));
        if (this.session?.waiting?.includes(item.id)) {
          const wait = h('div', 'user-wait', t('chat.waiting'));
          wait.title = t('chat.waiting.title');
          col.append(wait);
        }
        wrap.append(col);
        return wrap;
      }
      case 'peer': {
        if (item.auto) {
          const text = () => [h('div', 'thinking-text', item.text)];
          const line = this.foldable(item.id, 'step auto', this.opened.has(item.id), text);
          const time = item.at === undefined ? '' : clockText(item.at);
          const name = item.auto === 'task' ? t('chat.taskEnded') : time ? t('chat.roundAt', { time }) : t('chat.round');
          line.firstElementChild?.append(h('span', 'step-name', name), h('span', 'step-summary', item.auto === 'task' ? item.text : ''));
          return line;
        }
        const wrap = h('div', 'msg msg-peer');
        const label = h('div', 'peer-head');
        label.append(h('span', '', t('chat.from')), h('b', '', item.from));
        if (item.info) {
          const state = h('span', 'peer-info', t(`chat.info.${item.info}`));
          state.title = t(`chat.info.${item.info}.title`);
          label.append(state);
        }
        const body = h('div', 'md');
        body.innerHTML = cachedMarkdown(this.cacheKey(item.id), item.text);
        // A worker's paths are linked for its images and videos only: the master's conversation opens its own folder.
        decorateLocalFiles(body, this.session?.cwd ?? '', t('localFile.hint'), (path) => mediaType(path) !== null);
        decorateMedia(body, this.mediaHost());
        this.addCodeCopy(body);
        wrap.append(label, body);
        if (this.session?.role === 'master' && foldsReport(item.text)) wrap.append(this.moreButton(item.id, wrap, body));
        wrap.append(this.actions(item.text));
        return wrap;
      }
      case 'assistant': {
        const el = h('div', item.live ? 'msg msg-assistant live' : 'msg msg-assistant');
        const body = h('div', 'md');
        el.append(body);
        if (item.live) {
          const stable = h('div', 'md-part');
          const tail = h('div', 'md-part md-tail');
          body.append(stable, tail);
          this.live = { id: item.id, stable, tail, source: '' };
          this.streamLive(item.text);
          return el;
        }
        if (this.live?.id === item.id) this.live = null;
        body.innerHTML = cachedMarkdown(this.cacheKey(item.id), item.text);
        decorateLocalFiles(body, this.session?.cwd ?? '', t('localFile.hint'));
        decorateMedia(body, this.mediaHost());
        this.addCodeCopy(body);
        el.append(this.actions(item.text));
        return el;
      }
      case 'thinking': {
        const d = h('details', 'step thinking');
        d.dataset.key = item.id;
        d.open = this.opened.has(item.id);
        const sum = h('summary');
        sum.append(icon(ICONS.chevron, 'ico caret'), h('span', 'step-name', t('chat.thinking')));
        d.append(sum, h('div', 'step-body thinking-text', item.text));
        return d;
      }
      case 'tool': {
        const made = madeFiles(item);
        // Its step is hidden: what it made for the user stays in view.
        if (!this.showSteps && made.length > 0) return this.madeMedia(made);
        const state = item.result === null ? 'running' : item.isError ? 'error' : 'done';
        const d = h('details', `step tool ${state}`);
        d.dataset.key = item.id;
        d.open = this.opened.has(item.id);
        const sum = h('summary');
        sum.append(h('span', 'step-dot'), h('span', 'step-name', item.name), h('span', 'step-summary', item.summary));
        const body = h('div', 'step-body');
        if (item.detail && item.detail !== item.summary) body.append(this.code(item.detail, item.diff));
        if (item.result || item.images) {
          body.append(h('div', 'step-label', item.isError ? t('chat.error') : t('chat.result')));
          // The images take the place of their "[image]" marks.
          const text = item.images ? (item.result ?? '').replace(/^\[image\]$/gm, '').trim() : item.result;
          if (text) body.append(this.code(text, false, item.isError ? 'result error' : 'result'));
          if (item.images) body.append(this.toolImages(item.id, item.images));
        }
        if (made.length > 0) body.append(this.madeMedia(made));
        d.append(sum, body);
        return d;
      }
      case 'permission':
        return item.state === 'pending' ? this.permissionCard(item) : this.permissionDone(item);
      case 'notice': {
        const el = h('div', `notice ${item.tone}`, item.text);
        if (item.action === 'accounts-settings') {
          const open = h('button', 'btn small notice-action', t('notice.openAccountsSettings'));
          open.addEventListener('click', () => window.dispatchEvent(new CustomEvent('hub:open-settings', { detail: 'accounts' })));
          el.append(open);
        }
        if (item.action === 'resume') {
          const id = this.session?.id ?? '';
          const resume = h('button', 'btn small notice-action', t('notice.resume'));
          resume.addEventListener('click', () => id && this.hub.resume(id));
          el.append(resume);
        }
        if (isNoticeAct(item.action)) {
          const id = this.session?.id ?? '';
          const go = h('button', 'btn small notice-action', t(`notice.act.${item.action}`));
          go.addEventListener('click', () => {
            go.disabled = true;
            if (id) this.hub.act(id, item.id);
          });
          el.append(go);
        }
        const card = item.card && this.cards.find((c) => c.id === item.card);
        if (card) {
          const answer = this.answerButton(card);
          answer.classList.add('notice-action');
          el.append(answer);
        }
        if (item.detail) el.append(techDetails(item.detail));
        return el;
      }
    }
  }

  /** The files a tool made (generate_video's "[name](<path>)"), shown under its result too. */
  private madeMedia(paths: string[]): HTMLElement {
    const box = h('div', 'step-media');
    for (const path of paths) {
      const a = h('a', '', path.split(/[\\/]/).pop());
      a.setAttribute('href', LOCAL_FILE_PREFIX + encodeURIComponent(path));
      const line = h('p');
      line.append(a);
      box.append(line);
    }
    decorateMedia(box, this.mediaHost());
    return box;
  }

  private cacheKey(id: string): string {
    return `${this.session?.id ?? ''}\n${id}`;
  }

  /** Appends the blocks the reply finished since the last frame, then redraws only the block being written. */
  private streamLive(text: string): void {
    const live = this.live;
    if (!live) return;
    if (!text.startsWith(live.source)) {
      live.stable.replaceChildren(); // Rewritten rather than extended: start over.
      live.source = '';
    }
    const end = stableEnd(text);
    if (end > live.source.length) {
      live.stable.insertAdjacentHTML('beforeend', markdown(text.slice(live.source.length, end)));
      live.source = text.slice(0, end);
    }
    live.tail.innerHTML = markdown(text.slice(live.source.length));
  }

  /** Hover row under a message; copies its raw text (markdown source for Claude's replies). */
  /** A tool result's images as thumbnails, each asked of main only once in view (an open step); a click enlarges it. */
  private toolImages(toolId: string, paths: string[]): HTMLElement {
    const id = this.session?.id ?? '';
    const box = h('div', 'tool-images');
    paths.forEach((path, index) => {
      const name = path.split(/[\\/]/).pop() ?? '';
      const thumb = h('button', 'tool-thumb');
      thumb.type = 'button';
      thumb.title = `${t('chat.enlarge')} · ${name}`;
      thumb.setAttribute('aria-label', thumb.title);
      thumb.disabled = true;
      const missing = () => thumb.replaceWith(h('div', 'tool-thumb missing', t('chat.imageMissing')));
      whenSeen(thumb, () => {
        void this.hub.toolImage(id, toolId, index).then((r) => {
          if (!r.ok) return missing();
          const img = h('img');
          img.alt = name;
          img.decoding = 'async';
          img.addEventListener('error', missing);
          img.src = r.url;
          thumb.append(img);
          thumb.disabled = false;
          thumb.addEventListener('click', () => openLightbox(r.url, name));
        }, missing);
      });
      box.append(thumb);
    });
    return box;
  }

  /** The media of this conversation's messages: main resolves their paths for this session. */
  private mediaHost(): MediaHost {
    const id = this.session?.id ?? '';
    return {
      resolve: (path) => this.hub.resolveMedia(id, path),
      remote: (url) => this.hub.remoteMedia(url),
      save: (url) => this.hub.saveMedia(url),
      reveal: (url) => this.hub.revealMedia(url),
      openExternal: (url) => this.hub.openExternal(url),
      error: (text) => this.attachError(text, 8000),
    };
  }

  /** A long report shows its first lines, the rest on demand (or when the keyboard goes into it). */
  private moreButton(id: string, wrap: HTMLElement, body: HTMLElement): HTMLButtonElement {
    const btn = mark(h('button', 'btn small ghost peer-more'), 'chat.report-more');
    btn.type = 'button';
    const show = (open: boolean) => {
      if (open) this.opened.add(id);
      else this.opened.delete(id);
      wrap.classList.toggle('folded', !open);
      btn.textContent = t(open ? 'chat.less' : 'chat.more');
      btn.setAttribute('aria-expanded', String(open));
    };
    btn.addEventListener('click', () => show(!this.opened.has(id)));
    body.addEventListener('focusin', () => show(true));
    show(this.opened.has(id));
    return btn;
  }

  private actions(text: string): HTMLDivElement {
    const row = h('div', 'msg-actions');
    row.append(mark(copyButton(() => text, t('chat.copyMessage')), 'chat.copy-message'));
    return row;
  }

  private addCodeCopy(body: HTMLElement): void {
    for (const pre of body.querySelectorAll('pre')) {
      const wrap = h('div', 'code-wrap');
      pre.replaceWith(wrap);
      const btn = mark(copyButton(() => pre.textContent ?? '', t('chat.copyCode')), 'chat.copy-code');
      btn.classList.add('code-copy');
      wrap.append(pre, btn);
    }
  }

  private code(text: string, diff: boolean, cls = ''): HTMLPreElement {
    const pre = h('pre', `code ${cls}`);
    if (!diff) {
      pre.textContent = text;
      return pre;
    }
    for (const line of text.split('\n')) {
      pre.append(h('span', line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'del' : '', `${line}\n`));
    }
    return pre;
  }

  private permissionCard(item: Extract<ChatItem, { kind: 'permission' }>): HTMLElement {
    const sessionId = this.session?.id ?? '';
    const card = h('div', 'perm');
    const title = h('div', 'perm-title');
    title.append(icon(ICONS.shield));
    if (item.title) title.append(h('span', '', item.title));
    else {
      const [before, after] = t('perm.question').split('{tool}');
      title.append(h('span', '', before), h('b', '', item.tool), h('span', '', after));
    }
    card.append(title);
    if (item.summary) card.append(h('div', item.title ? 'perm-summary human' : 'perm-summary', item.summary));
    // A command or an edit is what is being allowed: in view. Any other raw input, and the CLI's own reason (English),
    // fold under "Details".
    const detail = item.detail && item.detail !== item.summary ? item.detail : '';
    if (detail && (item.showDetail || item.diff)) card.append(this.code(detail, item.diff));
    const raw = [item.showDetail || item.diff ? '' : detail, item.reason].filter(Boolean).join('\n\n');
    if (raw) card.append(techDetails(raw));

    const decide = (behavior: 'allow' | 'always' | 'deny', message?: string) => this.hub.decide(sessionId, item.id, { behavior, message });
    const actions = h('div', 'perm-actions');
    const allow = mark(h('button', 'btn primary', item.allowLabel ?? t('perm.allow')), 'chat.allow');
    allow.addEventListener('click', () => decide('allow'));
    actions.append(allow);
    if (item.canAlways) {
      const always = mark(h('button', 'btn', t('perm.always')), 'chat.always');
      always.title = t('perm.alwaysHint');
      always.addEventListener('click', () => decide('always'));
      actions.append(always);
    }
    const deny = mark(h('button', 'btn ghost', item.denyLabel ?? t('perm.deny')), 'chat.deny');
    deny.addEventListener('click', () => decide('deny'));
    actions.append(deny);

    const other = h('input', 'perm-input');
    other.placeholder = t('perm.other');
    other.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !other.value.trim()) return;
      notePress(e, deny);
      decide('deny', other.value.trim());
    });
    card.append(actions, other);
    return card;
  }

  private permissionDone(item: Extract<ChatItem, { kind: 'permission' }>): HTMLElement {
    const labels = { allowed: t('perm.allowed'), denied: t('perm.denied'), expired: t('perm.expired'), pending: '' };
    const row = h('div', `perm-done ${item.state}`);
    // "Allowed · Command": the outcome first, so it reads the same whatever the tool's name.
    row.append(icon(item.state === 'allowed' ? ICONS.check : ICONS.remove), h('span', '', labels[item.state]), h('span', 'perm-done-sep', '·'), h('b', '', item.tool));
    if (item.summary) row.append(h('span', 'perm-done-summary', item.summary));
    return row;
  }
}
