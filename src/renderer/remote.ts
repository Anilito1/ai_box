import { encode } from 'uqr';
import { remoteChip } from '../shared/remote';
import type { HubApi, RemoteApp, RemoteView, SessionView } from '../shared/types';
import { copyButton, h, icon, ICONS, mark, setHidden } from './dom';
import { t } from './i18n';
import { phonesView, refusedView } from './remotePhone';

const SVG = 'http://www.w3.org/2000/svg';

/** The QR code of a link as one SVG path: no markup is ever made from text. */
export function qrCode(text: string): SVGSVGElement {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'remote-qr');
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('remote.qr'));
  const back = document.createElementNS(SVG, 'rect');
  back.setAttribute('width', String(size));
  back.setAttribute('height', String(size));
  back.setAttribute('fill', '#fff');
  const dots = document.createElementNS(SVG, 'path');
  let d = '';
  data.forEach((row, y) => row.forEach((dark, x) => (d += dark ? `M${x} ${y}h1v1h-1z` : '')));
  dots.setAttribute('d', d);
  dots.setAttribute('fill', '#000');
  svg.append(back, dots);
  return svg;
}

/** What Remote Control is doing, in a few words: what the program said, never a guess. */
export function remoteLabel(r: RemoteView, app: RemoteApp): string {
  if (r.state === 'on') return t(app === 'chatgpt' ? 'remote.reachable' : r.connected ? 'remote.connected' : 'remote.ready');
  return t(`remote.${r.state}`);
}

/** Its tone: live once connected, waiting while it gets there or comes back. */
const toneOf = (r: RemoteView) => (r.state === 'on' && (r.connected || r.phones) ? 'on' : r.state === 'reconnecting' ? 'warn' : 'wait');

/**
 * The Remote Control of the composer's session: a switch in the composer bar wherever the session can have it (grey
 * off, blue on, as Claude Code says), and its panel (the link, its QR code for the Claude app, its state, the
 * permissions it is driven with, the button that turns it off), opened once it is turned on and by /remote-control.
 * Of a master on Codex, the panel holds the code, the phones and what ChatGPT refused (remotePhone.ts): the switch opens it.
 */
export class RemoteControl {
  readonly chip = mark(h('button', 'cbtn cbtn-remote'), 'composer.remote');
  readonly panel = h('div', 'remote-panel');
  private session: SessionView | null = null;
  private key = '';
  /** Asked open as it is being turned on: it opens once the session says so. */
  private wanted = false;
  /** The phone whose removal waits for a second click. */
  private removing = '';

