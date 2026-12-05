import { oneLineText, type Topic } from '../shared/topics';
import { t } from './i18n';

// "État" asked from the phone (Remote Control): the team in a few lines a small screen reads at a glance, built by the
// hub from its own state rather than by the master from list_workers (cheaper, and always the same shape).

export type WorkerState = 'approval' | 'error' | 'working' | 'ready' | 'asleep';

export interface WorkerFact {
  name: string;
  state: WorkerState;
  /** Minutes at work, for a working one. */
  minutes: number | null;
  /** Why it stopped, for one stopped on an error. */
  error: string;
}

const ORDER: WorkerState[] = ['approval', 'error', 'working', 'ready'];

export function teamStatus(workers: WorkerFact[], waiting: Pick<Topic, 'title' | 'question'>[]): string {
  const lines: string[] = [];
  for (const state of ORDER) {
    const these = workers.filter((w) => w.state === state);
    if (these.length === 0) continue;
    const names = these.map((w) => (state === 'working' && w.minutes !== null ? `${w.name} (${w.minutes} min)` : state === 'error' && w.error ? `${w.name} (${oneLineText(w.error, 60)})` : w.name));
    lines.push(`${t(`status.brief.${state}`, { n: these.length })} ${names.join(', ')}`);
  }
  const asleep = workers.filter((w) => w.state === 'asleep').length;
  if (asleep > 0) lines.push(t('status.brief.asleep', { n: asleep }));
  if (lines.length === 0) lines.push(t('status.brief.none'));
  if (waiting.length > 0) {
    lines.push(t('status.brief.waiting', { n: waiting.length }));
    for (const w of waiting) lines.push(`- ${oneLineText(w.title, 60)}${w.question ? ` : ${oneLineText(w.question, 120)}` : ''}`);
  }
  return lines.join('\n');
}
