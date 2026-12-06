import { harnessOf } from '../shared/accounts';
import type { Lang } from '../shared/i18n';
import {
  changes,
  isPluginRules,
  NOTHING,
  PERMANENT_BYTES_MAX,
  pruned,
  resolve,
  resolvedKey,
  switches,
  type GovTarget,
  type GovView,
  type Permanent,
  type PluginRules,
  type Resolved,
  type RuleSubject,
} from '../shared/pluginGovernance';
import type { SessionView } from '../shared/types';
import { governedPlugins, skillBody, type InstalledPlugin } from './capabilities';
import type { HubConfig } from './config';
import { lang } from './i18n';

// What the plugin rules give each session (docs/plugins-governance.md): at launch, its plugin switches (Claude Code's
// flag-level enabledPlugins) and its permanent skills in its instructions; while it runs, what changed, with its next
// message. Nothing here writes to ~/.claude.

/** The plugins on disk are read again after this: a message burst reads them once. */
const INSTALLED_MS = 5_000;
let cached: { at: number; list: InstalledPlugin[] } | null = null;

function installed(): InstalledPlugin[] {
  const now = Date.now();
  if (!cached || now - cached.at > INSTALLED_MS) cached = { at: now, list: governedPlugins() };
  return cached.list;
}

/** What each open session last got, by session object: a change between two messages is told with the second. */
const seen = new WeakMap<object, Resolved>();

/** A skill's text as a session is given it; '' when its SKILL.md is gone, unreadable or too long. */
type Reader = (p: Permanent) => string;

const readerOf = (list: InstalledPlugin[]): Reader => (p) => {
  const file = list.find((x) => x.id === p.plugin)?.files[p.skill];
  return file ? skillBody(file, PERMANENT_BYTES_MAX) : '';
};

/** Nothing a skill says can close the hub's tag around it. */
const inside = (text: string) => text.replace(/<\/(hub-skill)>/gi, '<\\/$1>');

const pluginName = (id: string) => id.split('@')[0] ?? id;

function skillText(p: Permanent, body: string, l: Lang): string {
  const head =
    l === 'fr'
      ? `L'utilisateur a rendu ce skill permanent pour toi dans AI Box : applique-le dès le premier message, sans qu'il le tape, comme s'il avait lancé /${p.skill}. S'il le coupe dans la conversation comme le skill le prévoit, arrête de l'appliquer jusqu'à ce qu'il le relance. Pour la forme et la longueur de tes réponses, il passe devant un style de sortie ou une autre consigne de forme.`
      : `The user made this skill permanent for you in AI Box: apply it from the first message, without them typing it, as if they had run /${p.skill}. If they turn it off in the conversation as the skill provides, stop applying it until they turn it on again. For the shape and length of your answers, it comes before an output style or any other instruction about form.`;
  return `<hub-skill name="${p.skill}" plugin="${pluginName(p.plugin)}">\n${head}\n\n${inside(body.trim())}\n</hub-skill>`;
}

/** The section of a session's instructions that holds its permanent skills; '' without any. */
export function permanentSection(permanent: Permanent[], read: Reader, l: Lang = lang()): string {
  const parts = permanent.map((p) => [p, read(p)] as const).filter(([, body]) => body.trim() !== '');
  if (parts.length === 0) return '';
  const title = l === 'fr' ? (parts.length > 1 ? 'Skills permanents' : 'Skill permanent') : parts.length > 1 ? 'Permanent skills' : 'Permanent skill';
  return `\n\n## ${title}\n${parts.map(([p, body]) => skillText(p, body, l)).join('\n\n')}`;
}

/** What an open session is told with its next message when its permanent skills changed; '' when they did not. */
export function newsText(added: Permanent[], removed: Permanent[], read: Reader, l: Lang = lang()): string {
  const out: string[] = [];
  for (const p of added) {
    const body = read(p);
    if (!body.trim()) continue;
    const head = l === 'fr' ? `[Hub] Ce skill est désormais permanent pour toi : applique-le dès ce message.` : '[Hub] This skill is now permanent for you: apply it from this message on.';
    out.push(`${head}\n${skillText(p, body, l)}`);
  }
  for (const p of removed) {
    out.push(
      l === 'fr'
        ? `[Hub] Le skill « ${p.skill} » (plugin ${pluginName(p.plugin)}) n'est plus permanent pour toi : arrête de l'appliquer, sauf si l'utilisateur le relance.`
        : `[Hub] The skill "${p.skill}" (plugin ${pluginName(p.plugin)}) is no longer permanent for you: stop applying it, unless the user turns it on again.`,
    );
  }
  return out.join('\n\n');
}

