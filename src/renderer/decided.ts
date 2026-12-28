import type { SessionView } from '../shared/types';
import { t, type Key } from './i18n';

type Decided = Pick<SessionView, 'modelBy' | 'effortBy'>;

/** "Model: your pick. Effort: its post's setting." */
export function decidedText(s: Decided): string {
  return t('decided.text', { model: t(`decided.${s.modelBy}` as Key), effort: t(`decided.${s.effortBy}` as Key) });
}

/** A worker whose model or effort the user picked by hand. The user's own conversations are theirs to pick for: no mark. */
export function pickedByHand(s: Decided & Pick<SessionView, 'role' | 'userOpened'>): boolean {
  return s.role === 'worker' && !s.userOpened && (s.modelBy === 'user' || s.effortBy === 'user');
}

/** Where "Back to the usual setting" leads. */
export function backHint(s: Pick<SessionView, 'role' | 'userOpened' | 'post' | 'instance'>): Key {
  if (s.role !== 'worker' || s.userOpened) return 'decided.back.own';
  return s.post ? 'decided.back.worker' : s.instance ? 'decided.back.instance' : 'decided.back.adhoc';
}

/** "you picked its model and its effort by hand": only what was picked. */
export function pickedText(s: Decided): string {
  return t(s.modelBy !== 'user' ? 'decided.picked.effort' : s.effortBy !== 'user' ? 'decided.picked.model' : 'decided.picked.both');
}
