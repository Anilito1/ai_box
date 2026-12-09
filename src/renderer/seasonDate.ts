// When December's decoration shows: pure, so that it is tested without a page.

/** December in the user's own time zone. */
export const isDecember = (now: Date): boolean => now.getMonth() === 11;

export const seasonOn = (enabled: boolean, now: Date): boolean => enabled && isDecember(now);

/** Milliseconds to the next local midnight, when the month may turn. */
export function untilTomorrow(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

/** When to look at the date again: just after the next local midnight, or within the hour. */
export const nextLook = (now: Date): number => Math.min(untilTomorrow(now) + 1000, 3_600_000);
