/** Under this, the user is told the disk is nearly full. */
export const LOW_BYTES = 10 * 1024 ** 3;

/** The scratch of removed workers, still on the disk. */
export interface DraftOffer {
  id: string;
  names: string[];
  bytes: number;
}

export type SpaceNotice = ({ kind: 'drafts' } & DraftOffer) | { kind: 'low'; free: number } | Unsaved | { kind: 'saved' };

/** The conversations go on, but nothing of the hub is saved: the disk is full, or its folder cannot be written. */
export interface Unsaved {
  kind: 'unsaved';
  full: boolean;
}

/** Beside a scan: the folders it does not look into, and what is left on the disk (null when the system does not say). */
export interface PurgeSpace {
  skipped: number;
  free: number | null;
}
