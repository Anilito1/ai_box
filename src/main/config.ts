import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { ACCOUNT_ID, checkAccount, DEFAULT_ACCOUNT, isAccountRef, isBuiltinAccount, isClaudeModel, normalizeAccount, ACCOUNTS_MAX } from '../shared/accounts';
import { autonomyDefaults, isAutonomyMinutes, AUTONOMY_PROMPT_MAX, AUTONOMY_PROMPTS, isDefaultRound } from '../shared/autonomy';
import { ALERT_DEFAULTS } from '../shared/alerts';
import { dictationDefaults, isDictationKey, isDictationLanguage, isSttEngine, isSttModel, isSttPreset, isSttUrl } from '../shared/dictation';
import { isLang, type Lang } from '../shared/i18n';
import { FALLBACK_DEFAULTS, isFallback } from '../shared/fallback';
import { isFavoriteMap } from '../shared/favorites';
import { isLifecycle, LIFECYCLE_DEFAULTS } from '../shared/lifecycle';
import { isParallel, PARALLEL_DEFAULTS, parallelFromFile, parallelToFile } from '../shared/parallel';
import { isPluginRules } from '../shared/pluginGovernance';
import { checkGroup, GROUP_ID, GROUPS_MAX, normalizeGroup, withoutPosts, type GroupError } from '../shared/groups';
import { isGroupPrefs } from '../shared/topicGroups';
import { isFolderPrefs, pruneFolders } from '../shared/teamFolders';
import { checkRole, MODEL_RULE_MAX, normalizeRole, TEAM_MAX, type RoleError } from '../shared/team';
import { EFFORTS, PROVIDERS, type Account, type Effort, type HubSettings, type Mode, type SettingsPatch, type TeamGroup, type TeamRole } from '../shared/types';
import { captureShortcutDefault, isShortcut } from '../shared/shortcut';
import { UPDATE_MODES, type UpdateMode } from '../shared/update';
import { isMemoryCaps, MEMORY_CAPS_DEFAULTS } from './scopes';

export type HubConfig = HubSettings;

const VERSION = 3;
const MODES: Mode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'];
/** Usual homes of source checkouts, offered as working folders on a first run when they exist. */
const USUAL_ROOTS = ['code', 'dev', 'projects', 'Projects', 'src', 'repos', 'workspace', join('Documents', 'GitHub')];

export const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isStr = (v: unknown, max: number, re?: RegExp): v is string => typeof v === 'string' && v.length <= max && (!re || re.test(v));
const isPath = (v: unknown): v is string => isStr(v, 1000) && isAbsolute(v) && !v.includes('\0');
const isEffort = (v: unknown): v is Effort | '' => v === '' || EFFORTS.includes(v as Effort);
const MODEL = /^[\w.:[\]-]*$/;

const DEFAULT_WORKER_MODELS = ['opus', 'sonnet'];

function defaults(lang: Lang, desktop: string): HubConfig {
  const found = [...USUAL_ROOTS.map((r) => join(homedir(), r)), desktop].filter(isDir);
  return {
    language: lang,
    onboarded: false,
    claudePath: '',
    codexPath: '',
    provider: 'claude-code',
    workspaces: found.length > 0 ? found.slice(0, 1) : [homedir()],
    mainRepos: [],
    master: { model: '', effort: '' },
    worker: { model: '', effort: '' },
    workerModels: [...DEFAULT_WORKER_MODELS],
    workerMaxEffort: 'xhigh',
    favoriteModels: {},
    team: [],
    groups: [],
    accounts: [],
    masterAccount: DEFAULT_ACCOUNT,
    workerAccount: DEFAULT_ACCOUNT,
    anthropicActive: '',
    fallback: structuredClone(FALLBACK_DEFAULTS),
    parallel: { ...PARALLEL_DEFAULTS },
    lifecycle: structuredClone(LIFECYCLE_DEFAULTS),
    memoryCaps: { ...MEMORY_CAPS_DEFAULTS },
    permissionMode: '',
    masterInstructions: '',
    modelRule: '',
    masterRemote: false,
    masterRemoteChatgpt: false,
    workersNotion: false,
    webSearchLimit: 25,
    workerCoreFiles: false,
    speedrun: false,
    autonomy: autonomyDefaults(lang),
    clientDataRule: false,
    allowAllFolders: false,
    seasonDecor: true,
    showSteps: true,
    keepAwake: false,
    captureShortcut: captureShortcutDefault(process.platform),
    usageStats: true,
    claudeInChrome: true,
    github: { clientId: '', source: 'none', login: '', shareWithSessions: false },
    updates: 'auto',
    topicGroups: { order: [], collapsed: [] },
    teamFolders: { folders: [], root: [] },
    pluginRules: {},
    background: '',
    dictation: dictationDefaults(lang),
    alerts: { ...ALERT_DEFAULTS },
  };
}

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});