  /** `turnOn`: the question that says with which permissions it will be driven, then the request. */
  constructor(
    private readonly hub: HubApi,
    private readonly turnOn: (s: SessionView) => void,
  ) {
    this.chip.hidden = true;
    this.panel.hidden = true;
    this.chip.addEventListener('click', () => this.toggle());
    this.panel.tabIndex = -1;
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', t('remote.title'));
    this.panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.close();
    });
  }

  private toggle(): void {
    const s = this.session;
    if (!s) return;
    if (s.remoteApp === 'chatgpt' && (s.remote || s.remoteRefused)) return this.panel.hidden ? this.open() : this.close();
    if (!s.remote) return this.turnOn(s);
    if (s.remote.state !== 'stopping') this.hub.setRemote(s.id, false);
  }

  open(): void {
    const s = this.session;
    this.wanted = !s?.remote && !s?.remoteRefused;
    if (this.wanted || !this.panel.hidden) return;
    this.panel.hidden = false;
    if (s?.remote?.phones) this.hub.remotePhones(s.id, 'read');
  }

  close(): void {
    setHidden(this.panel, true);
    if (!this.removing) return;
    // Opened again, it asks again before it removes a phone.
    this.removing = '';
    this.update(this.session, false);
  }

  /** Redrawn only when what it shows changed: a snapshot comes at every turn of every session. */
  update(s: SessionView | null, switched: boolean): void {
    this.session = s;
    // Shown for the session that asked: it closes when another one comes in the composer.
    if (switched) {
      this.wanted = false;
      this.removing = '';
      this.close();
    }
    const r = s?.remote ?? null;
    const refused = r ? null : (s?.remoteRefused ?? null);
    if (!r && !refused) this.close();
    const state = remoteChip(!!s?.remoteCapable, r);
    const key = JSON.stringify([s?.id, s?.remoteApp, s?.account, r, refused, s?.mode, state, this.removing]);
    if (key === this.key) return;
    this.key = key;
    this.chip.hidden = state === 'hidden';
    if (state !== 'hidden') this.drawChip(state, r, s!);
    if (!s || (!r && !refused)) return this.panel.replaceChildren();
    const held = this.panel.contains(document.activeElement);
    if (r) this.draw(s, r);
    else this.panel.replaceChildren(this.head('warn', t('remote.refused')), refusedView(this.hub, s, refused!.why, refused!.detail));
    // The keyboard stays in the panel: on the question just asked, or on the panel itself.
    if (held) (this.panel.querySelector<HTMLElement>('[data-sure]') ?? this.panel).focus();
    if (this.wanted) this.open();
  }

  /** Grey while off or being turned on, blue once on: the program's word, never the click's. */
  private drawChip(state: Exclude<ReturnType<typeof remoteChip>, 'hidden'>, r: RemoteView | null, s: SessionView): void {
    const on = state === 'on' || state === 'reconnecting';
    this.chip.className = `cbtn cbtn-remote${on ? ' on' : ''}`;
    this.chip.setAttribute('aria-pressed', String(on));
    this.chip.disabled = state === 'stopping';
    const said = r ? remoteLabel(r, s.remoteApp) : '';
    const phone = s.remoteApp === 'chatgpt';
    if (state === 'off') this.chip.title = t(!phone ? 'remote.chipOff' : s.remoteRefused ? 'remote.chipRefused' : 'remote.chipOff.chatgpt');
    else this.chip.title = state === 'stopping' ? said : `${said} · ${t(phone ? 'remote.chipPhones' : state === 'starting' ? 'remote.chipCancel' : 'remote.chipStop')}`;
    this.chip.replaceChildren(icon(ICONS.phone), h('span', '', t('remote.chip')));
  }

  private head(tone: string, state: string): HTMLElement {
    const head = h('div', 'remote-head');
    const close = h('button', 'icon-btn');
    close.title = t('remote.hide');
    close.setAttribute('aria-label', close.title);
    close.append(icon(ICONS.remove));
    close.addEventListener('click', () => this.close());
    head.append(h('span', `remote-dot ${tone}`), h('span', 'remote-title', t('remote.title')), h('span', 'remote-state', state), h('span', 'spacer'), close);
    return head;
  }

  /** A first click asks, the second removes the phone. */
  private remove(phone: string): void {
    const s = this.session;
    if (!s) return;
    const sure = this.removing === phone;
    this.removing = sure ? '' : phone;
    if (sure) this.hub.remotePhones(s.id, 'remove', phone);
    this.update(s, false);
  }

  private draw(s: SessionView, r: RemoteView): void {
    const head = this.head(toneOf(r), remoteLabel(r, s.remoteApp));
    const phone = s.remoteApp === 'chatgpt';
    const body = h('div', 'remote-body');
    const text = h('div', 'remote-text');
    if (r.url) {
      body.append(qrCode(r.url));
      const link = h('div', 'remote-link');
      const shown = h('span', 'remote-url', r.url.replace(/^https:\/\//, ''));
      shown.title = r.url;
      const openBtn = h('button', 'btn small');
      openBtn.append(icon(ICONS.external), h('span', '', t('remote.open')));
      openBtn.addEventListener('click', () => this.hub.openExternal(r.url));
      link.append(shown, copyButton(() => r.url, t('remote.copy')), openBtn);
      text.append(h('p', 'remote-hint', t('remote.hint')), link);
    } else if (r.phones && r.state !== 'stopping') {
      text.append(...phonesView(this.hub, s.id, r.phones, this.removing, (id) => this.remove(id)), h('p', 'remote-hint', t('remote.phone.sees')));
    } else {
      text.append(h('p', 'remote-hint', t(phone ? 'remote.waiting.chatgpt' : 'remote.waiting')));
    }
    const bypass = s.mode === 'bypassPermissions';
    text.append(h('p', bypass ? 'remote-mode danger' : 'remote-mode', bypass ? t('remote.bypass') : t('remote.mode', { mode: t(`mode.${s.mode ?? 'default'}`) })));
    const stop = h('button', 'btn small danger', t(r.state === 'stopping' ? 'remote.stopping' : 'remote.stop'));
    stop.disabled = r.state === 'stopping';
    stop.addEventListener('click', () => this.hub.setRemote(s.id, false));
    text.append(stop);
    body.append(text);
    this.panel.replaceChildren(head, body);
  }
}
