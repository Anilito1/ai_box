/** Sounds and system notifications: an approval to give, a question of the master, its answer to a message of the user. */
export interface AlertSettings {
  /** The whole feature, off by default: switched off, the hub plays nothing and notifies nothing (the taskbar still flashes). */
  enabled: boolean;
  /** A short sound when a session (master or worker) waits for an approval, or the master for an answer. */
  permissionSound: boolean;
  /** A softer sound when the master has answered the user. Its other turns (a report, a round) and the workers' stay silent. */
  answerSound: boolean;
  /** A system notification for each, while the window is not in front; a click brings it back on the session, or the topic. */
  notifications: boolean;
}

/** Opt-in: the switch is off, the three choices behind it ready for the day it is turned on. */
export const ALERT_DEFAULTS: AlertSettings = { enabled: false, permissionSound: true, answerSound: true, notifications: true };

/** `permission`: a session waits for an approval; `question`: the master for the user's answer; `answer`: it answered them. */
export type AlertKind = 'permission' | 'question' | 'answer';

/** What a moment calls for: a sound in the window, a notification of the system. */
export function alertFor(kind: AlertKind, a: AlertSettings, focused: boolean): { sound: boolean; notify: boolean } {
  if (!a.enabled) return { sound: false, notify: false };
  return { sound: kind === 'answer' ? a.answerSound : a.permissionSound, notify: a.notifications && !focused };
}
