// Who gets an installed Claude Code plugin, and for whom one of its skills is permanent (docs/plugins-governance.md).
// The rules live in the hub's settings, never in ~/.claude: a session gets its own view at launch, an open one at its
// next message. Only Claude Code loads these plugins: a session on another program gets nothing.

import type { HarnessId } from './types';

/** Who a rule covers. */
export interface Audience {
  master: boolean;
  /** Workers without a post: one-off missions and the user's own conversations. */
  oneOffs: boolean;
  /** Post ids: the post's own worker and its instances. An id survives a rename. */
  posts: string[];
  /** Live workers without a post, by session id. */
  workers: string[];
}

export interface PluginRule {
  /** null = everyone the global switch gives it to (the behaviour without a rule). */
  available: Audience | null;
  /** A skill of the plugin, by name without "plugin:" -> who has it from the first message, without typing it. */
  permanent: Record<string, Audience>;
}

/** By plugin id ("name@marketplace"). */
export type PluginRules = Record<string, PluginRule>;

/** A session as the rules see it. */
export interface RuleSubject {
  id: string;
  master: boolean;
  /** Its post, or the post it is an instance of. */
  post: string | null;
}

/** An installed plugin as the rules need it. */
export interface GovPlugin {
  id: string;
  /** The user's own switch (enabledPlugins in ~/.claude/settings.json): off, nobody has it. */
  enabled: boolean;
  /** Its skills' names, without "plugin:". */
  skills: string[];
}

/** A permanent skill: its plugin and its name. */
export interface Permanent {
  plugin: string;
  skill: string;
}

/** What one session gets: plugins switched for it alone, and its permanent skills. */
export interface Resolved {
  /** Only the plugins that have an audience: the others follow the user's own settings. */
  plugins: Record<string, boolean>;
  permanent: Permanent[];
}

/** What a target can be in the panel. */
export type TargetKind = 'master' | 'oneOffs' | 'post' | 'worker';
export interface Target {
  kind: TargetKind;
  /** The post's or worker's id; '' for the master and the one-offs. */
  id: string;
}

/** A target as the panel offers it. */
export interface GovTarget extends Target {
  /** A post's or worker's name; '' for the master and the one-offs (the panel names them). */
  label: string;
  /** The program it runs on: Codex and Gemini load no Claude Code plugin. null = it depends (the one-offs). */
  harness: HarnessId | null;
}

/** What the Skills panel needs to show and edit the rules. */
export interface GovView {
  rules: PluginRules;
  targets: GovTarget[];
}

export const GOV_LIMITS ={ plugins: 200, skills: 100, ids: 200, id: 120, name: 200 } as const;
/** A SKILL.md longer than this is not made permanent: it would weigh on every turn of every session it is in. */
export const PERMANENT_BYTES_MAX = 24 * 1024;
export const NOBODY: Audience = { master: false, oneOffs: false, posts: [], workers: [] };
export const NOTHING: Resolved = { plugins: {}, permanent: [] };

