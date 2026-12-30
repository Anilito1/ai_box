import type { HubApi, RemotePhone, RemotePhones, RemoteRefusal, SessionView } from '../shared/types';
import { ago, clockText, copyButton, h, icon, ICONS, techDetails } from './dom';
import { t } from './i18n';

// Remote Control of a master on Codex: there is no link to open, each phone is let in once by a code typed in the
// ChatGPT app. What the panel shows then: the steps on the phone, the phones, or why ChatGPT refused and what to do.

const SECURITY = 'https://chatgpt.com/#settings/Security';

const button = (label: string, cls: string, onClick: () => void): HTMLButtonElement => {
  const b = h('button', `btn small ${cls}`.trim(), label);
  b.addEventListener('click', onClick);
  return b;
};
const steps = (lines: string[]): HTMLElement => {
  const list = h('ol', 'remote-steps');
  list.append(...lines.map((line) => h('li', '', line)));
  return list;
};
const settings = () => window.dispatchEvent(new CustomEvent('hub:open-settings', { detail: 'accounts' }));

/** The code and what to do with it, or how to get one. */
function pairing(hub: HubApi, id: string, p: RemotePhones): HTMLElement[] {
  const ask = () => hub.remotePhones(id, 'code');
  if (p.code) {
    const box = h('div', 'remote-code-box');
    const row = h('div', 'remote-link');
    const code = h('span', 'remote-code', p.code);
    row.append(code, copyButton(() => p.code, t('remote.phone.copy')));
    box.append(row, h('p', 'remote-hint', t('remote.phone.until', { time: clockText(p.until) })), button(t('remote.phone.newCode'), 'ghost', ask));
    const how = h('div', 'remote-text');
    how.append(
      h('p', 'remote-lead', t('remote.phone.how')),
      steps([t('remote.phone.step1'), t('remote.phone.step2'), t('remote.phone.step3'), t('remote.phone.step4')]),
      h('p', 'remote-hint', t('remote.phone.names')),
    );
    return [box, how];
  }
  if (p.pairing === 'asking') return [h('p', 'remote-hint', t('remote.phone.asking'))];
  if (p.pairing === 'expired' || p.pairing === 'failed') return [h('p', 'remote-hint', t(`remote.phone.${p.pairing}`)), button(t('remote.phone.newCode'), 'primary', ask)];
  if (p.pairing === 'paired') {
    const ok = h('p', 'remote-ok');
    ok.append(icon(ICONS.check), h('span', '', t(p.computer ? 'remote.phone.paired' : 'remote.phone.pairedPlain', { computer: p.computer })));
    return [ok];
  }
  return [];
}

function phoneRow(phone: RemotePhone, removing: boolean, onRemove: () => void): HTMLElement {
  const row = h('li', 'remote-phone');
  const name = h('span', 'remote-phone-name', phone.name || t('remote.phone.unnamed'));
  row.append(icon(ICONS.phone), name, h('span', 'remote-hint', phone.seen ? t('remote.phone.seen', { ago: ago(phone.seen) }) : ''), h('span', 'spacer'));
  const remove = button(t(removing ? 'remote.phone.removeSure' : 'remote.phone.remove'), removing ? 'danger' : 'ghost', onRemove);
  if (removing) remove.dataset.sure = '';
  row.append(remove);
  return row;
}

/** `removing`: the phone whose removal waits for a second click. */
export function phonesView(hub: HubApi, id: string, p: RemotePhones, removing: string, onRemove: (phone: string) => void): HTMLElement[] {
  const out: HTMLElement[] = [];
  const code = pairing(hub, id, p);
  if (code.length) {
    const pair = h('div', 'remote-body');
    pair.append(...code);
    out.push(pair);
  }
  if (!p.list) {
    const row = h('div', 'remote-row');
    row.append(h('p', 'remote-hint', t(p.unread ? 'remote.phone.unread' : 'remote.phone.reading')));
    if (p.unread) row.append(button(t('remote.phone.retry'), '', () => hub.remotePhones(id, 'read')));
    out.push(row);
  } else if (p.list.length) {
    const list = h('ul', 'remote-phone-list');
    list.setAttribute('aria-label', t('remote.phone.list'));
    list.append(...p.list.map((phone) => phoneRow(phone, removing === phone.id, () => onRemove(phone.id))));
    out.push(h('p', 'remote-lead', t('remote.phone.list')), list);
  } else if (!code.length) out.push(h('p', 'remote-hint', t('remote.phone.none')));
  if (!p.code && (p.pairing === '' || p.pairing === 'paired')) out.push(button(t(p.list?.length ? 'remote.phone.addMore' : 'remote.phone.add'), p.list?.length ? '' : 'primary', () => hub.remotePhones(id, 'code')));
  return out;
}

/** ChatGPT said no: why in one sentence, what to do, the buttons that do it, its own words folded. */
export function refusedView(hub: HubApi, s: SessionView, why: RemoteRefusal, detail: string): HTMLElement {
  const box = h('div', 'remote-text');
  const signIn = () => button(t('remote.refused.signInAgain'), '', () => void hub.accountLogin(s.account).then((opened) => opened || settings()));
  const first: Partial<Record<RemoteRefusal, () => HTMLElement[]>> = {
    mfa: () => [button(t('remote.refused.openSecurity'), '', () => hub.openExternal(SECURITY)), signIn()],
    signIn: () => [signIn()],
    plan: () => [button(t('remote.refused.accounts'), '', settings)],
    version: () => [button(t('remote.refused.accounts'), '', settings)],
  };
  const row = h('div', 'remote-row');
  row.append(
    ...(first[why]?.() ?? []),
    button(t('remote.phone.retry'), 'primary', () => hub.setRemote(s.id, true)),
    button(t('remote.refused.later'), 'ghost', () => hub.setRemote(s.id, false)),
  );
  box.append(h('p', 'remote-lead', t(`remote.refused.${why}`)), steps(t(`remote.refused.${why}.steps`).split('\n')), row);
  if (detail) box.append(techDetails(detail));
  return box;
}
