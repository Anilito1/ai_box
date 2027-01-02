import type { SessionView } from './types';

// Which session a capture goes to unless the user picks another one.

type Activity = Pick<SessionView, 'id' | 'createdAt' | 'busySince' | 'idleSince'>;

/** When it last did something, as far as the window knows: at work since, idle since, else its creation. */
export const lastActive = (s: Activity): number => Math.max(s.createdAt, s.busySince ?? 0, s.idleSince ?? 0);

/**
 * The first of the sessions in view that can take a message (`shown`, the one in use first), else the one that was
 * active last; null without any.
 */
export function defaultTarget(targets: Activity[], shown: (string | null | undefined)[]): string | null {
  const seen = shown.find((id) => targets.some((s) => s.id === id));
  if (seen) return seen;
  return targets.reduce<Activity | null>((best, s) => (!best || lastActive(s) > lastActive(best) ? s : best), null)?.id ?? null;
}