/** Skills an earlier process of a resumed conversation was told were permanent (in its messages), and no longer are. */
function droppedText(dropped: Permanent[], l: Lang = lang()): string {
  if (dropped.length === 0) return '';
  const names = dropped.map((p) => `${p.skill} (${pluginName(p.plugin)})`).join(', ');
  return l === 'fr'
    ? `\n\n## Skills qui ne sont plus permanents\n${names} : plus permanent pour toi, quoi qu'en disent des messages plus haut. Ne l'applique que si l'utilisateur le relance.`
    : `\n\n## Skills no longer permanent\n${names}: no longer permanent for you, whatever earlier messages say. Apply it only if the user turns it on again.`;
}

/**
 * What a session gets at launch: its plugin switches and the section of its instructions. A launch starts afresh; a
 * resumed conversation is also told which skills it was made permanent in its messages and no longer has.
 */
export function atLaunch(
  session: object,
  rules: PluginRules,
  who: RuleSubject,
  claude: boolean,
  resume = false,
  list?: InstalledPlugin[],
): { plugins: Record<string, boolean>; instructions: string } {
  const before = seen.get(session);
  if (!claude || Object.keys(rules).length === 0) {
    seen.set(session, NOTHING);
    return { plugins: {}, instructions: resume && before ? droppedText(before.permanent) : '' };
  }
  const all = list ?? installed();
  const r = resolve(rules, all, who);
  seen.set(session, r);
  const dropped = resume && before ? changes(before, r).removed : [];
  return { plugins: r.plugins, instructions: permanentSection(r.permanent, readerOf(all)) + droppedText(dropped) };
}

/**
 * What an open session must learn before its next message: plugin switches to send to its process (null = none), and
 * a text to add to the message ('' = none). null when nothing changed for it. A slash command (`command`) carries no
 * text: it gets the switches (the plugin it calls may be one), its permanent skills wait for the next message.
 */
export function atMessage(
  session: object,
  rules: PluginRules,
  who: RuleSubject,
  claude: boolean,
  command = false,
  list?: InstalledPlugin[],
): { plugins: Record<string, boolean> | null; text: string } | null {
  const before = seen.get(session) ?? NOTHING;
  // The usual case, read from no file: no rule, and none applied before.
  if (Object.keys(rules).length === 0 && before === NOTHING) return null;
  const all = list ?? installed();
  const resolved = claude ? resolve(rules, all, who) : NOTHING;
  const after = command ? { plugins: resolved.plugins, permanent: before.permanent } : resolved;
  if (resolvedKey(after) === resolvedKey(before)) return null;
  seen.set(session, after);
  const c = changes(before, after);
  return { plugins: c.plugins ? switches(before, after, all) : null, text: newsText(c.added, c.removed, readerOf(all)) };
}

/** Read again at the next use: the plugins changed on disk (installed, switched, removed). */
export function forgetInstalled(): void {
  cached = null;
}

/** The program an account runs: Codex and Gemini load no Claude Code plugin. */
const harnessIn = (cfg: HubConfig, account: string) => harnessOf(cfg.accounts.find((a) => a.id === account)?.kind ?? 'default');

/**
 * Who the rules can name: the master, the one-offs, every post (by id: a rename keeps its rules), and each open worker
 * without a post (a post's own worker and its instances follow the post). A diagnosis worker is not offered.
 */
export function govView(cfg: HubConfig, sessions: SessionView[]): GovView {
  const masterView = sessions.find((s) => s.role === 'master');
  const targets: GovTarget[] = [
    { kind: 'master', id: '', label: '', harness: harnessIn(cfg, masterView?.account || cfg.masterAccount) },
    { kind: 'oneOffs', id: '', label: '', harness: null },
    ...cfg.team.map((r): GovTarget => ({ kind: 'post', id: r.id, label: r.name, harness: harnessIn(cfg, r.account || cfg.workerAccount) })),
    ...sessions
      .filter((s) => s.role === 'worker' && !s.post && !s.instance && !s.diagFor)
      .map((s): GovTarget => ({ kind: 'worker', id: s.id, label: s.name, harness: harnessIn(cfg, s.account) })),
  ];
  return { rules: cfg.pluginRules, targets };
}

/** Takes the rules the panel sends, without posts and workers that are gone; false when they are not valid. */
export function takeRules(cfg: HubConfig, raw: unknown, sessions: SessionView[]): boolean {
  if (!isPluginRules(raw)) return false;
  const workers = sessions.filter((s) => s.role === 'worker').map((s) => s.id);
  cfg.pluginRules = pruned(raw, cfg.team.map((r) => r.id), workers);
  return true;
}