/**
 * Each field of `raw` that passes its check replaces the one of `cfg`; the name of the first one that fails is
 * returned (and it is left out). Used for the file (tolerant: a bad field keeps its default) and for the renderer's
 * patches (strict: the caller rejects the whole patch).
 */
function merge(cfg: HubConfig, raw: Raw): string | null {
  let bad: string | null = null;
  const take = <T>(name: string, value: unknown, ok: (v: unknown) => v is T, set: (v: T) => void) => {
    if (value === undefined) return;
    if (ok(value)) set(value);
    else bad ??= name;
  };
  const paths = (max: number) => (v: unknown): v is string[] => Array.isArray(v) && v.length <= max && v.every(isPath);
  const modelEffort = (v: unknown): v is { model: string; effort: Effort | '' } => {
    const o = obj(v);
    return isStr(o.model, 80, MODEL) && isEffort(o.effort);
  };

  take('language', raw.language, isLang, (v) => (cfg.language = v));
  // An access no longer offered (Amazon Bedrock, Google Vertex AI) fails this check: the file keeps the default, Claude
  // Code's own sign-in, and the next save drops its old fields.
  take('provider', raw.provider, (v): v is HubConfig['provider'] => PROVIDERS.includes(v as HubConfig['provider']), (v) => (cfg.provider = v));
  take('workspaces', raw.workspaces, paths(20), (v) => (cfg.workspaces = v.length > 0 ? v.map((p) => resolve(p)) : cfg.workspaces));
  take('mainRepos', raw.mainRepos, paths(12), (v) => (cfg.mainRepos = v.map((p) => resolve(p))));
  take('master', raw.master, modelEffort, (v) => (cfg.master = { model: v.model, effort: v.effort }));
  take('worker', raw.worker, modelEffort, (v) => (cfg.worker = { model: v.model, effort: v.effort }));
  take(
    'workerModels',
    raw.workerModels,
    (v): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every((m) => isStr(m, 80, MODEL) && m !== ''),
    (v) => (cfg.workerModels = v),
  );
  take('workerMaxEffort', raw.workerMaxEffort, (v): v is Effort => EFFORTS.includes(v as Effort), (v) => (cfg.workerMaxEffort = v));
  // An account the list no longer has falls back to "default" (see knownAccounts).
  take('masterAccount', raw.masterAccount, isAccountRef, (v) => (cfg.masterAccount = v));
  take('workerAccount', raw.workerAccount, isAccountRef, (v) => (cfg.workerAccount = v));
  take('fallback', raw.fallback, isFallback, (v) => (cfg.fallback = v));
  take('parallel', raw.parallel, isParallel, (v) => (cfg.parallel = { perPost: v.perPost, maxWorkers: v.maxWorkers }));
  take('lifecycle', raw.lifecycle, isLifecycle, (v) => (cfg.lifecycle = { sleepMin: v.sleepMin, closeMin: v.closeMin, staleHours: v.staleHours, keepAlive: { master: v.keepAlive.master, worker: v.keepAlive.worker, post: v.keepAlive.post }, masterKeepAliveRecent: v.masterKeepAliveRecent }));
  take('memoryCaps', raw.memoryCaps, isMemoryCaps, (v) => (cfg.memoryCaps = { sessionHigh: v.sessionHigh, sessionMax: v.sessionMax, allHigh: v.allHigh, allMax: v.allMax }));
  take('permissionMode', raw.permissionMode, (v): v is Mode | '' => v === '' || MODES.includes(v as Mode), (v) => (cfg.permissionMode = v));
  take('masterInstructions', raw.masterInstructions, (v): v is string => isStr(v, 20_000), (v) => (cfg.masterInstructions = v));
  take('modelRule', raw.modelRule, (v): v is string => isStr(v, MODEL_RULE_MAX), (v) => (cfg.modelRule = v));
  take('masterRemote', raw.masterRemote, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.masterRemote = v));
  take('masterRemoteChatgpt', raw.masterRemoteChatgpt, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.masterRemoteChatgpt = v));
  take('workerCoreFiles', raw.workerCoreFiles, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.workerCoreFiles = v));
  take('webSearchLimit', raw.webSearchLimit, (v): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 500, (v) => (cfg.webSearchLimit = v));
  take('workersNotion', raw.workersNotion, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.workersNotion = v));
  take('speedrun', raw.speedrun, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.speedrun = v));
  if (raw.autonomy !== undefined) {
    const a = obj(raw.autonomy);
    take('autonomy.enabled', a.enabled, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.autonomy.enabled = v));
    take('autonomy.minutes', a.minutes, isAutonomyMinutes, (v) => (cfg.autonomy.minutes = v));
    take('autonomy.prompt', a.prompt, (v): v is string => isStr(v, AUTONOMY_PROMPT_MAX), (v) => (cfg.autonomy.prompt = v));
  }
  // The default text follows the language of the app; a text of the user's own never changes.
  if (isDefaultRound(cfg.autonomy.prompt)) cfg.autonomy.prompt = AUTONOMY_PROMPTS[cfg.language];
  take('clientDataRule', raw.clientDataRule, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.clientDataRule = v));
  take('allowAllFolders', raw.allowAllFolders, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.allowAllFolders = v));
  take('seasonDecor', raw.seasonDecor, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.seasonDecor = v));
  take('showSteps', raw.showSteps, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.showSteps = v));
  take('keepAwake', raw.keepAwake, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.keepAwake = v));
  take('captureShortcut', raw.captureShortcut, isShortcut, (v) => (cfg.captureShortcut = v));
  take('usageStats', raw.usageStats, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.usageStats = v));
  take('claudeInChrome', raw.claudeInChrome, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.claudeInChrome = v));
  take('updates', raw.updates, (v): v is UpdateMode => UPDATE_MODES.includes(v as UpdateMode), (v) => (cfg.updates = v));
  take('background', raw.background, (v): v is string => v === '' || isStr(v, 7, /^#[0-9a-f]{6}$/), (v) => (cfg.background = v));
  take('topicGroups', raw.topicGroups, isGroupPrefs, (v) => (cfg.topicGroups = { order: v.order, collapsed: v.collapsed }));
  take('teamFolders', raw.teamFolders, isFolderPrefs, (v) => (cfg.teamFolders = v));
  if (raw.dictation !== undefined) {
    const d = obj(raw.dictation);
    take('dictation.enabled', d.enabled, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.dictation.enabled = v));
    take('dictation.language', d.language, isDictationLanguage, (v) => (cfg.dictation.language = v));
    take('dictation.key', d.key, isDictationKey, (v) => (cfg.dictation.key = v));
    take('dictation.engine', d.engine, isSttEngine, (v) => (cfg.dictation.engine = v));
    take('dictation.preset', d.preset, isSttPreset, (v) => (cfg.dictation.preset = v));
    take('dictation.model', d.model, isSttModel, (v) => (cfg.dictation.model = v));
    take('dictation.baseUrl', d.baseUrl, isSttUrl, (v) => (cfg.dictation.baseUrl = v));
  }
  if (raw.alerts !== undefined) {
    const a = obj(raw.alerts);
    const bool = (v: unknown): v is boolean => typeof v === 'boolean';
    take('alerts.enabled', a.enabled, bool, (v) => (cfg.alerts.enabled = v));
    take('alerts.permissionSound', a.permissionSound, bool, (v) => (cfg.alerts.permissionSound = v));
    take('alerts.answerSound', a.answerSound, bool, (v) => (cfg.alerts.answerSound = v));
    take('alerts.notifications', a.notifications, bool, (v) => (cfg.alerts.notifications = v));
  }
  if (raw.github !== undefined) {
    const g = obj(raw.github);
    take('github.clientId', g.clientId, (v): v is string => isStr(v, 64, /^[\w.-]*$/), (v) => (cfg.github.clientId = v));
    take('github.shareWithSessions', g.shareWithSessions, (v): v is boolean => typeof v === 'boolean', (v) => (cfg.github.shareWithSessions = v));
  }
  return bad;
}

