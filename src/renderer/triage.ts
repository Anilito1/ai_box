import { groupVerdict, markOf, NO_TRIAGE, TRIAGE_ERRORS, type TriageMark, type TriageScope, type TriageVerdict, type TriageView } from '../shared/triage';
import type { HubApi } from '../shared/types';
import { ago, h, icon, ICONS } from './dom';
import { t, tn, type Key } from './i18n';

// The sorting by an agent, as the view of ephemeral files shows it: the button that asks for it, how far it is, and its
// opinions next to the elements. All the agent wrote is set as text. "Delete all" only asks: the main process checks
// each element again.

/** In a row that opens on a click, Enter or Space: what is done on the button stays with it. */
function apart(b: HTMLButtonElement, act: () => void): HTMLButtonElement {
  b.addEventListener('keydown', (e) => e.stopPropagation());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    act();
  });
  return b;
}

const errorText = (error: string) => ((TRIAGE_ERRORS as readonly string[]).includes(error) ? t(`triage.err.${error}` as Key) : error);

/** One list's sorting: a project's scan, or the copies of projects. */
export class Triage {
  view: TriageView = NO_TRIAGE;
  private target = '';
  private scanId = '';
  /** Refused before it began: nothing of it is in the main process. */
  private refused = '';
  /** Each look in turn: an answer that comes late never replaces a newer one. */
  private asked = 0;

  constructor(
    private readonly hub: HubApi,
    private readonly redraw: () => void,
  ) {}

  get running(): boolean {
    return this.view.run?.state === 'running';
  }

  /** What is on screen now: opinions of another list, or of an older scan, go. */
  show(target: string, scanId = ''): void {
    if (target === this.target && scanId === this.scanId) return;
    // A new scan of the same project keeps the state of the sorting under way; its marks go by the new ids.
    this.view = { ...NO_TRIAGE, off: this.view.off, run: target === this.target ? this.view.run : null };
    Object.assign(this, { target, scanId, refused: '' });
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.target) return;
    const turn = ++this.asked;
    const view = await this.hub.triageView(this.target, this.scanId).catch(() => null);
    if (!view || turn !== this.asked) return;
    this.view = view;
    this.redraw();
  }

  private async start(scope: TriageScope): Promise<void> {
    this.refused = '';
    const { target } = this;
    const error = await this.hub.triageStart(target, this.scanId, scope).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (target !== this.target) return;
    this.refused = error;
    await this.refresh();
    if (error) this.redraw();
  }

  mark(key: string | number): TriageMark | null {
    return markOf(this.view, key);
  }

  /** The verdict of a group; none while an agent is at it. */
  group(keys: (string | number)[]): TriageVerdict | null {
    return this.running ? null : groupVerdict(keys.map((k) => this.mark(k)));
  }

  // ---------- what it draws ----------

  /** "Have an agent sort it", for the whole list. */
  button(): HTMLButtonElement {
    const b = h('button', 'btn small purge-sort', t('triage.start'));
    b.title = t(this.view.off ? 'triage.off' : 'triage.start.hint');
    b.prepend(icon(ICONS.sparkle));
    b.dataset.track = 'purge.agent-start';
    b.disabled = this.running || !!this.view.off;
    b.addEventListener('click', () => void this.start({}));
    return b;
  }

  /** The same for one group, as an icon at the end of its row. */
  groupButton(scope: TriageScope, label: string, track: 'purge.agent-start-group' | 'purge.agent-start-folder'): HTMLButtonElement {
    // A folder's appears under the pointer, as its other actions; a group's row has none to hide among.
    const b = h('button', `icon-btn${track === 'purge.agent-start-folder' ? ' caps-more' : ''}`);
    b.title = this.view.off ? t('triage.off') : label;
    b.setAttribute('aria-label', label);
    b.append(icon(ICONS.sparkle));
    b.dataset.track = track;
    b.disabled = this.running || !!this.view.off;
    return apart(b, () => void this.start(scope));
  }

  /** "Delete all", for a group whose every element may go. */
  deleteAll(ask: () => void, track: 'purge.agent-delete-group' | 'purge.agent-delete-folder'): HTMLButtonElement {
    const b = h('button', 'btn ghost small purge-all', t('triage.deleteAll'));
    b.dataset.track = track;
    return apart(b, ask);
  }

  tag(verdict: TriageVerdict): HTMLElement {
    return h('span', `purge-tag purge-verdict ${verdict}`, t(`triage.v.${verdict}`));
  }

  /** The reason of a mark, with what the code holds against it. */
  reason(mark: TriageMark): string {
    if (mark.stale) return `${t('triage.stale')} (${mark.reason})`;
    const caps = mark.caps.map((c) => t((c === 'uncommitted' || c === 'gitUnknown' || c === 'alive' || c === 'cited' ? `triage.cap.${c}` : `tree.why.${c}`) as Key));
    return mark.verdict !== mark.said && caps.length ? `${t('triage.capped', { why: caps.join(', ') })} (${mark.reason})` : mark.reason;
  }

  /** The one reason a whole folder shares; nothing when its files have several. */
  shared(keys: (string | number)[]): string {
    const marks = keys.map((k) => this.mark(k));
    const first = marks[0];
    return first && marks.every((m) => m === first) ? this.reason(first) : '';
  }

  /** What the files of a folder add up to, when the agent did not say the same of them all. */
  mixed(keys: (string | number)[]): string {
    const n = this.count(keys);
    return t('triage.mixed', { deletable: n.deletable, keep: n.keep, check: n.check + n.none });
  }

  private count(keys: (string | number)[]): Record<TriageVerdict | 'none', number> {
    const n = { deletable: 0, keep: 0, check: 0, none: 0 };
    for (const k of keys) n[this.mark(k)?.verdict ?? 'none']++;
    return n;
  }

  /** How far it is, or how it ended. `keys`: the elements on screen that may go. */
  line(keys: (string | number)[]): HTMLElement | null {
    const { run } = this.view;
    if (this.view.off && !this.running) return h('div', 'setup-hint purge-triage', t('triage.off'));
    if (!run && !this.refused) return null;
    const line = h('div', 'setup-hint purge-triage');
    line.setAttribute('role', 'status');
    if (this.refused || !run) {
      line.classList.add('warn');
      line.append(h('span', '', t('triage.refused', { error: errorText(this.refused) })));
      return line;
    }
    if (run.state === 'running') {
      line.append(h('span', '', run.worker ? t('triage.running', { name: run.worker, done: run.judged, total: run.total }) : t('triage.preparing')));
      const stop = h('button', 'btn ghost small', t('triage.stop'));
      stop.dataset.track = 'purge.agent-stop';
      stop.addEventListener('click', () => void this.hub.triageStop(this.target));
      line.append(stop);
      return line;
    }
    if (run.state === 'failed') {
      line.classList.add('warn');
      line.append(h('span', '', t('triage.failed', { error: errorText(run.error) })));
      return line;
    }
    const n = this.count(keys);
    const parts = [t('triage.done', { ago: ago(run.endedAt ?? run.startedAt), deletable: n.deletable, keep: n.keep, check: n.check })];
    if (n.none) parts.push(tn('triage.unseen', n.none));
    if (run.error) parts.push(t('triage.cut', { error: errorText(run.error) }));
    line.append(h('span', '', parts.join(' ')));
    return line;
  }
}
