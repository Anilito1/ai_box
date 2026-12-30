import { stepWait } from '../shared/quietView';
import { atBeat, offBeat } from './beat';
import { h, setText, setTitle } from './dom';
import { t } from './i18n';
import { presence } from './presence';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** The step under way, on one quiet line, while the conversation does not show them. Never announced: it changes all the time. */
export class StepLine {
  private shown = { text: '', at: 0 };
  private wanted = '';
  private readonly change = () => this.follow();

  constructor(readonly root = h('div', 'step-line')) {}

  /** `step`: the one under way, '' between two of them. */
  show(step: string): void {
    this.wanted = step;
    this.follow();
  }

  /** The turn is over, or it is another session's: nothing of it stays. */
  clear(): void {
    offBeat(this.change);
    this.shown = { text: '', at: 0 };
    this.wanted = '';
    this.write('', '');
  }

  private follow(): void {
    offBeat(this.change);
    const now = performance.now();
    const wait = stepWait(this.shown, this.wanted, now);
    if (wait > 0) return atBeat(this.change, now + wait);
    if (this.wanted !== this.shown.text) this.shown = { text: this.wanted, at: now };
    this.write(this.wanted ? `▸ ${this.wanted}` : t('card.working'), this.wanted);
  }

  private write(text: string, title: string): void {
    if (this.root.textContent === text) return;
    setText(this.root, text);
    setTitle(this.root, title);
    // From half there, never from nothing: a change, not a blink.
    if (text && !reducedMotion.matches && presence.focused) this.root.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }
}