export const ROLE_ID = /^r-[a-z0-9]{8}$/;

/**
 * The Claude models the master may run a worker on: the ones the user allows, and the user's favourites. Another
 * provider's name saved among them (an older settings screen offered every provider's) would mean nothing to Claude;
 * with none of Claude's left, the usual ones.
 */
export function claudeModels(cfg: HubConfig): string[] {
  const kept = [...new Set([...cfg.workerModels, ...(cfg.favoriteModels.anthropic ?? [])])].filter(isClaudeModel);
  return kept.length > 0 ? kept : [...DEFAULT_WORKER_MODELS];
}

/** Fields only the main process sets: the executable sessions run, the setup state, the GitHub sign-in and the team. */
function mergeOwn(cfg: HubConfig, raw: Raw): void {
  if (typeof raw.onboarded === 'boolean') cfg.onboarded = raw.onboarded;
  // Read post by post: one that a hand edit broke is left out, the others stay.
  if (Array.isArray(raw.team)) {
    const team: TeamRole[] = [];
    for (const r of raw.team.slice(0, TEAM_MAX)) {
      const role = normalizeRole(r);
      if (ROLE_ID.test(role.id) && !team.some((o) => o.id === role.id) && !checkRole(role, team)) team.push(role);
    }
    cfg.team = team;
  }
  // Group by group too, once the team is known: a group naming a post that is gone loses it.
  if (Array.isArray(raw.groups)) {
    const groups: TeamGroup[] = [];
    for (const g of withoutPosts(raw.groups.slice(0, GROUPS_MAX).map(normalizeGroup), cfg.team)) {
      if (GROUP_ID.test(g.id) && !groups.some((o) => o.id === g.id) && !checkGroup(g, groups)) groups.push(g);
    }
    cfg.groups = groups;
  }
  if (typeof raw.anthropicActive === 'string') cfg.anthropicActive = raw.anthropicActive;
  // Provider by provider: one a hand edit broke is left out.
  cfg.favoriteModels = Object.fromEntries(Object.entries(obj(raw.favoriteModels)).filter((e): e is [string, string[]] => isFavoriteMap({ [e[0]]: e[1] })));
  // Read account by account too.
  if (Array.isArray(raw.accounts)) {
    const accounts: Account[] = [];
    for (const a of raw.accounts.slice(0, ACCOUNTS_MAX)) {
      const account = normalizeAccount(a);
      if (ACCOUNT_ID.test(account.id) && !accounts.some((o) => o.id === account.id) && !checkAccount(account, accounts)) accounts.push(account);
    }
    cfg.accounts = accounts;
  }
  // A hand edit that broke the plugin rules leaves none: every plugin goes back to the user's own settings.
  if (isPluginRules(raw.pluginRules)) cfg.pluginRules = raw.pluginRules;
  if (raw.claudePath === '' || isPath(raw.claudePath)) cfg.claudePath = raw.claudePath;
  if (raw.codexPath === '' || isPath(raw.codexPath)) cfg.codexPath = raw.codexPath;
  const g = obj(raw.github);
  if (['none', 'oauth', 'token', 'gh'].includes(g.source as string)) cfg.github.source = g.source as HubConfig['github']['source'];
  if (isStr(g.login, 39, /^[\w-]*$/)) cfg.github.login = g.login;
}

