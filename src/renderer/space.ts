import { formatBytes } from '../shared/purge';
import type { HubApi } from '../shared/types';
import { h, icon, ICONS } from './dom';
import { LANG, t } from './i18n';

// Cards about the disk's room: the scratch a removed worker leaves, and a disk nearly full. Each stays until answered.

const size = (bytes: number) => formatBytes(bytes, LANG === 'fr' ? 'fr' : 'en');
const NAMES = 2;
const DONE_MS = 6_000;

const stack = () => document.querySelector('.news-stack') ?? document.body.appendChild(h('div', 'news-stack'));

function card(text: string, actions: (done: (text?: string) => void) => HTMLButtonElement[], closed: () => void): HTMLElement {
  const el = h('div', 'news-toast space-toast');
  el.setAttribute('role', 'status');
  const line = h('div', '', text);
  const row = h('div', 'space-actions');
  const body = h('div', 'news-toast-text');
  body.append(line, row);
  const close = h('button', 'icon-btn news-toast-close');
  close.title = t('news.close');
  close.setAttribute('aria-label', t('news.close'));
  close.append(icon(ICONS.remove));
  close.addEventListener('click', () => {
    closed();
    el.remove();
  });
  row.append(
    ...actions((said) => {
      if (!said) return el.remove();
      line.textContent = said;
      row.remove();
      window.setTimeout(() => el.remove(), DONE_MS);
    }),
  );
  el.append(icon(ICONS.broom, 'ico'), body, close);
  return el;
}

function button(label: string, cls: string, onClick: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = h('button', `btn small ${cls}`, label);
  b.addEventListener('click', () => onClick(b));
  return b;
}

export function initSpace(hub: HubApi, openPurge: () => void): void {
  let low: HTMLElement | null = null;
  let unsaved: HTMLElement | null = null;
  let full = false;
  hub.onSpace((n) => {
    if (n.kind === 'unsaved' || n.kind === 'saved') {
      unsaved?.remove();
      unsaved = null;
      if (n.kind === 'saved') return;
      if (n.full) low?.remove(); // The same news, worse.
      full = n.full;
      unsaved = card(t(n.full ? 'space.unsaved.full' : 'space.unsaved'), (done) => (n.full ? [button(t('space.low.see'), '', () => (done(), openPurge()))] : []), () => undefined);
      return stack().append(unsaved);
    }
    if (n.kind === 'low') {
      low?.remove();
      if (full && unsaved?.isConnected) return;
      low = card(t('space.low', { free: size(n.free) }), (done) => [button(t('space.low.see'), '', () => (done(), openPurge()))], () => undefined);
      stack().append(low);
      return;
    }
    const names = n.names.slice(0, NAMES).join(', ') + (n.names.length > NAMES ? ` +${n.names.length - NAMES}` : '');
    const leave = () => void hub.leaveDrafts(n.id);
    stack().append(
      card(
        t('space.drafts', { names, size: size(n.bytes) }),
        (done) => [
          button(t('space.drafts.trash'), '', (b) => {
            b.disabled = true;
            void hub.trashDrafts(n.id).then((all) => done(t(all ? 'space.drafts.done' : 'space.drafts.partly')), () => done(t('space.drafts.partly')));
          }),
          button(t('space.drafts.keep'), 'ghost', () => (leave(), done())),
        ],
        leave,
      ),
    );
  });
}
