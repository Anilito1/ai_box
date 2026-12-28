import { readFileSync } from 'node:fs';

/** How a session's program ended without the hub asking: a signal it got, or the code it ended with. */
export type OutsideEnd = { signal: string } | { code: number };

/** Sessions whose programs ended within this long of the first one were stopped by the same thing. */
export const TOGETHER_MS = 3_000;
/** Programs that end together with a mere code that soon after their start do not work at all: starting them again would not help. */
export const RAN_MS = 60_000;

const SIGNALS: Record<number, string> = { 129: 'SIGHUP', 130: 'SIGINT', 137: 'SIGKILL', 143: 'SIGTERM' };

/** Read from the programs' own wording (the Agent SDK's, our Codex and Gemini clients'). Null: it stopped for another reason, which it says. */
export function outsideEnd(failure: string): OutsideEnd | null {
  const signal = /process terminated by signal (SIG[A-Z0-9]+)|^(?:codex|gemini) exited \((SIG[A-Z0-9]+)\)/.exec(failure);
  if (signal) return { signal: signal[1] ?? signal[2]! };
  const said = /process exited with code (\d+)|^(?:codex|gemini) exited \((\d+)\)/.exec(failure);
  if (!said) return null;
  const code = Number(said[1] ?? said[2]);
  return SIGNALS[code] ? { signal: SIGNALS[code] } : { code };
}

/** How many programs Linux ended for lack of memory since the computer started; null when it does not say. */
export function memoryKills(file = '/proc/vmstat'): number | null {
  try {
    const n = /^oom_kill (\d+)$/m.exec(readFileSync(file, 'utf8'));
    return n ? Number(n[1]) : null;
  } catch {
    return null;
  }
}
