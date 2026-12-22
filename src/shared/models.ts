import { modelName } from './costs';
import { EFFORTS, type Effort, type ModelOption } from './types';

/**
 * The effort levels to offer for a model of a catalog: the ones it declares (Codex lists them per model), none when it
 * takes no effort setting (Gemini's), else all of them for a model whose levels are not known (Claude's, an API's).
 */
export function effortsFor(models: Pick<ModelOption, 'value' | 'efforts' | 'noEffort'>[], model: string): Effort[] {
  const found = models.find((m) => m.value === model);
  if (found?.noEffort) return [];
  return found?.efforts.length ? found.efforts : EFFORTS;
}

// Which models of a provider's catalog are shown first. No list by provider: a model is "recent" when no model of its
// own family (Opus, Sonnet, GPT, GPT mini, Gemini Pro, Flash…) has a higher version; the rest wait behind "See more".

interface Named {
  value: string;
  label: string;
}

const NOISE = /\([^)]*\)|\[[^\]]*\]/g;
const VERSION = /\d+(?:\.\d+)*/;
const TAGS = /\b(preview|latest|exp|experimental)\b/g;

/** The family and version of a model, read from its name ("Opus 5.6", "gpt-5.4-mini", "gemini-3-pro-preview"). */
export function modelIdentity(m: Named): { family: string; version: number[] } {
  const text = [m.label, m.value].map((s) => s.replace(NOISE, ' ')).find((s) => VERSION.test(s)) ?? m.label.replace(NOISE, ' ');
  const found = VERSION.exec(text)?.[0];
  const family = text
    .replace(VERSION, ' ')
    .toLowerCase()
    .replace(TAGS, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return { family: family || m.value.toLowerCase(), version: found ? found.split('.').map(Number) : [] };
}

/**
 * Claude Code's name of a model, with the version of the one it stands for when it is the bare family: "Opus" → "Opus 5.6".
 * Any other name ("Opus Plan Mode", one the user gave) says something of its own and stays.
 */
export function versionedName(label: string, resolved = ''): string {
  const family = /^claude-([a-z]+)-\d/i.exec(resolved)?.[1];
  return family?.toLowerCase() === label.replace(NOISE, ' ').trim().toLowerCase() ? modelName(resolved) : label;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The models to show first and the older ones. The default choice, a model with no version and the `keep` model (the one
 * in use) are always among the first.
 */
export function splitRecent<T extends Named>(models: T[], keep = ''): { recent: T[]; older: T[] } {
  const ids = models.map((m) => modelIdentity(m));
  const newest = new Map<string, number[]>();
  for (const { family, version } of ids) {
    const best = newest.get(family);
    if (!best || compare(version, best) > 0) newest.set(family, version);
  }
  const recent: T[] = [];
  const older: T[] = [];
  models.forEach((m, i) => {
    const current = m.value === 'default' || m.value === keep || compare(ids[i].version, newest.get(ids[i].family) ?? []) >= 0;
    (current ? recent : older).push(m);
  });
  return { recent, older };
}
