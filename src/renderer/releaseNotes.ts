import { NOTE_SECTIONS, type Notes } from '../shared/releaseNotes';
import type { HubApi } from '../shared/types';
import { h } from './dom';
import { t } from './i18n';

// What changed since the last start, over the window once: Ajouté / Modifié / Supprimé, one short line each, the newest first and the others on request. The main
// process works out the lines (main/releaseNotes.ts); shown means seen, a reload of the window shows them no more.

/** Shows the notes if there are any, unless `busy` (the settings are open): they then wait for the next start. */
export async function showReleaseNotes(hub: HubApi, busy: () => boolean): Promise<void> {
  const notes = await hub.releaseNotes().catch(() => null);
  if (!notes || busy()) return;
  hub.releaseNotesSeen();
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = h('div', 'notes-overlay');
  overlay.dataset.view = 'release-notes';
  const card = h('div', 'notes-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'notes-title');
  const title = h('h2', 'notes-title', t('notes.title'));
  title.id = 'notes-title';
  const body = h('div', 'notes-body');
  const fill = (shown: Notes) => {
    body.replaceChildren(title, h('p', 'notes-lead', t('notes.lead')));
    for (const section of NOTE_SECTIONS) {
      if (shown[section].length === 0) continue;
      const list = h('ul', 'notes-list');
      list.append(...shown[section].map((line) => h('li', '', line)));
      const block = h('section', `notes-section ${section}`);
      block.append(h('h3', 'notes-label', t(`notes.${section}`)), list);
      body.append(block);
    }
  };
  fill(notes.latest);
  const foot = h('div', 'notes-foot');
  const count = (n: Notes) => NOTE_SECTIONS.reduce((sum, s) => sum + n[s].length, 0);
  if (count(notes) > count(notes.latest)) {
    const all = h('button', 'btn ghost', t('notes.all', { n: count(notes) }));
    all.type = 'button';
    all.addEventListener('click', () => {
      fill(notes);
      all.remove();
      close.focus();
    });
    foot.append(all);
  }
  const close = h('button', 'btn primary', t('notes.close'));
  close.type = 'button';
  foot.append(close);
  card.append(body, foot);
  overlay.append(card);

  const done = () => {
    overlay.classList.add('closing');
    document.removeEventListener('keydown', onKey, true);
    window.setTimeout(() => overlay.remove(), 240);
    if (returnFocus?.isConnected) returnFocus.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return done();
      // The buttons are the dialog's only stops.
      const stops = [...foot.querySelectorAll('button')];
      stops[(stops.indexOf(document.activeElement as HTMLButtonElement) + 1) % stops.length].focus();
    }
  };
  close.addEventListener('click', done);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) done();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  close.focus();
}
