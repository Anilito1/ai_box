import type { RemoteRefusal } from '../../shared/types';

/** Remote Control refused, for a reason the interface has a way out of. */
export class RemoteRefused extends Error {
  constructor(
    readonly why: RemoteRefusal,
    detail: string,
  ) {
    super(detail);
  }
}