/**
 * Settings of the first versions (no `version`): one root folder, repo names under it, a French interface, and every
 * session in "bypass" when the mode was left empty. They load as the same behaviour, now explicit.
 */
function fromLegacy(raw: Raw): Raw {
  const root = isPath(raw.masterCwd) ? raw.masterCwd : join(homedir(), 'Desktop');
  const repos = Array.isArray(raw.mainRepos) ? raw.mainRepos.filter((r): r is string => isStr(r, 1000) && r !== '') : [];
  return {
    ...raw,
    language: 'fr',
    onboarded: true,
    workspaces: [root],
    mainRepos: repos.map((r) => resolve(root, r)),
    permissionMode: isStr(raw.permissionMode, 40) && raw.permissionMode ? raw.permissionMode : 'bypassPermissions',
  };
}

/** `desktop`: the system's own Desktop folder, whose name follows its language. */
export function loadConfig(dataDir: string, systemLang: Lang, desktop = join(homedir(), 'Desktop')): HubConfig {
  const cfg = defaults(systemLang, desktop);
  const file = join(dataDir, 'config.json');
  // Off on a new install only: settings that never said (written before the rule, broken by hand, or set aside as
  // unreadable) keep it on, as it was for them. The next save writes it down.
  cfg.clientDataRule = existsSync(file) || existsSync(`${file}.corrupt`);
  if (!existsSync(file)) return cfg;
  let raw: Raw;
  try {
    raw = obj(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    // Unreadable settings: set them aside (never overwrite them) and run the first-run setup again.
    renameSync(file, `${file}.corrupt`);
    return cfg;
  }
  if (raw.version === undefined) {
    // Kept as it was: the first save writes the new format over config.json.
    const backup = join(dataDir, 'config.legacy.json');
    try {
      if (!existsSync(backup)) copyFileSync(file, backup);
    } catch {
      // Folder read-only or file locked: the settings load all the same, without the copy.
    }
    raw = fromLegacy(raw);
  }
  // Before version 3 the master's Remote Control was on by default, and every save wrote it: an explicit choice cannot
  // be told from the default, so it starts off once; what the user sets from then on is kept.
  if (typeof raw.version !== 'number' || raw.version < 3) raw = { ...raw, masterRemote: false };
  merge(cfg, { ...raw, parallel: parallelFromFile(raw.parallel) });
  mergeOwn(cfg, raw);
  knownAccounts(cfg);
  // A post deleted while the folders were not saved leaves them here.
  cfg.teamFolders = pruneFolders(cfg.teamFolders, cfg.team.map((r) => r.id));
  return cfg;
}

/** Every account a setting or a post names exists, else it is "default" (or the workers' account) again. */
export function knownAccounts(cfg: HubConfig): void {
  const known = (id: string) => isBuiltinAccount(id) || cfg.accounts.some((a) => a.id === id);
  // The active Anthropic account is one of the Claude accounts, or empty (the user's own sign-in).
  if (cfg.anthropicActive && !cfg.accounts.some((a) => a.id === cfg.anthropicActive && a.kind === 'claude')) cfg.anthropicActive = '';
  if (!known(cfg.masterAccount)) cfg.masterAccount = DEFAULT_ACCOUNT;
  if (!known(cfg.workerAccount)) cfg.workerAccount = DEFAULT_ACCOUNT;
  for (const r of cfg.team) if (r.account && !known(r.account)) r.account = '';
  // A chain forgets an account that is gone.
  cfg.fallback.chain = cfg.fallback.chain.filter((s) => known(s.account));
  cfg.fallback.paidOk = cfg.fallback.paidOk.filter(known);
}

export function saveConfig(dataDir: string, cfg: HubConfig): void {
  const file = join(dataDir, 'config.json');
  // Write-then-rename: a crash mid-save never leaves a truncated file.
  writeFileSync(`${file}.tmp`, JSON.stringify({ version: VERSION, ...cfg, parallel: parallelToFile(cfg.parallel) }, null, 2));
  renameSync(`${file}.tmp`, file);
}

/** Applies a patch from the renderer to `cfg` only if every field in it is valid; returns the first invalid field. */
export function applyPatch(cfg: HubConfig, patch: SettingsPatch): string | null {
  const next: HubConfig = structuredClone(cfg);
  const bad = merge(next, obj(patch));
  if (bad) return bad;
  // Only git checkouts can be added to the main repos (the git panel runs git in them), and only existing folders
  // to the working folders. Entries already there are kept even if their folder went away.
  const added = (list: string[], before: string[]) => list.filter((p) => !before.includes(p));
  if (added(next.mainRepos, cfg.mainRepos).some((p) => !existsSync(join(p, '.git')))) return 'mainRepos';
  if (added(next.workspaces, cfg.workspaces).some((p) => !isDir(p))) return 'workspaces';
  const known = (id: string) => isBuiltinAccount(id) || cfg.accounts.some((a) => a.id === id);
  if (!known(next.masterAccount)) return 'masterAccount';
  if (!known(next.workerAccount)) return 'workerAccount';
  if (next.fallback.chain.some((s) => !known(s.account)) || next.fallback.paidOk.some((id) => !known(id))) return 'fallback';
  // A sidebar that missed a post's deletion does not bring it back.
  next.teamFolders = pruneFolders(next.teamFolders, cfg.team.map((r) => r.id));
  Object.assign(cfg, next);
  return null;
}

export type RoleCheck = { role: TeamRole } | { error: RoleError };

/**
 * A post to save, normalized and checked against the rest of the team; a new one (no id, or one the team does not
 * know) gets a fresh id. Its folders must exist.
 */
export function prepareRole(cfg: HubConfig, raw: unknown): RoleCheck {
  const role = normalizeRole(raw);
  if (!cfg.team.some((r) => r.id === role.id)) role.id = '';
  // Resolved before the check, so the same folder written two ways counts as a duplicate; a relative one stays as
  // is and is refused.
  role.folders = role.folders.map((f) => (isAbsolute(f) ? resolve(f) : f));
  const error = checkRole(role, cfg.team);
  if (error) return { error };
  if (!role.folders.every(isDir)) return { error: { field: 'folders', problem: 'format' } };
  if (role.account && !isBuiltinAccount(role.account) && !cfg.accounts.some((a) => a.id === role.account)) return { error: { field: 'account', problem: 'format' } };
  if (!role.id) role.id = `r-${randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '0').slice(0, 8)}`;
  return { role };
}

export type GroupCheck = { group: TeamGroup } | { error: GroupError };

/**
 * A group to save, normalized and checked against the others; a new one (no id, or one unknown) gets a fresh id. Its
 * posts must exist; `known` tells whether an ad-hoc worker does.
 */
export function prepareGroup(cfg: HubConfig, raw: unknown, known: (worker: string) => boolean): GroupCheck {
  const group = normalizeGroup(raw);
  if (!cfg.groups.some((g) => g.id === group.id)) group.id = '';
  const error = checkGroup(group, cfg.groups);
  if (error) return { error };
  const exists = (ref: string) => cfg.team.some((r) => r.id === ref) || known(ref);
  if (!exists(group.lead)) return { error: { field: 'lead', problem: 'format' } };
  if (!group.members.every(exists)) return { error: { field: 'members', problem: 'format' } };
  if (!group.id) group.id = `g-${randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '0').slice(0, 8)}`;
  return { group };
}

/** The master's folder: the first working folder. */
export const masterCwd = (cfg: HubConfig) => cfg.workspaces[0] ?? homedir();

/** Absolute folder of a main repo (a bare name resolves under the master's folder). */
export const mainRepoPath = (cfg: HubConfig, repo: string) => resolve(masterCwd(cfg), repo);
