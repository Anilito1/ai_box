/**
 * S11, the check that runs no model: the hub's own launch settings bring no conversation the user reads under the
 * model's window, give a mission worker the hub's own, and renew none early. `h`: what harness.ts exports, of the
 * current tree or of a reference that may lack some of it. Returns what is wrong ([] = passed).
 */
export function staticChecks(h) {
  const out = [];
  const windowOf = (spec) => h.launchSettings?.({ ultracode: false, ...spec })?.autoCompactWindow;
  const worker = windowOf({ role: 'worker' });
  if (h.workerWindow !== undefined && worker !== h.workerWindow) out.push(`worker autoCompactWindow ${worker}, not ${h.workerWindow}`);
  const opened = windowOf({ role: 'worker', userOpened: true });
  if (opened !== 1_000_000) out.push(`the user's own conversation autoCompactWindow ${opened}`);
  const master = windowOf({ role: 'master' });
  if (master !== undefined) out.push(`master autoCompactWindow ${master}`);
  if (!h.fullWindow || !/\[1m\]$/.test(h.fullWindow('claude-fable-5-2'))) out.push('Fable launched without its 1M variant');
  if ((h.renewal?.FRESH_START_PCT ?? 90) < 90) out.push(`ad-hoc worker renewed at ${h.renewal.FRESH_START_PCT}%`);
  if (h.renewal?.STALE_CACHE_MS) out.push('permanent worker renewed after an idle hour');
  return out;
}
