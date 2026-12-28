import type { Lang } from './i18n';

// Autonomy check rounds: the master receives a "[Hub]" message at a regular interval that tells it to check on the
// workers and production by itself. No Node and no DOM: the settings screen and the main process share these rules.

export interface AutonomySettings {
  enabled: boolean;
  /** Minutes between two rounds. */
  minutes: number;
  /** What the round says; empty = the default text of the interface language. */
  prompt: string;
}

/** What the window shows of the rounds: their state and when the next one is due. */
export interface AutonomyState {
  enabled: boolean;
  minutes: number;
  /** Epoch ms of the next round, null when off or when a round waits. */
  nextAt: number | null;
  /** One round is waiting for the master's current turn to end, or for the network. */
  pending: boolean;
  /** `nextAt` is the latest: a change in the team brings the round sooner. */
  latest: boolean;
}

export const AUTONOMY_DEFAULT_MINUTES = 20;
export const AUTONOMY_MINUTES_LIMITS = { min: 5, max: 1440 } as const;
export const AUTONOMY_PROMPT_MAX = 4000;
/** While nothing moves in the team, rounds go no further apart than this (or the interval the user set, if longer). */
export const AUTONOMY_QUIET_MAX = 60;
/** Minutes from a round to the next while nothing moves, `quiet` rounds in a row having found nothing new: 40, then 60 for an interval of 20. */
export const quietGap = (minutes: number, quiet: number) => Math.min(Math.max(AUTONOMY_QUIET_MAX, minutes), minutes * (quiet + 2));
/** A round the master did from a scheduled task of its own stands for the hub's this long. */
export const OWN_ROUND_MS = 15 * 60_000;

export const AUTONOMY_PROMPTS: Record<Lang, string> = {
  fr: "Ronde de contrôle en autonomie : team_status ; débloque chaque worker bloqué, en erreur ou en attente d'une réponse ou d'un quota ; contrôle ce qui tourne (incidents ouverts, tâches planifiées en échec) ; avance les chantiers ouverts ; ne relaie à l'utilisateur que les vrais problèmes ou décisions irréversibles. Rien d'irréversible sans lui.",
  en: 'Autonomy check round: team_status; unblock every worker that is stuck, on an error, or waiting for an answer or a quota; check what is running (open incidents, failed scheduled tasks); move open work forward; report to the user only real problems or irreversible decisions. Nothing irreversible without them.',
};

/** What the default texts said before, where they differ: a settings file may still hold one. */
const FORMER_WORDS: [now: string, before: string][] = [
  ['contrôle ce qui tourne (incidents ouverts, tâches planifiées en échec)', 'contrôle la santé prod (incidents ouverts, crons en échec récents)'],
  ['check what is running (open incidents, failed scheduled tasks)', 'check production health (open incidents, recently failing crons)'],
];

/** A default text, of now or of before, whichever language it was saved in: the user wrote nothing of their own. */
export function isDefaultRound(prompt: string): boolean {
  const text = FORMER_WORDS.reduce((s, [now, before]) => s.replace(before, now), prompt.trim());
  return !text || Object.values(AUTONOMY_PROMPTS).includes(text);
}

export const autonomyDefaults = (lang: Lang): AutonomySettings => ({
  enabled: false,
  minutes: AUTONOMY_DEFAULT_MINUTES,
  prompt: AUTONOMY_PROMPTS[lang],
});

export const isAutonomyMinutes = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= AUTONOMY_MINUTES_LIMITS.min && (v as number) <= AUTONOMY_MINUTES_LIMITS.max;

/** The master's own scheduled rounds start with this mark. */
const OWN_ROUND = /^\[(?:Ronde autonome|Autonomous round)\]\s*/i;

/** A message that is a check round, its mark aside; null for any other. `custom`: what the user has rounds say. */
export function roundOf(text: string, custom = ''): string | null {
  if (OWN_ROUND.test(text)) return text.replace(OWN_ROUND, '');
  const known = [...Object.values(AUTONOMY_PROMPTS).map((prompt) => prompt.split(':')[0].trim()), custom.trim()];
  return known.some((start) => start && text.startsWith(start)) ? text : null;
}

/** What a round delivers: the user's text, or the default one when they left it empty. */
export const autonomyText = (a: AutonomySettings, lang: Lang): string => a.prompt.trim() || AUTONOMY_PROMPTS[lang];
