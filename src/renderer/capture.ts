import { parseSlash } from '../shared/slash';
import { defaultTarget } from '../shared/captureTarget';
import { shortcutLabel } from '../shared/shortcut';
import type { CaptureResult, CaptureState, HubApi, SessionView } from '../shared/types';
import { fileInput, toAttachment, type Attachment } from './attachments';
import type { ChatView } from './chat';
import { displayName, h, icon, ICONS } from './dom';
import { LANG, PLATFORM, t } from './i18n';
import { captureErrorText, captureInSketch, offScreen, openSketch } from './sketch';

// A capture of the screen, from the gesture to the session: the button of a message field, the palette or the global
// shortcut (main/capture.ts) gives a picture, the sketch window opens on it with a message and a session under it, and
// what leaves takes the way of any pasted image (attachments.ts, then the hub's `send`).

export interface CaptureDeps {
  hub: HubApi;
  /** The sessions a message can go to, the master first. */
  targets(): SessionView[];
  /** The conversations in view, the one in use first. */
  shown(): (string | null)[];
  /** The topic a message to the master goes in. */
  topic(): { id: string; title: string } | null;
  /** Who runs the session's model, as the app names them; '' when it is not known. */
  provider(s: SessionView): string;
  /** Opens the session's conversation, its message field in view when it is `toWrite` in it; null when it cannot. */
  open(id: string, toWrite: boolean): ChatView | null;
}

let deps: CaptureDeps | null = null;
let state: CaptureState | null = null;
const watchers: ((s: CaptureState) => void)[] = [];
/** What went wrong with the last capture, until it is closed or another one starts. */
let notice: HTMLElement | null = null;

export function initCapture(d: CaptureDeps): void {
  deps = d;
  d.hub.onCapture((result) => void take(result, null));
  window.addEventListener('hub-settings', () => void refresh());
  void refresh();
}

async function refresh(): Promise<void> {
  if (!deps) return;
  state = await deps.hub.captureState();
  for (const tell of watchers) tell(state);
}

/** Whether this computer can capture its screen, now and each time the settings change it. */
export function onCaptureState(tell: (s: CaptureState) => void): void {
  watchers.push(tell);
  if (state) tell(state);
}

export const canCapture = () => state?.supported === true;

/** The keys that capture from anywhere, as the keyboard says them; '' when they do not work. */
export const captureKeys = (s = state): string => (s?.registered ? shortcutLabel(s.shortcut, PLATFORM, LANG) : '');

/**
 * On the user's click or key. `from`: the conversation it was asked in, where the capture goes unless they say otherwise.
 * `wait`: the time what was clicked (a menu, a tooltip) takes to leave the screen before it is pictured.
 */
export async function startCapture(from: string | null = null, wait = 120): Promise<void> {
  if (!deps) return;
  notice?.remove();
  await offScreen(wait);
  await take(await deps.hub.capture().catch((): CaptureResult => ({ ok: false, error: 'failed' })), from);
}

async function take(result: CaptureResult, from: string | null): Promise<void> {
  if (!deps) return;
  notice?.remove();
  if (!result.ok) {
    const text = captureErrorText(result.error);
    if (text) say(text, from);
    return;
  }
  const { picture } = result;
  // Drawing already: the capture becomes the page, as one taken from that window.
  if (captureInSketch(picture)) return;
  try {
    const image = await createImageBitmap(new Blob([picture.bytes as Uint8Array<ArrayBuffer>], { type: picture.type }));
    if (!edit(deps, image, from)) image.close();
  } catch {
    say(captureErrorText('failed'), from);
  }
}

/** In a corner, without covering anything: why there is no capture, and another try. */
function say(text: string, from: string | null): void {
  const el = h('div', 'news-toast');
  el.setAttribute('role', 'alert');
  const again = h('button', 'btn small', t('capture.retry'));
  again.dataset.track = 'capture.retry';
  again.addEventListener('click', () => void startCapture(from));
  const row = h('div', 'space-actions');
  row.append(again);
  const body = h('div', 'news-toast-text');
  body.append(h('div', '', text), row);
  const close = h('button', 'icon-btn news-toast-close');
  close.title = t('news.close');
  close.setAttribute('aria-label', close.title);
  close.dataset.track = 'capture.dismiss';
  close.append(icon(ICONS.remove));
  close.addEventListener('click', () => el.remove());
  el.append(icon(ICONS.capture, 'ico'), body, close);
  notice = el;
  (document.querySelector('.news-stack') ?? document.body.appendChild(h('div', 'news-stack'))).append(el);
}

/** The window: the picture to draw on, the message and the session it goes to. False when it is open already. */
function edit({ hub, targets, shown, topic, provider, open }: CaptureDeps, image: ImageBitmap, from: string | null): boolean {
  const message = h('textarea', 'setup-textarea capture-message');
  message.rows = 1;
  message.placeholder = t('capture.message');
  message.setAttribute('aria-label', message.placeholder);

  const select = h('select', 'setup-select');
  select.dataset.track = 'capture.target';
  const label = h('label', 'capture-to');
  label.append(h('span', '', t('capture.to')), select);
  const privacy = h('span', 'capture-privacy');
  const target = () => targets().find((s) => s.id === select.value);
  const fill = (id: string | null) => {
    const filed = topic();
    select.replaceChildren(
      ...targets().map((s) => {
        const option = h('option', '', s.role === 'master' && filed ? `${displayName(s)} · ${filed.title}` : displayName(s));
        option.value = s.id;
        return option;
      }),
    );
    select.value = id ?? '';
    tell();
  };
  const tell = () => {
    const s = target();
    const name = s ? provider(s) : '';
    privacy.textContent = privacy.title = name ? t('capture.privacy', { provider: name }) : t('capture.privacyAny');
  };
  select.addEventListener('change', tell);
  fill(defaultTarget(targets(), [from, ...shown()]));

  /** The session picked went while the window was open: another one is offered, the user's to confirm. */
  const gone = () => {
    fill(defaultTarget(targets(), shown()));
    return t('capture.gone');
  };
  const to = h('div', 'capture-line');
  to.append(label, privacy);
  const rows = h('div', 'capture-rows');
  rows.append(message, to);
  return openSketch({
    image,
    rows,
    message,
    send: async (file, closed) => {
      const text = message.value.trim();
      // A command runs in its conversation, where the app says what it does.
      if (parseSlash(text)) return t('capture.command');
      let attachment: Attachment;
      let files;
      try {
        attachment = await toAttachment(file, (f) => hub.pathOf(f));
        files = attachment.kind === 'file' ? [await fileInput(attachment)] : [];
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      if (closed()) return null;
      const s = target();
      if (!s) return gone();
      hub.send(s.id, text, attachment.kind === 'image' ? [attachment.image] : [], s.role === 'master' ? (topic()?.id ?? null) : null, files);
      const view = open(s.id, false);
      view?.showEnd();
      view?.focus();
      return null;
    },
    attach: (file) => {
      const s = target();
      const view = s && open(s.id, true);
      return view ? view.addCapture(file, message.value.trim()) : gone();
    },
  });
}
