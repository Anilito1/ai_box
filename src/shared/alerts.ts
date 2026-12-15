/** Sounds and system notifications: when a session asks for an approval, and when the master answers. */
export interface AlertSettings {
  /** The whole feature, off by default: switched off, the hub plays nothing and notifies nothing (the taskbar still flashes). */
  enabled: boolean;
  /** A short sound when a session (master or worker) waits for an approval. */
  permissionSound: boolean;
  /** A softer sound when the master ends a turn: its answer is there. The workers' turns stay silent. */
  answerSound: boolean;
  /** A system notification for both, while the window is not in front; a click brings it back on the session. */
  notifications: boolean;
}

/** Opt-in: the switch is off, the three choices behind it ready for the day it is turned on. */
export const ALERT_DEFAULTS: AlertSettings = { enabled: false, permissionSound: true, answerSound: true, notifications: true };

/** `permission`: a session waits for an approval; `answer`: the master ended a turn. */
export type AlertKind = 'permission' | 'answer';

/** What a moment calls for: a sound in the window, a notification of the system. */
export function alertFor(kind: AlertKind, a: AlertSettings, focused: boolean): { sound: boolean; notify: boolean } {
  if (!a.enabled) return { sound: false, notify: false };
  return { sound: kind === 'permission' ? a.permissionSound : a.answerSound, notify: a.notifications && !focused };
}
