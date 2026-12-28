import { showInvisible, type LocalFileAction, type LocalFileChoice, type LocalFileResult } from '../shared/localFiles';
import { h } from './dom';
import { t } from './i18n';

// A local link a click did not open (a script, a program, an unknown type, a protected path): a small window says what it
// is, shows its first lines when it is text, and offers what can be done. Running takes a click on its own button; the
// main process checks each action again (main/localFiles.ts).

let isOpen = false;
/** The second click of a double-click on the link lands in the window just opened: it neither runs nor closes it. */
const SETTLE_MS = 500;

/** The window is open: the app's own shortcuts wait. */
export const fileActionsOpen = () => isOpen;

function lead(file: LocalFileChoice): string {
  if (file.kind === 'protected') return t(file.reason === 'system' ? 'fileAction.lead.system' : 'fileAction.lead.private');
  return t(file.kind === 'executable' ? 'fileAction.lead.executable' : 'fileAction.lead.other');
}

/** Asks main for an action on the file that was clicked, named as it was then: main resolves and checks it again each time. */
export type FileOpener = (action: LocalFileAction, digest?: string) => Promise<LocalFileResult>;

export function openFileActions(act: FileOpener, file: LocalFileChoice): void {
  if (isOpen) return;
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = h('div', 'notes-overlay');
  const card = h('div', 'notes-card file-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'file-title');
  card.setAttribute('aria-describedby', 'file-lead');
  // An override or a zero-width character must not hide the real name or extension.
  const shown = showInvisible(file.path);
  const title = h('h2', 'notes-title file-title', shown.split(/[\\/]/).filter(Boolean).at(-1) ?? shown);
  title.id = 'file-title';
  const intro = h('p', 'notes-lead', lead(file));
  intro.id = 'file-lead';
  const body = h('div', 'notes-body');
  body.append(title, intro, h('div', 'file-path', shown));
  if (file.changed) body.append(h('p', 'conv-error', t('fileAction.changed')));
  if (file.preview !== undefined) {
    // Text only, never markup: main already turned controls and invisible characters into visible marks.
    const preview = h('pre', 'file-preview', file.preview === '' ? t('fileAction.empty') : file.preview);
    preview.tabIndex = 0;
    preview.setAttribute('aria-label', t('fileAction.preview'));
    body.append(h('p', 'notes-label', t('fileAction.preview')), preview);
    if (file.truncated) body.append(h('p', 'file-note', t('fileAction.truncated')));
  } else if (file.kind !== 'protected') body.append(h('p', 'file-note', t('fileAction.binary')));
  const error = h('p', 'conv-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  body.append(error);

  const foot = h('div', 'notes-foot file-foot');
  const button = (label: string, cls: string) => {
    const b = h('button', `btn ${cls}`, label);
    b.type = 'button';
    return b;
  };
  const copy = button(t('fileAction.copy'), 'small');
  foot.append(copy);
  const actions: [LocalFileAction, HTMLButtonElement][] = [];
  if (file.actions.includes('reveal')) actions.push(['reveal', button(t('fileAction.reveal'), 'small')]);
  if (file.actions.includes('edit')) actions.push(['edit', button(t('fileAction.edit'), 'small')]);
  foot.append(...actions.map(([, b]) => b));
  const cancel = button(t('fileAction.cancel'), 'ghost small file-cancel');
  foot.append(cancel);
  if (file.actions.includes('run')) {
    const run = button(t(file.kind === 'executable' ? 'fileAction.run' : 'fileAction.openDefault'), file.kind === 'executable' ? 'small danger' : 'small');
    if (file.kind === 'executable') run.title = t('fileAction.runHint');
    actions.push(['run', run]);
    foot.append(run);
  }
  card.append(body, foot);
  overlay.append(card);

  // Closed once: a reply that arrives after Escape neither reopens it nor closes the next one.
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    overlay.classList.add('closing');
    document.removeEventListener('keydown', onKey, true);
    window.setTimeout(() => overlay.remove(), 240);
    isOpen = false;
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      done();
    } else if (e.key === 'Tab') {
      // The window's own stops only.
      const stops = [...card.querySelectorAll<HTMLElement>('button:not([disabled]), pre[tabindex]')];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
      e.preventDefault();
      stops[next].focus();
    } else if (e.ctrlKey || e.metaKey || e.altKey) {
      // The app's shortcuts (palette, settings, workers) wait while the window is open; copying a selection still works.
      e.stopPropagation();
    }
  };
  const opened = performance.now();
  const settled = (e: MouseEvent) => e.detail <= 1 && performance.now() - opened >= SETTLE_MS;
  cancel.addEventListener('click', (e) => settled(e) && done());
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && settled(e)) done();
  });
  copy.addEventListener('click', (e) => {
    if (!settled(e)) return;
    void navigator.clipboard.writeText(file.path).then(
      () => {
        copy.textContent = t('fileAction.copied');
        window.setTimeout(() => (copy.textContent = t('fileAction.copy')), 1200);
      },
      () => {
        error.textContent = t('fileAction.copyFailed');
        error.hidden = false;
      },
    );
  });
  let busy = false;
  for (const [action, b] of actions) {
    b.addEventListener('click', (e) => {
      if (busy || !settled(e)) return;
      busy = true;
      error.hidden = true;
      void act(action, action === 'run' ? file.digest : undefined).then(
        (result) => {
          busy = false;
          if (closed) return;
          if (result.ok) return done();
          if (result.error === 'choose') {
            // The file changed since it was shown: the window shows it again, and nothing ran.
            done();
            return openFileActions(act, result.file);
          }
          error.textContent = t(`localFile.${result.error}`);
          error.hidden = false;
        },
        () => {
          busy = false;
          if (closed) return;
          error.textContent = t('localFile.failed');
          error.hidden = false;
        },
      );
    });
  }
  document.addEventListener('keydown', onKey, true);
  isOpen = true;
  document.body.append(overlay);
  // Enter right after the click must not run anything.
  cancel.focus();
}
