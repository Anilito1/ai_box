import { mediaType } from './media';
import type { ChatItem, SessionView } from './types';

// The conversation without its steps (Settings › General): what stays in it, and the pace of the one line that says
// the step under way instead. No DOM: tested alone.

/** The images and videos a finished tool made for the user, from its result's "[name](<path>)". */
export function madeFiles(item: ChatItem): string[] {
  if (item.kind !== 'tool' || !item.result || item.isError) return [];
  const paths = [...item.result.matchAll(/\[[^\]\n]*\]\(<([^<>\n]+)>\)/g)].map((m) => m[1]);
  return [...new Set(paths.filter((path) => mediaType(path)))];
}

/** A video asked for (the hub's generate_video, as toolLabel names it): any other result may only quote a link. */
const delivers = (item: ChatItem) => item.kind === 'tool' && item.name === 'hub · generate_video' && madeFiles(item).length > 0;

/**
 * Left out when the steps are hidden: tools and thinking, check rounds, ends of background tasks, and in the master's
 * conversation the workers' reports, which its answers tell. A plan, a question and a video made for the user stay, as
 * do approvals, notices and the hub's warnings (a worker that crashed, a quota reached, a push that is not there).
 */
export function hiddenStep(item: ChatItem, role: SessionView['role']): boolean {
  if (item.kind === 'thinking') return true;
  if (item.kind === 'tool') return !item.apart && !delivers(item);
  return item.kind === 'peer' && (!!item.auto || (role === 'master' && item.from !== 'hub'));
}

/** A step stays at least this long, however fast the next ones come: those in between are skipped. */
export const STEP_MS = 900;
/** Between two steps the last one stays this long before the line says only that work goes on. */
export const GAP_MS = 1500;

/** How long the line keeps what it shows before it may say `wanted` ('': no step at the moment). */
export function stepWait(shown: { text: string; at: number }, wanted: string, now: number): number {
  if (shown.text === '' || shown.text === wanted) return 0;
  return Math.max(0, shown.at + (wanted === '' ? GAP_MS : STEP_MS) - now);
}
