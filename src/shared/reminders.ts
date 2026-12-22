import type { Lang } from './i18n';

// The reminders a session sets itself (Claude Code's CronCreate, ScheduleWakeup, /loop) and that live in its process:
// they wake it only while it runs. Those kept on disk (`durable`) are the program's own business and are not here.

/** One as the program gives it. */
export interface ProgramReminder {
  id: string;
  /** Five cron fields, local time. */
  cron: string;
  recurring: boolean;
  prompt: string;
}

export interface Reminder extends ProgramReminder {
  /** Epoch ms of its next run, null when its cron says nothing usable. */
  at: number | null;
  /** Its session is closed, and that was said: not again at each start. */
  cited?: true;
}

const FIELDS: [min: number, max: number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const DAYS_MAX = 366;

function valuesOf(field: string, [min, max]: [number, number]): Set<number> | null {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const m = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const from = m[1] === undefined ? min : Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : m[1] === undefined || m[3] !== undefined ? max : from;
    const step = Number(m[3] ?? 1);
    if (from < min || to > max || from > to || step < 1) return null;
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return values;
}

/** First run of a cron after a date, in local time; null when it is not one, or never runs within a year. */
export function nextRun(cron: string, after: number): number | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) return null;
  const sets = fields.map((f, i) => valuesOf(f, FIELDS[i]));
  if (sets.some((s) => !s)) return null;
  const [minutes, hours, dates, months, weekdays] = sets as Set<number>[];
  if (weekdays.has(7)) weekdays.add(0);
  // Cron's rule: with both a date and a weekday given, either is enough.
  const [anyDate, anyWeekday] = [fields[2] === '*', fields[4] === '*'];
  const start = new Date(after);
  for (let i = 0; i <= DAYS_MAX; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (!months.has(day.getMonth() + 1)) continue;
    const [byDate, byWeekday] = [dates.has(day.getDate()), weekdays.has(day.getDay())];
    if (!(anyDate || anyWeekday ? byDate && byWeekday : byDate || byWeekday)) continue;
    for (const h of [...hours].sort((a, b) => a - b)) {
      for (const m of [...minutes].sort((a, b) => a - b)) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
        if (at > after) return at;
      }
    }
  }
  return null;
}

/**
 * The program's list, as it stands now. What was already known keeps its date (a one-shot's cron would match again next
 * year) and its text (Claude Code's list cuts it at 1000 characters).
 */
export function sync(known: Reminder[], listed: ProgramReminder[], now: number): Reminder[] {
  return listed.map((r) => {
    const before = known.find((k) => k.id === r.id && k.cron === r.cron);
    return { ...r, prompt: before?.prompt ?? r.prompt, at: before && !r.recurring ? before.at : nextRun(r.cron, now) };
  });
}

/** One rang, known by its text alone: a one-shot is over (Claude Code rings some up to 90 s early). */
export function rung(reminders: Reminder[], prompt: string): Reminder[] {
  const due = reminders.filter((r) => !r.recurring && r.prompt.trim() === prompt.trim()).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))[0];
  return reminders.filter((r) => r !== due);
}

/** Reminders whose time went by while the session was not running: the program drops them without a word. */
export const missed = (reminders: Reminder[], now: number) => reminders.filter((r) => !r.recurring && r.at !== null && r.at <= now);

/** "22/12 17:13", or its cron when no date came out of it. */
export const whenText = (r: Reminder, lang: Lang) =>
  r.at === null ? r.cron : new Date(r.at).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');

/** One per line with its whole text, for the model that has to do or set them again. */
export const remindersText = (reminders: Reminder[], lang: Lang) =>
  reminders.map((r) => `- ${whenText(r, lang)}${r.recurring ? ` (${lang === 'fr' ? 'récurrent' : 'recurring'}, ${r.cron})` : ''}${lang === 'fr' ? ' ' : ''}: ${r.prompt.trim()}`).join('\n');