const PLUGIN_ID = /^[\w.-]+@[\w.-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= GOV_LIMITS.ids && v.every((k) => typeof k === 'string' && k !== '' && k.length <= GOV_LIMITS.id);

export function isAudience(v: unknown): v is Audience {
  return isObj(v) && typeof v.master === 'boolean' && typeof v.oneOffs === 'boolean' && isIds(v.posts) && isIds(v.workers);
}

function isRule(v: unknown): v is PluginRule {
  if (!isObj(v) || !(v.available === null || isAudience(v.available)) || !isObj(v.permanent)) return false;
  const skills = Object.entries(v.permanent);
  return skills.length <= GOV_LIMITS.skills && skills.every(([name, a]) => name !== '' && name.length <= GOV_LIMITS.name && isAudience(a));
}

export function isPluginRules(v: unknown): v is PluginRules {
  if (!isObj(v)) return false;
  const rules = Object.entries(v);
  return rules.length <= GOV_LIMITS.plugins && rules.every(([id, r]) => PLUGIN_ID.test(id) && isRule(r));
}

export const isEmpty = (a: Audience) => !a.master && !a.oneOffs && a.posts.length === 0 && a.workers.length === 0;

export function inAudience(a: Audience, who: RuleSubject): boolean {
  if (who.master) return a.master;
  if (a.workers.includes(who.id)) return true;
  return who.post ? a.posts.includes(who.post) : a.oneOffs;
}

/** Whether the target is in the audience; null (everyone) holds them all. */
export function holds(a: Audience | null, target: Target): boolean {
  if (!a) return true;
  if (target.kind === 'master') return a.master;
  if (target.kind === 'oneOffs') return a.oneOffs;
  return (target.kind === 'post' ? a.posts : a.workers).includes(target.id);
}

/** The audience with the target added or taken out. */
export function toggled(a: Audience, target: Target): Audience {
  const flip = (list: string[]) => (list.includes(target.id) ? list.filter((k) => k !== target.id) : [...list, target.id]);
  if (target.kind === 'master') return { ...a, master: !a.master };
  if (target.kind === 'oneOffs') return { ...a, oneOffs: !a.oneOffs };
  return target.kind === 'post' ? { ...a, posts: flip(a.posts) } : { ...a, workers: flip(a.workers) };
}

/** Whether a plugin is there for this session: on for the user, and in its audience when it has one. */
export function availableFor(rules: PluginRules, plugin: GovPlugin, who: RuleSubject): boolean {
  const available = rules[plugin.id]?.available ?? null;
  return plugin.enabled && (available === null || inAudience(available, who));
}

/** What a Claude Code session gets from the rules; the same rules and plugins always give the same answer. */
export function resolve(rules: PluginRules, installed: GovPlugin[], who: RuleSubject): Resolved {
  const plugins: Record<string, boolean> = {};
  const permanent: Permanent[] = [];
  for (const p of [...installed].sort((a, b) => a.id.localeCompare(b.id))) {
    const rule = rules[p.id];
    if (!rule) continue;
    const available = availableFor(rules, p, who);
    if (rule.available !== null && p.enabled) plugins[p.id] = available;
    if (!available) continue;
    for (const skill of Object.keys(rule.permanent).sort()) {
      if (p.skills.includes(skill) && inAudience(rule.permanent[skill]!, who)) permanent.push({ plugin: p.id, skill });
    }
  }
  return { plugins, permanent };
}

/** One string per resolution: an open session compares it at each message. */
export const resolvedKey = (r: Resolved) => JSON.stringify([r.plugins, r.permanent.map((p) => `${p.plugin}/${p.skill}`)]);

const permKey = (p: Permanent) => `${p.plugin}/${p.skill}`;

/** What changed for an open session between two resolutions. */
export function changes(before: Resolved, after: Resolved): { plugins: boolean; added: Permanent[]; removed: Permanent[] } {
  const had = new Set(before.permanent.map(permKey));
  const has = new Set(after.permanent.map(permKey));
  return {
    plugins: JSON.stringify(before.plugins) !== JSON.stringify(after.plugins),
    added: after.permanent.filter((p) => !had.has(permKey(p))),
    removed: before.permanent.filter((p) => !has.has(permKey(p))),
  };
}

/**
 * The plugin switches to send to an open session: the new ones, and for a plugin that no longer has an audience, the
 * user's own setting again (a flag setting stays until replaced).
 */
export function switches(before: Resolved, after: Resolved, installed: GovPlugin[]): Record<string, boolean> {
  const out = { ...after.plugins };
  for (const id of Object.keys(before.plugins)) {
    if (!(id in out)) out[id] = installed.find((p) => p.id === id)?.enabled ?? false;
  }
  return out;
}

/** A rule with nothing in it is the behaviour without a rule. */
const isDefault = (r: PluginRule) => r.available === null && Object.keys(r.permanent).length === 0;

/** The rules once a plugin's availability is set; null = everyone. */
export function withAvailable(rules: PluginRules, plugin: string, available: Audience | null): PluginRules {
  const rule: PluginRule = { available, permanent: rules[plugin]?.permanent ?? {} };
  return tidy({ ...rules, [plugin]: rule });
}

/** The rules once a skill's permanent audience is set; an empty audience takes it out. */
export function withPermanent(rules: PluginRules, plugin: string, skill: string, audience: Audience): PluginRules {
  const permanent = { ...(rules[plugin]?.permanent ?? {}) };
  if (isEmpty(audience)) delete permanent[skill];
  else permanent[skill] = audience;
  return tidy({ ...rules, [plugin]: { available: rules[plugin]?.available ?? null, permanent } });
}

function tidy(rules: PluginRules): PluginRules {
  return Object.fromEntries(Object.entries(rules).filter(([, r]) => !isDefault(r)));
}

/**
 * The rules without the posts that no longer exist and the workers that are no longer open. Kept: the rules of a
 * plugin that is not installed (they come back with it), and an availability left empty (that is "nobody").
 */
export function pruned(rules: PluginRules, posts: string[], workers: string[]): PluginRules {
  const keep = (a: Audience): Audience => ({ ...a, posts: a.posts.filter((p) => posts.includes(p)), workers: a.workers.filter((w) => workers.includes(w)) });
  const out: PluginRules = {};
  for (const [id, r] of Object.entries(rules)) {
    const permanent = Object.fromEntries(Object.entries(r.permanent).map(([s, a]) => [s, keep(a)] as const).filter(([, a]) => !isEmpty(a)));
    const rule = { available: r.available && keep(r.available), permanent };
    if (!isDefault(rule)) out[id] = rule;
  }
  return out;
}

/** About how many tokens a text weighs (four characters a token, the usual measure for English prose). */
export const tokensOf = (bytes: number) => Math.round(bytes / 4);
