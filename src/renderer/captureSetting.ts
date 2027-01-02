import { captureShortcutDefault, pressedShortcut, shortcutLabel } from '../shared/shortcut';
import type { CaptureState, HubApi } from '../shared/types';
import { h, icon, ICONS, mark } from './dom';
import { LANG, PLATFORM, t } from './i18n';

type ShortcutAction = 'change' | 'cancel' | 'off' | 'on';

/**
 * The capture shortcut in the settings: which keys it is, whether the system gave them, and new ones read as they are
 * pressed. The same element through the page's redraws, which would otherwise end a reading under way.
 */
export class CaptureSetting {
  private readonly el = h('div', 'setup-field');
  private state: CaptureState | null = null;
  private reading = false;
  /** The last keys pressed cannot be a shortcut. */
  private refused = false;

  constructor(
    private readonly hub: HubApi,
    private readonly save: (shortcut: string) => Promise<void>,
  ) {}

  /** Out of view where the screen cannot be captured. */
  field(): HTMLElement {
    void this.hub.captureState().then((state) => {
      this.state = state;
      if (!this.reading) this.draw();
    });
    this.draw();
    return this.el;
  }

  /** The page is left: no key is read any more. */
  stop(): void {
    if (!this.reading) return;
    this.reading = this.refused = false;
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKey, true);
    window.removeEventListener('blur', this.onBlur);
    this.hub.captureReading(false);
    this.draw();
    this.el.querySelector('button')?.focus();
  }

  private readonly onBlur = () => this.stop();

  private start(): void {
    this.reading = true;
    // Its own keys must reach this page rather than start a capture.
    this.hub.captureReading(true);
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKey, true);
    window.addEventListener('blur', this.onBlur);
    this.draw();
    this.el.querySelector('button')?.focus();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    // Windows tells the page about Print Screen when it comes up only.
    if (e.type === 'keyup' && e.code !== 'PrintScreen' && e.key !== 'PrintScreen') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.key === 'Escape') return this.stop();
    const shortcut = pressedShortcut(e, PLATFORM);
    if (shortcut === null) return;
    if (shortcut) return this.take(shortcut);
    this.refused = true;
    this.draw();
  };

  private take(shortcut: string): void {
    this.stop();
    void this.save(shortcut);
  }

  private button(label: string, action: ShortcutAction, run: () => void, cls = 'btn small'): HTMLButtonElement {
    const b = mark(h('button', cls, label), `capture.shortcut-${action}`);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }

  private draw(): void {
    const { state } = this;
    this.el.hidden = !state?.supported;
    if (!state?.supported) return;
    const keys = shortcutLabel(state.shortcut, PLATFORM, LANG);
    const row = h('div', 'setup-row');
    const notes: HTMLElement[] = [];
    if (this.reading) {
      const press = h('span', 'capture-press', t('setup.capture.press'));
      press.setAttribute('role', 'status');
      row.append(press, this.button(t('setup.cancel'), 'cancel', () => this.stop(), 'btn small ghost'));
      if (this.refused) notes.push(warning(t('setup.capture.refused')));
    } else {
      row.append(keys ? h('kbd', 'kbd', keys) : h('span', 'setup-hint', t('setup.capture.none')));
      row.append(this.button(t('setup.capture.change'), 'change', () => this.start()));
      if (keys) row.append(this.button(t('setup.capture.off'), 'off', () => this.take(''), 'btn small ghost'));
      else row.append(this.button(t('setup.capture.on'), 'on', () => this.take(captureShortcutDefault(PLATFORM)), 'btn small ghost'));
      if (keys && !state.registered) notes.push(warning(t('setup.capture.taken', { keys })));
    }
    this.el.replaceChildren(h('div', 'setup-label', t('setup.capture')), h('div', 'setup-hint', t('setup.capture.hint')), row, ...notes);
  }
}

function warning(text: string): HTMLElement {
  const el = h('div', 'capture-warning');
  el.setAttribute('role', 'alert');
  el.append(icon(ICONS.keyboard, 'ico small'), h('span', '', text));
  return el;
}
