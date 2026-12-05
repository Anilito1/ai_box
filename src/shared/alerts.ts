/** Sounds and system notifications: when a session asks for an approval, and when the master answers. */
export interface AlertSettings {
  /** A short sound when a session (master or worker) waits for an approval. */
  permissionSound: boolean;
  /** A softer sound when the master ends a turn: its answer is there. The workers' turns stay silent. */
  answerSound: boolean;
  /** A system notification for both, while the window is not in front; a click brings it back on the session. */
  notifications: boolean;
}

export const ALERT_DEFAULTS: AlertSettings = { permissionSound: true, answerSound: true, notifications: true };

/** `permission`: a session waits for an approval; `answer`: the master ended a turn. */
export type AlertKind = 'permission' | 'answer';

/** What a moment calls for: a sound in the window, a notification of the system. */
export function alertFor(kind: AlertKind, a: AlertSettings, focused: boolean): { sound: boolean; notify: boolean } {
  return { sound: kind === 'permission' ? a.permissionSound : a.answerSound, notify: a.notifications && !focused };
}
