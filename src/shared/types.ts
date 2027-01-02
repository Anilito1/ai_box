import type { Category, TokenDetail, TokenFilters, TokenProgress, TokenState } from './tokens';
import type { AttachedFile, FileInput } from './attachments';
import type { AutonomySettings, AutonomyState } from './autonomy';
import type { Capabilities, CapResult, ConnectResult, McpDraft, McpSource } from './capabilities';
import type { PurgeSpace, SpaceNotice } from './space';
import type { PurgeLogEntry, PurgeProject, PurgeReport, PurgeRestoreResult, PurgeSettingsView, PurgeTrashResult } from './purge';
import type { AccountSpend, DayCost, MissionEvent, MissionReport, TurnRecord } from './costs';
import type { DiagnosisView } from './diagnosis';
import type { AlertKind, AlertSettings } from './alerts';
import type { DictationEvent, DictationSettings, DictationSupport, SttPresetId } from './dictation';
import type { ForumAction, ForumResult } from './forum';
import type { IdeasAction, IdeasResult } from './ideas';
import type { Lang } from './i18n';
import type { DecidedBy } from './team';
import type { MachineHistoryView } from './machineHistory';
import type { MachineView, ServiceView } from './services';
import type { NewsToast, ProviderNews } from './news';
import type { GovView, PluginRules } from './pluginGovernance';
import type { TokenPlanView } from './tokenPlan';
import type { CliRun, UpdateAction } from './cliUpdate';
import type { OldTreesCleaned, OldTreesView } from './oldTrees';
import type { TriageScope, TriageView } from './triage';
import type { KeepReason, Parallel } from './parallel';
import type { PendingNotes } from './releaseNotes';
import type { CliCommand } from './slash';
import type { AgentDrop } from './team';
import type { TeamFolderPrefs } from './teamFolders';
import type { TopicGroupPrefs } from './topicGroups';
import type { Topic } from './topics';
import type { ClosedDecision, DecisionCard, GivenAnswer, PastDecision } from './decisions';
import type { LifecycleSettings } from './lifecycle';
import type { UltracodeAccess } from './ultracode';
import type { UpdateChoice, UpdateMode, UpdateState } from './update';
import type { ExportFormat, UsageBatch, UsageReport } from './uiUsage';

export { APP_NAME } from './brand';

export type Role = 'master' | 'worker';
export type Status = 'starting' | 'busy' | 'idle' | 'attention' | 'exited';
/** The program that runs an agent: Claude Code (also for Anthropic-compatible and bridged accounts) or Codex. */
export type HarnessId = 'claude' | 'codex' | 'gemini';
/** Every harness there is: a Record, so adding one to HarnessId fails to compile until it is listed here (and tested). */
export const HARNESSES: Record<HarnessId, true> = { claude: true, codex: true, gemini: true };
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
import type { FallbackConfig } from './fallback';
import type { ProviderId, ProviderMethod } from './providers';
export type Mode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions' | 'dontAsk';

/** Image formats the Messages API accepts. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** Attachments (images and files) per message; images are also capped in bytes, checked by the composer and again by the main process (decoded bytes; the API caps a request near 32 MB). */
export const ATTACH_LIMITS = { count: 10, imageBytes: 2.5 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 } as const;
export const base64Bytes = (data: string) => Math.floor((data.length * 3) / 4);
/** Pasted or dropped image, base64 without the data: prefix. */
export interface ImageInput {
  mediaType: ImageType;
  data: string;
}

export const MENU_MODES: Mode[] = ['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions'];
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** What a worker runs at when nobody fixed its effort (master, post or user). */
export const WORKER_EFFORT: Effort = 'medium';

export interface ModelOption {
  value: string;
  label: string;
  description: string;
  efforts: Effort[];
  /** The model takes no effort setting (Gemini's): the menu shows none. */
  noEffort?: boolean;
}

export interface Metrics {
  contextTokens: number;
  contextSize: number;
  contextPct: number | null;
  /** The window is the runtime's for a Claude model standing in for another provider's: shown as an estimate. */
  estimated?: boolean;
  costUsd: number;
}

export interface RateLimits {
  fiveHourPct: number | null;
  fiveHourResetsAt: number | null;
  sevenDayPct: number | null;
  sevenDayResetsAt: number | null;
  /** The weekly window of the Fable model (Claude Max and Ultra); absent or null when the answer holds none. */
  fablePct?: number | null;
  fableResetsAt?: number | null;
}

/** What the status bar knows of the plan limits of the account it shows. */
export interface UsageState {
  /** The provider of the account ("anthropic", "openai"…): the Fable window is Anthropic's only. */
  provider: string;
  /** The plan Claude Code reports for the account ("pro", "max", "ultra"…); empty when it is not read. */
  plan: string;
  /** The last good reading; null while there is none. */
  limits: RateLimits | null;
  /** Epoch ms of that reading. */
  measuredAt: number | null;
  /** The last attempt to read them failed. */
  failed: boolean;
}

/**
 * A permanent worker with a set post (backend, front, QA…): it carries a handoff note from one mission to the next,
 * sleeps when it has nothing to do, and the master hands it the tasks of its post first.
 */
export interface TeamRole {
  /** Stable id, made by the main process ("r-" + 8 characters). */
  id: string;
  /** Its session is "hub-<name>": lowercase letters, digits and dashes. */
  name: string;
  /** When the master should use it: read by the master to route a task. */
  description: string;
  /** Added to its system prompt. Configuration data: it grants nothing the permission mode does not. */
  instructions: string;
  /** Working folders: the first one is its cwd (its CLAUDE.md), the others are added directories. */
  folders: string[];
  /** Empty = auto: the master picks the model (or effort) of each mission. */
  model: string;
  effort: Effort | '';
  /** Its worker runs in Ultracode (Claude Code's standing workflow mode), where its account's plan allows it. */
  ultracode: boolean;
  /** Minutes of idleness before it sleeps; left out = the setting of all posts (shared/lifecycle.ts). */
  sleepMin?: number;
  /** Empty = the mode of the other sessions. */
  mode: Mode | '';
  /** Account its worker runs on (an account id, or "default"); empty = the workers' account. */
  account: string;
  enabled: boolean;
}

/**
 * Workers under a lead: the lead drives its members (its hub tools reach them only), a member reports to the lead
 * that wrote to it, the lead reports to the master. The master still sees and drives everyone.
 */
export interface TeamGroup {
  /** Stable id, made by the main process ("g-" + 8 characters). */
  id: string;
  /** Lowercase letters, digits and dashes. */
  name: string;
  /** A post's id, or an ad-hoc worker's session name ("hub-…"). */
  lead: string;
  members: string[];
}

/**
 * An account sessions can run on, besides the Claude access of Settings › Claude ("default"). `claude`: a Claude
 * account signed in through Claude Code's own sign-in, in a Claude Code folder of its own; `anthropic-key`: an
 * Anthropic API key; `openai`: an OpenAI API key, or any OpenAI-compatible server, reached through the hub's bridge;
 * `anthropic-compatible`: any server that speaks Anthropic's Messages API (DeepSeek…), reached by Claude Code directly;
 * `codex`: a ChatGPT account signed in through Codex's own sign-in, driven by the Codex program (its own harness);
 * `gemini`: a Google account signed in through the Gemini CLI's own sign-in, `gemini-key`: a Gemini API key, both driven
 * by the Gemini CLI over its Agent Client Protocol (a harness of its own).
 */
export type AccountKind = 'claude' | 'anthropic-key' | 'openai' | 'anthropic-compatible' | 'codex' | 'gemini' | 'gemini-key';
export const ACCOUNT_KINDS: AccountKind[] = ['claude', 'anthropic-key', 'openai', 'anthropic-compatible', 'codex', 'gemini', 'gemini-key'];

export interface Account {
  /** "a-" + 8 characters, made by the main process. */
  id: string;
  kind: AccountKind;
  /** What the user calls it ("Perso", "Work"): unique, shown in the menus and given to the master. */
  name: string;
  /** openai and anthropic-compatible: the server's base URL (".../v1"), the model the work runs on, and the one for small background calls. */
  baseUrl: string;
  model: string;
  smallModel: string;
  /** openai only: the id of a provider the user added ("venice"), empty for any other account. Never changes. */
  slug: string;
  /** A provider the user added: the models its sessions pick from, the first being the default. */
  models: string[];
  /** A provider the user added: video models named by hand, beside the ones its API lists. They never run a session. */
  videoModels?: string[];
  /** A provider the user added: the plan's own page (its console), where its quota reads; opened from the month gauge. */
  consoleUrl?: string;
  /** A provider the user added: the plan's usage the user pasted from its console, and when they read it. */
  quota?: QuotaAnchor;
  /** codex only: signed in in a Codex folder of the hub's own (true), or the one the user's Codex already uses (false). */
  isolated: boolean;
}

/**
 * A plan's usage as its console shows it, pasted by the user: the hub cannot read it with the plan's key. An anchor,
 * not a live figure — the month gauge adds the tokens counted since, and never claims a percentage from them.
 */
export interface QuotaAnchor {
  /** Percent of the plan's monthly quota used, as the console showed it (0–100). */
  pct: number;
  /** Epoch ms when the user read that figure (they may backdate it). */
  at: number;
  /** Day of the month the quota resets (1–28), at midnight UTC+8; 0 = unknown. */
  resetDay: number;
  /**
   * Percent of the quota per million tokens weighed as the plan bills them (quotaWeight: cached tokens count a tenth),
   * calibrated from two readings: what estimates the plan between them.
   */
  weightedRate?: number;
  /** Epoch ms when the plan itself ends (not renewed), when the user said so. */
  planEnd?: number;
}

/** What the composer and the sidebar show of an account. */
export interface AccountBadge {
  id: string;
  name: string;
  kind: AccountKind | 'default';
  /** The provider block it belongs to (a built-in one, or the slug of one the user added), empty for an older account none of them stands for. */
  provider: string;
  /** Epoch seconds when the account's limit ends, while it is limited. */
  limitedUntil: number | null;
  /** Its sessions run the account's own model: the model menu has nothing to pick. */
  pinned: boolean;
}

/** An account checked on demand: signed in or not, with what (an email and a plan, a model…). */
export interface AccountStatus {
  ready: boolean;
  /** Who or what it runs as, for the user's eyes. */
  detail: string;
  /** An error code (see the settings' errorText), empty when ready or merely signed out. */
  error: string;
  /** openai: the models the server lists, for the model fields. */
  models: string[];
}

/** What the sidebar shows of a permanent worker's post. */
export interface RoleBadge {
  id: string;
  /** Position in the team, as ordered in the settings. */
  order: number;
  description: string;
}

/** A member's group: its name and its lead's session id. */
export interface GroupBadge {
  name: string;
  leadId: string;
}

/** An extra instance of a post, started for one parallel job. */
export interface InstanceBadge {
  postId: string;
  post: string;
  /** Its name without "hub-<post>-": the job it was started for. */
  topic: string;
}

/** A worktree the hub made for a worker: named by its branch, never by its path. */
export interface TreeBadge {
  branch: string;
  /** removed: the worker closed and nothing was lost; kept: it closed with work left in it. */
  state: 'active' | 'kept' | 'removed';
  kept: KeepReason[];
  /** The hub is installing its dependencies, or could not. */
  install: '' | 'running' | 'failed';
}

/** What really came from a session's process: sent apart from the snapshot, about once a second while it comes. */
export interface SessionPulse {
  /** Last event received; nothing the hub does or times moves it. */
  signalAt: number | null;
  /** Tokens the model sent in this turn; 0 = nothing known. */
  tokens: number;
  /** `tokens` holds an estimate from the content, no real count yet. */
  estimated: boolean;
}

export type SubagentStatus = 'running' | 'done' | 'failed' | 'stopped';

/** One step of a subagent, as its activity shows it: a tool it called, something it said, an error it got. */
export interface SubagentStep {
  at: number;
  kind: 'tool' | 'text' | 'thinking' | 'error';
  text: string;
}

/** A subagent a session launched with the Agent (or Task) tool, followed from its messages and its task events. */
export interface SubagentView {
  /** The id of the tool call that launched it (else its task's). */
  id: string;
  description: string;
  /** Its agent type ("general-purpose", "Explore"…), empty when the call did not say. */
  agentType: string;
  /** The model the call asked for, empty when it inherits its session's. */
  model: string;
  background: boolean;
  status: SubagentStatus;
  startedAt: number;
  endedAt: number | null;
  /** Its latest step, in one line; empty until it does something. */
  activity: string;
  activityAt: number | null;
  /** Tools it called. */
  tools: number;
  /** Its latest steps, oldest first (bounded). */
  log: SubagentStep[];
  /** What it answered (the tool's result, or its notification's summary); empty while it runs. */
  result: string;
}

/**
 * A session driven from claude.ai/code or the Claude app as well (Claude Code's Remote Control). `starting`: asked, not
 * answered yet; `on`: its link works; `reconnecting`: the program lost its connection and tries again; `stopping`.
 */
export interface RemoteView {
  state: 'starting' | 'on' | 'reconnecting' | 'stopping';
  /** The program said it is connected to claude.ai (not only that its link is ready). */
  connected: boolean;
  /** The session's page on claude.ai; empty until the program gives it. */
  url: string;
  since: number;
  /** ChatGPT only (it has no page): the phones that may drive the session, and the code that adds one. */
  phones?: RemotePhones;
}

/** The app a session is driven from: Claude's (any session of Claude Code), or ChatGPT's (the master on Codex). */
export type RemoteApp = 'claude' | 'chatgpt';

/** Why ChatGPT does not let a phone in, as far as the hub can tell; each has its way out in the interface. */
export type RemoteRefusal = 'mfa' | 'signIn' | 'workspace' | 'plan' | 'elsewhere' | 'version' | 'network' | 'other';

export interface RemotePhone {
  id: string;
  /** As ChatGPT names it; may be empty. */
  name: string;
  /** Last seen by ChatGPT (ms), 0 when unknown. */
  seen: number;
}

export interface RemotePhones {
  /** The phones paired with this computer; null until ChatGPT has answered. */
  list: RemotePhone[] | null;
  /** ChatGPT did not answer the last question about them. */
  unread: boolean;
  /** The name this computer has in the ChatGPT app. */
  computer: string;
  /** The code to type on the phone, in memory only; empty when there is none. */
  code: string;
  /** Until when the code is good (ms). */
  until: number;
  /** `asking`: a code is on its way; `expired`: the last one was not used in time; `failed`: none could be had; `paired`: a phone has just used it. */
  pairing: '' | 'asking' | 'expired' | 'failed' | 'paired';
}

export interface SessionView {
  id: string;
  role: Role;
  /** Set for a permanent worker. */
  post: RoleBadge | null;
  instance: InstanceBadge | null;
  /** The group it is a member of: shown under its lead. */
  group: GroupBadge | null;
  /** Names of the groups it leads. */
  leads: string[];
  tree: TreeBadge | null;
  name: string;
  mission: string;
  cwd: string;
  model: string;
  modelLabel: string;
  effort: Effort | null;
  /** Above its post's own settings since a failed delivery, until its next mission. */
  raised?: boolean;
  mode: Mode | null;
  status: Status;
  lastMessage: string;
  metrics: Metrics | null;
  createdAt: number;
  /** Start of the turn in progress (busy or awaiting a permission), else null. */
  busySince: number | null;
  /** What its own process still has under way, said for the user (empty: nothing); /clear refuses on the same. */
  busy: string[];
  /** Descriptions of the background tasks (subagents, shells) still running in this session. */
  background: string[];
  /** The port of those that serve on one and do not say it in their description, by description (read from the command or the output). */
  backgroundPorts?: Record<string, number>;
  /** When it turned idle, else null. */
  idleSince: number | null;
  /** Subagents running, in the foreground or in the background. */
  agents: number;
  /** The subagents its CLI process launched (Agent/Task tool): running ones, then the latest ended. */
  subagents?: SubagentView[];
  /** The CLI is compacting the conversation. */
  compacting: boolean;
  /** An API call failed (overloaded, rate limit) and is being retried. */
  retrying: boolean;
  /** Ids of the user's messages the agent has not read yet; none: left out. */
  waiting?: string[];
  /** The provider refused the work for now; `resetsAt` (epoch seconds) when it says when it opens again. */
  limit: { resetsAt: number | null; quota?: boolean } | null;
  /**
   * Between two turns, what it waits for before it can go on: its provider's outage or the network (`at`, epoch ms: the
   * next try; null: when the network is back), or its plan's quota (`at`: when it opens again, null: not said).
   */
  wait: { why: 'provider' | 'network' | 'quota'; at: number | null } | null;
  /** The tool running for the longest, while one runs. */
  tool: { name: string; summary: string; since: number } | null;
  /** When the user last answered an approval: until then, nothing was due from the process. */
  approvedAt: number | null;
  pulse: SessionPulse;
  /** Its program reports all along a reply: a long silence means something. */
  modelStreams: boolean;
  /** Why its last start or run failed; empty once it runs again. */
  error: string;
  /** Account it runs on (while running) or will run on at its next launch. */
  account: string;
  /** Gone on another account because its own reached a limit: the account it left, else empty. */
  fallbackFrom: string;
  /** A switch to another account waits for the turn in progress to end. */
  accountPending: boolean;
  /** The user picked its account by hand: the master's choices leave it alone. */
  userAccount: boolean;
  /** Who decided its model and its effort; picked by the user, they hold until resetChoice. */
  modelBy: DecidedBy;
  effortBy: DecidedBy;
  /** Ultracode (Claude Code's standing workflow mode) is asked for; it takes effect where the account's plan allows it. */
  ultracode: boolean;
  /** What its account's plan allows of Ultracode (see shared/ultracode.ts). */
  ultracodeAccess: UltracodeAccess;
  /** The app it can be driven from (Claude Code on a claude.ai sign-in, the master on a ChatGPT one): Remote Control can be turned on (by the user, from the composer). */
  remoteCapable: boolean;
  remoteApp: RemoteApp;
  /** Remote Control while it is on (or being turned on or off), else null. Never saved: it ends with the process. */
  remote: RemoteView | null;
  /** ChatGPT refused it last time: why, and its own words. Null once asked again or put aside. */
  remoteRefused: { why: RemoteRefusal; detail: string } | null;
  /** The last analysis of its silence the user asked for (running or ended), else null. */
  diagnosis?: DiagnosisView | null;
  /** A diagnosis worker: the name of the worker it looks into. */
  diagFor?: string;
  /**
   * A conversation the user opened by hand ("New conversation"): the user talks to it, it owes the master no report,
   * and idleness puts it to sleep with its conversation and its worktree.
   */
  userOpened?: boolean;
}

/**
 * What a conversation talks to. A model of a connected provider for now; the picker is built for other kinds too (a
 * graph of models, `{ kind: 'graph'; graph: string }`, in a group of its own).
 */
export type TalkTarget = { kind: 'model'; provider: string; model: string };

/** One line of the "New conversation" picker; `id` is unique across its groups. */
export interface PickerEntry {
  id: string;
  label: string;
  /** A short description, '' when there is none. */
  hint: string;
  target: TalkTarget;
  /** The efforts it takes; empty: it takes none. */
  efforts: Effort[];
}

/** A group of the picker: the models of a provider, as spawn_worker may run them. */
export interface PickerGroup {
  id: string;
  label: string;
  entries: PickerEntry[];
}

/** A folder offered to work in; `writers`: the workers that already write in its checkout (a worktree is made then). */
export interface PickerFolder {
  path: string;
  label: string;
  writers: string[];
}

/** What the "New conversation" window offers: the same models and folders as the master's spawn_worker. */
export interface ConversationChoices {
  groups: PickerGroup[];
  folders: PickerFolder[];
  /** The folder picked first. */
  cwd: string;
}

/** A conversation the user opens: '' and null leave the usual choice (name, effort); `message` may be empty. */
export interface NewConversation {
  target: TalkTarget;
  effort: Effort | null;
  cwd: string;
  name: string;
  message: string;
}

/** The new conversation (its session id and where it works), or why it could not be opened. */
export type NewConversationResult = { ok: true; id: string; name: string; cwd: string; branch: string } | { ok: false; error: string };

/** One-off happenings of a session, sent apart from the snapshot (which only carries levels) so none is lost. */
export type HubEventKind =
  | 'turn_done'
  | 'interrupted'
  | 'tool_error'
  | 'crashed'
  | 'compacting'
  | 'retry'
  | 'message_in'
  | 'message_out'
  | 'idle_closed'
  | 'pushed'
  | 'deployed'
  | 'tests_failed'
  | 'cost_milestone';

export interface RepoFile {
  /** Porcelain XY code: index then worktree status, e.g. "M.", ".M", "??", "UU" for a conflict. */
  code: string;
  path: string;
  /** Former path of a rename or copy, else empty. */
  from: string;
}

/** `upstream` ("origin/feat/x") is the branch's own remote branch, not another one it tracks (a worktree made from origin/main). */
export const ownUpstream = (branch: string, upstream: string) => !!branch && !!upstream && upstream.slice(upstream.indexOf('/') + 1) === branch;

/** Operation left in progress in a checkout (after a conflict), else empty. */
export type RepoState = '' | 'merge' | 'rebase' | 'cherry-pick' | 'revert';

/** One checkout of a repo: its main folder or a linked worktree. */
export interface RepoTree {
  path: string;
  /** Worktree folder without the repo's own prefix ("voice-order"); empty for the main folder. */
  label: string;
  /** Checked-out branch, empty when detached. */
  branch: string;
  /** Full hash of HEAD, empty before the first commit. */
  oid: string;
  /** Tracking branch ("origin/main"), empty when none; ahead/behind are measured against it. */
  upstream: string;
  ahead: number;
  behind: number;
  state: RepoState;
  /** Every change of the working tree (capped), staged and unstaged. */
  files: RepoFile[];
  changes: number;
  conflicts: number;
  error: string;
}

/** Action in flight on one checkout of a repo. */
export interface RepoBusy {
  path: string;
  action: RepoActionKind;
}

/** Live git state of a main repo shown at the bottom of the sidebar, with all its worktrees. */
export interface RepoStatus {
  name: string;
  path: string;
  /** Main folder first, then the linked worktrees. */
  trees: RepoTree[];
  /** Changes whenever a branch, remote branch or tag moves: the graph reloads then. */
  refsKey: string;
  /** Web page of the origin remote (GitHub, GitLab…), empty when unknown. */
  webUrl: string;
  fetching: boolean;
  fetchedAt: number | null;
  fetchError: string;
  busy: RepoBusy | null;
  error: string;
  /** Its folder was moved or deleted. */
  missing: boolean;
}

export type GitRefKind = 'head' | 'branch' | 'remote' | 'tag';

/** A ref decorating a commit; `id` is the full ref name ("refs/remotes/origin/main"). */
export interface GitRef {
  id: string;
  name: string;
  kind: GitRefKind;
}

export interface GraphCommit {
  id: string;
  parents: string[];
  author: string;
  email: string;
  /** Author date, ms. */
  at: number;
  subject: string;
  /** Full message, subject included. */
  message: string;
  refs: GitRef[];
}

/** A ref the graph is drawn around, and the commit it points at. */
export interface GraphRef {
  id: string;
  name: string;
  revision: string;
}

/** Auto: the current branch, its upstream, the base branch and the branches of the repo's worktrees. All: every branch, remote branch and tag. */
export type GraphFilter = 'auto' | 'all';

export interface RepoGraph {
  commits: GraphCommit[];
  /** Older commits exist beyond the limit. */
  more: boolean;
  /** HEAD: its branch, or the commit itself when detached; null before the first commit. */
  head: GraphRef | null;
  upstream: GraphRef | null;
  base: GraphRef | null;
  /** Common ancestor of HEAD and its upstream, empty when either is missing. */
  mergeBase: string;
  /** Full names of the refs the log was asked for (they get a badge). */
  refs: string[];
}

export interface CommitFile {
  /** A, M, D, R, C, T… */
  status: string;
  path: string;
  from: string;
  /** Lines added and deleted; -1 for a binary file. */
  added: number;
  deleted: number;
}

/** Files changed by a commit (against its first parent), or by the incoming/outgoing changes as a whole. */
export interface CommitDetails {
  files: CommitFile[];
  added: number;
  deleted: number;
}

export interface RepoBranch {
  /** Full ref name: "refs/heads/feat/x" or "refs/remotes/origin/feat/x". */
  ref: string;
  name: string;
  remote: boolean;
  current: boolean;
  upstream: string;
  /** Folder of the worktree that has it checked out, else empty. */
  worktree: string;
  /** Last commit date, ms. */
  at: number;
}

export type RepoAction =
  | { kind: 'fetch' }
  | { kind: 'pull' }
  | { kind: 'push' }
  | { kind: 'sync' }
  | { kind: 'publish' }
  | { kind: 'commit'; message: string }
  | { kind: 'stage'; paths: string[] }
  | { kind: 'unstage'; paths: string[] }
  | { kind: 'stage-all' }
  | { kind: 'unstage-all' }
  | { kind: 'checkout'; ref: string }
  | { kind: 'branch'; name: string }
  | { kind: 'abort' };
export type RepoActionKind = RepoAction['kind'];

/** Why git refused, so the panel can say it plainly and offer the way out. */
export type RepoErrorKind =
  | 'no-upstream'
  | 'rejected'
  | 'diverged'
  | 'conflict'
  | 'local-changes'
  | 'nothing-to-commit'
  | 'auth'
  | 'busy'
  | 'invalid'
  | 'other';

/** A refused git action: the kind's sentence, a more precise one in `message` when the hub has it, git's words in `detail`. */
export type RepoActionResult = { ok: true } | { ok: false; kind: RepoErrorKind; message: string; detail: string };

export const NOTICE_ACTS = ['resend', 'goOn', 'restart'] as const;
/** What a notice offers and main does, once. */
export type NoticeAct = (typeof NOTICE_ACTS)[number];
export const isNoticeAct = (v: unknown): v is NoticeAct => NOTICE_ACTS.includes(v as NoticeAct);

export interface HubSnapshot {
  sessions: SessionView[];
  /** What every session spent today (local day), from the turn log. */
  costToday: DayCost;
  models: ModelOption[];
  /** Plan limits of the master's account; null when that account has none (API key, third-party server). */
  usage: UsageState | null;
  /**
   * What the master's account spent this calendar month, from the turn log, when it is a server the hub bridges
   * (an OpenAI-compatible one) and its plan has no readable limits: real tokens and turns, never an invented quota.
   */
  spend: AccountSpend | null;
  /** The models of each account that has a list of its own (Codex), by account id. */
  catalogs: Record<string, ModelOption[]>;
  /** Topics of the master's conversation, most recent activity first. */
  topics: Topic[];
  /** The accounts a session can be switched to, "default" first. */
  accounts: AccountBadge[];
  /** The providers, connected or not, with the models of each. */
  providers: ProviderBadge[];
  /** The decisions queue: every card that waits for an answer, oldest first (shared/decisions). */
  decisions: DecisionCard[];
  /** The last cards that stopped waiting: what became of an answer kept for one of them. */
  closedDecisions: ClosedDecision[];
  /** Autonomy check rounds: whether they run, their interval, and when the next one is due. */
  autonomy: AutonomyState;
  /** The conversations show the agents' steps (HubSettings.showSteps). */
  showSteps: boolean;
  /** Services and jobs the hub holds for the sessions (main/services.ts): queued and running first, then the last ended. */
  services: ServiceView[];
}

/**
 * A snapshot on its way to the window: a session none of whose fields changed since the one before is its id alone, and
 * the decisions queue and the services are left out while no card, no service changed.
 */
export type SnapshotWire = Omit<HubSnapshot, 'sessions' | Unsent> & Partial<Pick<HubSnapshot, Unsent>> & { sessions: (SessionView | string)[] };
type Unsent = 'decisions' | 'closedDecisions' | 'services';

/** What the Services panel shows of one service beside its row: the end of its log, and its process tree. */
export interface ServiceDetail {
  lines: string[];
  /** Its log file. */
  file: string;
  /** Its tree's PIDs, the runner first; empty once it ended; null when they cannot be listed. */
  pids: number[] | null;
}

/** What the composer and the post editor show of a provider. */
export interface ProviderBadge {
  /** A built-in provider, or the slug of one the user added. */
  id: string;
  label: string;
  connected: boolean;
  /** The account its sessions run on ("default" for Anthropic), empty when not connected. */
  accountId: string;
  models: ModelOption[];
  /** What is new at this provider: models never seen, a newer version of its program. */
  news: ProviderNews;
  /** The user's favourite models of it (shared/favorites.ts): a provider the user added has its chosen models. */
  favorites: string[];
  /** Anthropic only: the plan of the account in use ("max", "pro"…), empty when not read; Ultracode is shown by it. */
  plan?: string;
  /** Anthropic only: what that plan allows of Ultracode. */
  ultracodeAccess?: UltracodeAccess;
}

/** An Anthropic account in its block: who it is, whether it is signed in, whether it is the one in use. */
export interface ProviderAccountView {
  /** An account id, or "own" for the user's own Claude Code sign-in. */
  id: string;
  name: string;
  /** Email and plan, once signed in. */
  detail: string;
  connected: boolean;
  error: string;
  active: boolean;
  /** An account the hub made: it can be removed. The user's own sign-in cannot. */
  removable: boolean;
}

/** One way of connecting a provider, as its block in Settings › Accounts shows it. */
export interface MethodView {
  connected: boolean;
  /** Who it is signed in as, or what the key is. */
  detail: string;
  /** An error code (see the settings' errorText), empty when fine. */
  error: string;
}

/** What a provider action answers: done or why not, and the blocks as they are now. */
export interface ProviderResult {
  ok: boolean;
  error: string;
  field: string;
  views: ProviderView[];
}

/** A provider's video models in its form: the ones its API lists, and the ones the user named by hand. */
export interface ProviderVideoView {
  listed: string[];
  manual: string[];
}

/** A provider's block in Settings › Accounts. */
export interface ProviderView {
  /** A built-in provider, or the slug of one the user added. */
  id: string;
  label: string;
  connected: boolean;
  /** The method that is connected (the first when several are), else empty. */
  method: ProviderMethod | '';
  /** Anthropic only: the accounts there are, the active one marked. */
  accounts?: ProviderAccountView[];
  methods: Partial<Record<ProviderMethod, MethodView>>;
  /** The program the sign-in runs in (claude, codex): found on this computer, its version, too old for the hub. */
  cli: { found: boolean; version: string; outdated: boolean } | null;
  /** A provider the user added: what its form shows again. Its key never comes back. */
  custom?: {
    accountId: string;
    baseUrl: string;
    models: string[];
    /** The light model its small calls (haiku, background work) run on; empty = the session's own. */
    smallModel: string;
    /** The plan's own page (its console), where its quota reads; empty when none was named. */
    consoleUrl: string;
    /** The plan usage the user pasted from that console, and when; null when none. */
    quota: QuotaAnchor | null;
    video: ProviderVideoView;
    /** The text models its address last listed, kept across starts, and when (epoch ms, 0 when never). */
    listed: string[];
    listedAt: number;
    /** The Token Plan's own quota, read by Model Studio's CLI: on the plan's provider only. */
    plan?: TokenPlanView;
  };
}

/** A provider the user adds or changes in Settings › Accounts: any server that speaks OpenAI's Chat Completions. */
export interface CustomProviderDraft {
  /** The account behind it, empty for a new one. */
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  /** Video models named by hand. */
  videoModels: string[];
  /** The light model for the harness's small calls; empty = the session's own. */
  smallModel?: string;
  /** The plan's console page, https; empty = none. */
  consoleUrl?: string;
  /** The plan usage pasted from the console; null removes it. Absent on the actions that do not save. */
  quota?: QuotaAnchor | null;
}
export type CustomProviderAction = 'models' | 'test' | 'save' | 'remove';
/**
 * What a custom provider's action answers: `models`, the server's list of text models and `videoModels`, of video
 * ones; `detail`, the server's own words behind an error (the key masked).
 */
export interface CustomProviderResult extends ProviderResult {
  models: string[];
  videoModels: string[];
  detail: string;
}

/**
 * In the master's conversation: `topic`, the topic the item is filed under (none: only in "All"); `also`, further
 * topics of a request about several jobs.
 */
export type ChatItem = (
  /** `remote`: written from claude.ai or the Claude app (Remote Control), not in the hub. */
  | { kind: 'user'; id: string; text: string; images: string[]; files?: AttachedFile[]; remote?: boolean }
  /**
   * `auto`: no one wrote it, a check round (`at`: when it began, if known) or the end of a background task.
   * `info`: a note the hub keeps for the worker until it is handed over, or dropped (main/keptInfo.ts).
   */
  | { kind: 'peer'; id: string; from: string; text: string; auto?: 'round' | 'task'; at?: number; info?: 'kept' | 'given' | 'dropped' }
  | { kind: 'assistant'; id: string; text: string; live: boolean }
  | { kind: 'thinking'; id: string; text: string }
  /** `images`: files main serves for the result's images (media:tool-image), shown only, never sent to the model. `apart`: a plan or a question, never folded with other steps. */
  | { kind: 'tool'; id: string; name: string; summary: string; detail: string; diff: boolean; result: string | null; isError: boolean; images?: string[]; apart?: true }
  | {
      kind: 'permission';
      id: string;
      /** The question in human words, instead of "Permission needed: <tool>". */
      title?: string;
      allowLabel?: string;
      denyLabel?: string;
      /** The detail stays in view (a command, an edit) instead of folding under "Details". */
      showDetail?: boolean;
      tool: string;
      summary: string;
      detail: string;
      diff: boolean;
      reason: string;
      canAlways: boolean;
      state: 'pending' | 'allowed' | 'denied' | 'expired';
    }
  | {
      kind: 'notice';
      id: string;
      /** A short sentence for the user. */
      text: string;
      tone: 'info' | 'error';
      /**
       * A button that opens Settings › Claude, resumes the session (its remote link was cut), or that main answers
       * itself (HubApi.act): sends the lost messages again, takes a cut answer up, starts
       * a program that says nothing again.
       */
      action?: 'accounts-settings' | 'resume' | NoticeAct;
      /** The raw message behind an error, shown folded under "Details". */
      detail?: string;
      /** The card of the decisions queue it speaks of: a button answers it while it waits. */
      card?: number;
    }
) & { topic?: string; also?: string[] };

/** Where to go on reading older messages: a session may have changed conversation with its provider. */
export interface OlderFrom {
  conversation: string;
  before: number;
}

/** `next`: what to ask from for the ones before them, null when there are none. */
export interface OlderItems {
  items: ChatItem[];
  next: OlderFrom | null;
}

export interface PermissionDecision {
  behavior: 'allow' | 'always' | 'deny';
  message?: string;
}

/** Where sessions get their Claude access. `claude-code`: whatever Claude Code itself is set up with (its own sign-in). */
export type Provider = 'claude-code' | 'api-key';
export const PROVIDERS: Provider[] = ['claude-code', 'api-key'];
/** `oauth`: device flow sign-in; `token`: personal access token; `gh`: the GitHub CLI's own sign-in. */
export type GithubSource = 'none' | 'oauth' | 'token' | 'gh';

/**
 * In % of the computer's memory: one session (its program and all it starts), then all sessions together. Above `high`
 * the kernel slows them down to take memory back, above `max` it ends their largest process. 0: no cap.
 */
export interface MemoryCaps {
  sessionHigh: number;
  sessionMax: number;
  allHigh: number;
  allMax: number;
}

export interface HubSettings {
  language: Lang;
  /** False until the first-run setup is finished: the master only starts after it. */
  onboarded: boolean;
  /** Claude Code executable; empty = the binary bundled with the Agent SDK, else `claude` found on the PATH. */
  claudePath: string;
  /** Codex program to run; empty = the one found on the PATH. */
  codexPath: string;
  provider: Provider;
  /** Folders scanned by `list_repos`; the master runs in the first one. */
  workspaces: string[];
  /** Repos the user mainly works on (absolute paths): known to the master, git state shown in the sidebar. */
  mainRepos: string[];
  /** Empty model/effort = exactly like a normal Claude Code session (settings.json: model, effortLevel). */
  master: { model: string; effort: Effort | '' };
  worker: { model: string; effort: Effort | '' };
  /** Models the master may pick for a mission (ad-hoc worker, or permanent one in auto). */
  workerModels: string[];
  /** Highest effort the master may pick for a mission. */
  workerMaxEffort: Effort;
  /** The user's favourite models of each built-in provider, by its id; changed one at a time (setFavorite), never a patch. */
  favoriteModels: Record<string, string[]>;
  /** Permanent workers, in the order the settings show them. */
  team: TeamRole[];
  /** Groups of workers under a lead; changed one at a time (saveGroup), never a patch. */
  groups: TeamGroup[];
  /** Accounts besides the Claude access above ("default"); changed through their own calls, never a patch. */
  accounts: Account[];
  /** Account the master runs on, and the one workers run on unless their post or the user picks another. */
  masterAccount: string;
  workerAccount: string;
  /** The Anthropic account "default" stands for: an account id, or empty for the user's own Claude Code sign-in. */
  anthropicActive: string;
  /** Automatic fallback to another account when one reaches a limit. */
  fallback: FallbackConfig;
  /** Instances of one post at the same time (its own worker included), and workers running at the same time; 0: no limit. */
  parallel: Parallel;
  /** When idle workers sleep or close, and how long a paused conversation's cache is kept warm (shared/lifecycle.ts). */
  lifecycle: LifecycleSettings;
  /** Linux: how much memory the sessions' programs, and what they start, may take (scopes.ts). */
  memoryCaps: MemoryCaps;
  /** Permission mode of every session at launch; empty = Claude Code's own default (settings, else auto or manual). */
  permissionMode: Mode | '';
  /** The user's own guidance, appended to the master's system prompt. */
  masterInstructions: string;
  /** The user's own rule for the model and effort of each mission, in plain words; empty = the hub's grid. */
  modelRule: string;
  /** The "client data" rule in every session's system prompt (shared/clientData); on by default. */
  clientDataRule: boolean;
  /** The master's Remote Control is turned on again whenever its process starts. */
  masterRemote: boolean;
  /** The user agreed to it for a master on ChatGPT too: what they chose for Claude does not count there. */
  masterRemoteChatgpt: boolean;
  /** The workers may load the Notion connector, which only the master gets otherwise; off by default. */
  workersNotion: boolean;
  /** Searches a mission may run with the hub's web_search, for providers that run none; 0 turns it off. */
  webSearchLimit: number;
  /** Linux: the crashes of the workers' programs leave their files (scopes.ts); off by default. */
  workerCoreFiles: boolean;
  /** Speedrun mode: the master's pane shows the decisions queue instead of its conversation. Stays on across restarts. */
  speedrun: boolean;
  /** Autonomy check rounds: the master receives a round every `minutes` minutes while enabled (shared/autonomy.ts). */
  autonomy: AutonomySettings;
  /** The master starts workers and gives posts folders anywhere without asking the user first; off by default. */
  allowAllFolders: boolean;
  /** December's snow and snowman over the window (renderer/season.ts); on by default, nothing the other months. */
  seasonDecor: boolean;
  /** Conversations show the agents' steps (commands, reads, thinking); off, one line under the session's name says the one under way. On by default. */
  showSteps: boolean;
  /** Neither the screens nor the computer go to sleep while the app is open (main/awake.ts); off by default. */
  keepAwake: boolean;
  /** The keys that capture the screen from any application (shared/shortcut.ts); '' for none. */
  captureShortcut: string;
  /** Which sections and controls are used is counted, on this computer only (main/uiUsage.ts); on by default. */
  usageStats: boolean;
  /** Claude sessions signed in to claude.ai start with Claude in Chrome (the user's browser, through its extension); on by default. */
  claudeInChrome: boolean;
  github: {
    /** Client ID of the GitHub OAuth App used for the device flow; empty = the build's default. */
    clientId: string;
    source: GithubSource;
    login: string;
    /** Sessions get this GitHub access for git and gh (a token source puts the token in their environment). */
    shareWithSessions: boolean;
  };
  /** When the hub installs its own updates (a source checkout of the official repository). */
  updates: UpdateMode;
  /** The topics column of the master: its groups' order and the folded ones. */
  topicGroups: TopicGroupPrefs;
  /** The sidebar's folders of posts: only how the Team section is arranged. */
  teamFolders: TeamFolderPrefs;
  /** Who gets each Claude Code plugin, and for whom its skills are permanent (pluginGovernance.ts). */
  pluginRules: PluginRules;
  /** Background colour of the window ("#rrggbb"), the surfaces derived from it; empty = the system's appearance. */
  background: string;
  dictation: DictationSettings;
  alerts: AlertSettings;
}

/** Settings as the renderer sees them: secrets only as "set or not". */
export interface SettingsView {
  settings: HubSettings;
  apiKeySet: boolean;
  /** Accounts whose key is stored (an API key, an OpenAI key), by id. */
  accountKeys: string[];
  githubTokenSet: boolean;
  /** The OS keychain can encrypt secrets (safeStorage); without it no secret is stored. */
  secureStorage: boolean;
  /** A client ID ships with this build, so the device flow works without configuring one. */
  defaultClientId: boolean;
  /** This machine has a native dictation engine (Apple's), whether or not it is switched on. */
  dictationNative: boolean;
  /** The transcription services whose key is stored. */
  dictationKeys: SttPresetId[];
  platform: string;
  version: string;
}

/** Sections the renderer may replace; the main process validates each field. The team changes one post at a time (saveRole). */
export type SettingsPatch = Partial<Omit<HubSettings, 'onboarded' | 'github' | 'claudePath' | 'codexPath' | 'team' | 'groups' | 'accounts' | 'anthropicActive' | 'dictation' | 'favoriteModels' | 'pluginRules' | 'alerts' | 'autonomy'>> & {
  dictation?: Partial<DictationSettings>;
  alerts?: Partial<AlertSettings>;
  github?: Partial<Pick<HubSettings['github'], 'clientId' | 'shareWithSessions'>>;
  autonomy?: Partial<AutonomySettings>;
};

/** A Claude Code subagent file (.claude/agents/*.md) offered as a starting point for a post. */
export interface AgentFile {
  /** "user" (~/.claude/agents) or the name of the followed repo it was found in. */
  scope: string;
  path: string;
  role: Omit<TeamRole, 'id'>;
  /** Subagent settings a post does not carry (its tools, a bypass mode…), named so the user knows. */
  ignored: AgentDrop[];
}

/** The Codex program, as the accounts section reports it. */
export interface CodexCli {
  found: boolean;
  version: string;
  /** Older than the first version the hub was written against. */
  outdated: boolean;
}

export interface ClaudeStatus {
  /** A Claude Code the sessions can run was found (its path stays in the main process). */
  found: boolean;
  /** What Claude Code reports about its credentials once started with the hub's settings; null when it could not start. */
  account: { ready: boolean; provider: string; email: string; plan: string; source: string } | null;
  error: string;
}

export interface GithubDevice {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
}

export interface Result {
  ok: boolean;
  error: string;
}

export interface FoundRepo {
  name: string;
  path: string;
  remote: string;
}

/** A repository of the connected GitHub account. */
export interface GithubRepo {
  /** owner/name */
  slug: string;
  private: boolean;
  description: string;
  pushedAt: number;
}

/** The clipboard as the sketch window sees it: no picture, the one it took last, or a new one. */
export type SketchClip = 'none' | 'used' | 'fresh';
/** A picture's encoded bytes and their type (image/png...). */
export interface SketchPicture {
  bytes: Uint8Array;
  type: string;
  /** Its fingerprint, '' for an area of the screen (not from the clipboard). */
  hash: string;
}

/** Why a capture of the screen gave nothing. `blank`: the screen's picture is all black (a game in exclusive full screen). */
export type CaptureError = 'cancelled' | 'busy' | 'permission' | 'blank' | 'failed';
export type CaptureResult = { ok: true; picture: SketchPicture } | { ok: false; error: CaptureError };
/** Whether this computer can capture its screen, and the shortcut that starts it from any application. */
export interface CaptureState {
  supported: boolean;
  /** As the settings hold it (shared/shortcut.ts), '' for none. */
  shortcut: string;
  /** The system gave the app those keys; false when another program has them. */
  registered: boolean;
}

export interface HubApi {
  onSnapshot(cb: (snapshot: SnapshotWire) => void): void;
  onItems(cb: (sessionId: string, items: ChatItem[], reset: boolean) => void): void;
  /** Items older than those in view, all or a topic's; `from`: the last answer's `next`. Null when they cannot be read. */
  older(sessionId: string, topic: string | null, from: OlderFrom | null): Promise<OlderItems | null>;
  /** Items that left a conversation: the oldest of a long one, or a reply that was no reply. */
  /** `oldest`: the first ones of a long conversation, which can be read again (`older`). */
  onItemsGone(cb: (sessionId: string, ids: string[], oldest: boolean) => void): void;
  onPulse(cb: (pulses: [string, SessionPulse][]) => void): void;
  onRepo(cb: (status: RepoStatus) => void): void;
  onEvent(cb: (sessionId: string, kind: HubEventKind) => void): void;
  /** Paths of the repos shown in the sidebar, sent at start and whenever the settings change them. */
  onRepos(cb: (paths: string[]) => void): void;
  /** Whether the window has the focus, sent at start and whenever it changes. */
  onFocus(cb: (focused: boolean) => void): void;
  ready(): void;
  /** The repo calls take the folder of a checkout (main folder or worktree) of a main repo. */
  repoGraph(path: string, filter: GraphFilter, limit: number): Promise<RepoGraph>;
  /** `id`: a commit hash, or "incoming" / "outgoing" for the changes since the merge base with the upstream. */
  repoDetails(path: string, id: string): Promise<CommitDetails>;
  repoBranches(path: string): Promise<RepoBranch[]>;
  /** Opens a changed file of a watched checkout, named from its root. */
  repoOpenFile(path: string, file: string, action: import('./localFiles').LocalFileAction, digest?: string): Promise<import('./localFiles').LocalFileResult>;
  repoAction(path: string, action: RepoAction): Promise<RepoActionResult>;
  /** Stops a service (a queued one leaves the queue). */
  stopService(id: string): Promise<void>;
  /** Starts a queued job at once, in spite of what it waits for. */
  startServiceNow(id: string): Promise<void>;
  serviceDetail(id: string): Promise<ServiceDetail | null>;
  /** The machine's figures come every few seconds while `on` (the Services panel is open). */
  watchMachine(on: boolean): void;
  onMachine(cb: (m: MachineView) => void): void;
  /** Its curves, meanwhile: the last quarter of an hour at once, then each new reading. */
  onMachineHistory(cb: (h: MachineHistoryView) => void): void;
  /** Claude Code's commands and skills for a session's composer (those it runs as typed). */
  sessionCommands(id: string): Promise<CliCommand[]>;
  compact(id: string, instructions: string): void;
  /** Starts the session over in a new, empty conversation; `force`: even while it works, stopping what runs. */
  clear(id: string, force?: boolean): void;
  /** Deletes one of the master's topics and the history filed under it; the master's own conversation stays. */
  deleteTopic(topic: string): void;
  /** Puts a topic in a group of the topics column (a repo's main folder, "" for General); undefined: back with its repo. */
  moveTopic(topic: string, group: string | undefined): void;
  /** Says the session's cost and tokens in its conversation. */
  showCost(id: string): void;
  /** Starts a read-only worker that finds out why this worker has been silent; resolves to the refusal, '' once started. */
  analyze(id: string): Promise<string>;
  /** Turns logged in [from, to), oldest first, and when the log started. */
  costHistory(from: number, to: number): Promise<{ records: TurnRecord[]; since: number; missions?: MissionEvent[]; reports?: MissionReport[] }>;
  /** Where the tokens went (the token index, built on this computer from the CLIs' journals). */
  tokenReport(filters: TokenFilters): Promise<TokenState>;
  /** The costliest actions of one category, under the same filters. */
  tokenDetail(filters: TokenFilters, category: Category): Promise<TokenDetail>;
  onTokenProgress(cb: (progress: TokenProgress) => void): () => void;
  /** Loads the conversation of a closed session so it can be read without resuming it. */
  open(id: string): void;
  /** `topic`: the master's topic the message is written in, else null. */
  send(id: string, text: string, images: ImageInput[], topic: string | null, files: FileInput[]): void;
  /** Where a picked, dropped or pasted file is on disk ('' for one that only exists in memory, like a screenshot). */
  pathOf(file: File): string;
  /** Whether the clipboard holds a picture, and whether the sketch window took it already. */
  sketchPeek(): Promise<SketchClip>;
  /** The clipboard's picture (with `onlyFresh`, only one the sketch window has not taken yet). */
  sketchTake(onlyFresh: boolean): Promise<SketchPicture | null>;
  /** The clipboard picture of this fingerprint is the page now: it is not offered again. */
  sketchTaken(hash: string): void;
  captureState(): Promise<CaptureState>;
  /** The user picks a zone of the screen, or all of it. Only right after a click or a key of theirs: cancelled otherwise. */
  capture(): Promise<CaptureResult>;
  /** The settings read new keys: the current shortcut leaves them alone meanwhile. */
  captureReading(on: boolean): void;
  /** A capture started by the shortcut, from any application. */
  onCapture(cb: (result: CaptureResult) => void): void;
  interrupt(id: string): void;
  setModel(id: string, model: string): void;
  setEffort(id: string, effort: Effort): void;
  /** Drops the model, effort and account the user picked by hand: its post's, the master's or the settings' apply again. */
  resetChoice(id: string): void;
  /** Turns Ultracode on or off for a session (Claude Code, a plan that allows it). */
  setUltracode(id: string, on: boolean): void;
  setMode(id: string, mode: Mode): void;
  /** Turns Remote Control on or off: only from the user's own action in the composer. */
  setRemote(id: string, on: boolean): void;
  /** The phones of a master driven from the ChatGPT app: read again, a code for one more, or one removed (`phone`). */
  remotePhones(id: string, action: 'read' | 'code' | 'remove', phone?: string): void;
  /** Moves a session to another account (an id, "default"); it restarts on it with its conversation. */
  setAccount(id: string, account: string): void;
  /** Puts a session on a provider (anthropic, openai, deepseek): it moves to the account behind it, if connected. */
  setProvider(id: string, provider: string): void;
  /** One choice: a provider and a model of it, applied together. */
  setProviderModel(id: string, provider: string, model: string): void;
  decide(id: string, requestId: string, decision: PermissionDecision): void;
  /** The user's answers to the decisions queue, confirmed together: one message to the master, all or nothing. */
  decisionsSubmit(answers: GivenAnswer[]): Promise<DecisionSubmitResult>;
  /** The long form of a card and what its links show (a diff's stat). */
  decisionDetail(id: number): Promise<DecisionDetail | null>;
  /** What was decided, the latest first. */
  pastDecisions(): Promise<PastDecision[]>;
  stop(id: string): void;
  resume(id: string): void;
  /** The button of a notice in a conversation, pressed: main knows what that notice offers. */
  act(id: string, item: string): void;
  /** Closed ad-hoc workers or instances, one or the whole "Done" group at once. */
  remove(ids: string[]): void;
  /**
   * `open` opens a folder or a document; anything else comes back as `choose`, for the user to pick an action.
   * `digest`: for `run`, the one `choose` gave, so that only the content shown runs.
   */
  openLocalFile(id: string, path: string, action: import('./localFiles').LocalFileAction, digest?: string): Promise<import('./localFiles').LocalFileResult>;
  openExternal(url: string): void;
  /** An image or a video a message names, for its session: a media-scheme URL once main allowed the file. */
  resolveMedia(id: string, path: string): Promise<import('./media').MediaResult>;
  /** An image of a tool step's result, by its place in the step's `images`. */
  toolImage(id: string, toolId: string, index: number): Promise<import('./media').MediaResult>;
  /** A web image or video, asked for by the user: fetched by main (https, public host). */
  remoteMedia(url: string): Promise<import('./media').MediaResult>;
  /** "Save as…" for a media-scheme URL: main asks where, then copies or downloads it. */
  saveMedia(url: string): Promise<import('./media').MediaSaveResult>;
  /** The folder of a media-scheme URL's local file, in the file manager. */
  revealMedia(url: string): Promise<boolean>;
  getSettings(): Promise<SettingsView>;
  saveSettings(patch: SettingsPatch): Promise<SettingsView & Result>;
  checkClaude(): Promise<ClaudeStatus>;
  /** The Codex program on this computer: found or not, its version, and whether the hub knows that version. */
  checkCodex(): Promise<CodexCli>;
  /** The providers' blocks in Settings › Accounts, checked now. */
  providers(): Promise<ProviderView[]>;
  /** Stars a model of a built-in provider, or takes its star off: its favourites as they are now, null when refused. */
  setFavorite(provider: ProviderId, model: string, on: boolean): Promise<string[] | null>;
  /** Connects a provider with an API key (checked with its service, kept in the keychain). */
  connectProvider(provider: ProviderId, method: ProviderMethod, key: string): Promise<ProviderResult>;
  /** Opens the program's own sign-in in a terminal window; false when none could open. */
  loginProvider(provider: ProviderId, method: ProviderMethod): Promise<boolean>;
  disconnectProvider(provider: ProviderId, method: ProviderMethod): Promise<ProviderResult>;
  /** Installs or updates the program a provider's sign-in runs in; `opened`: an installer runs in a terminal window. */
  installProvider(provider: ProviderId): Promise<ProviderResult & { opened: boolean }>;
  /** Anthropic's accounts: use one (make it the active one), add one, sign one in again, remove one. */
  anthropicAccount(action: 'use' | 'add' | 'login' | 'remove', id: string): Promise<ProviderResult & { opened: boolean }>;
  /**
   * A provider the user adds: list its models, test a short chat call, save it, remove it. `key`: the typed key, or
   * null for the stored one (used only while the address stays the same).
   */
  customProvider(action: CustomProviderAction, draft: CustomProviderDraft, key: string | null): Promise<CustomProviderResult>;
  /** The Token Plan's quota, read again through Model Studio's CLI unless it was within 5 minutes; null without the plan's provider. */
  tokenPlan(): Promise<TokenPlanView | null>;
  /** Opens the Token Plan's console sign-in through Model Studio's CLI, then gives the views with the plan read again. */
  tokenPlanSignIn(): Promise<ProviderView[]>;
  /**
   * Creates (empty id) or changes an account. `key`: an API key to check and store, null to keep the stored one,
   * '' to remove it. A key is checked with its service first; `field` names the field refused.
   */
  saveAccount(account: Account, key: string | null): Promise<SettingsView & Result & { id: string; field: string; status: AccountStatus | null }>;
  /** Signs it out (a Claude account) and forgets it; its sessions move to their usual account. */
  deleteAccount(id: string): Promise<SettingsView & Result>;
  checkAccount(id: string): Promise<AccountStatus>;
  /** Opens a terminal window with Claude Code's own sign-in, for that Claude account's folder; false when none could open. */
  accountLogin(id: string): Promise<boolean>;
  /** The GitHub CLI on this machine: installed or not, and the login it is signed in with (else empty). */
  ghStatus(): Promise<{ installed: boolean; login: string }>;
  /** Opens a terminal window with the GitHub CLI's own sign-in; false when none could open. */
  githubTerminal(): Promise<boolean>;
  githubDeviceStart(): Promise<GithubDevice & Result>;
  /** Resolves once the device flow ends: signed in, denied, expired or cancelled. */
  githubDeviceWait(): Promise<SettingsView & Result>;
  githubCancel(): void;
  githubUseToken(token: string): Promise<SettingsView & Result>;
  githubUseGh(): Promise<SettingsView & Result>;
  githubDisconnect(): Promise<SettingsView>;
  /** Whether the saved GitHub sign-in still works (expired or revoked token, gh signed out). */
  githubCheck(): Promise<Result>;
  pickFolder(): Promise<string | null>;
  /** The models, efforts and folders a new conversation can take: those of the master's spawn_worker. */
  conversationChoices(): Promise<ConversationChoices>;
  /** Opens a worker conversation the user talks to, the way the master starts its workers. */
  newConversation(spec: NewConversation): Promise<NewConversationResult>;
  scanRepos(roots: string[]): Promise<FoundRepo[]>;
  /** Repositories of the connected GitHub account, most recently pushed first. */
  githubRepos(): Promise<Result & { repos: GithubRepo[] }>;
  /** Clones owner/name into one of the working folders and adds it to the main repos. */
  cloneRepo(slug: string, root: string): Promise<SettingsView & Result>;
  /** Creates a post (empty id) or replaces the one with this id; `field` names the field refused. */
  saveRole(role: TeamRole): Promise<SettingsView & Result & { field: string }>;
  /** `error` is "working" when its worker is in the middle of a turn. */
  deleteRole(id: string): Promise<SettingsView & Result>;
  moveRole(id: string, delta: -1 | 1): Promise<SettingsView>;
  /** Creates a group (empty id) or replaces the one with this id; `field` names the field refused. */
  saveGroup(group: TeamGroup): Promise<SettingsView & Result & { field: string }>;
  deleteGroup(id: string): Promise<SettingsView & Result>;
  /** Subagent files of ~/.claude/agents and of the followed repos. */
  agentFiles(): Promise<AgentFile[]>;
  /** The ideas forum: every call answers with the forum's state, fresh or from the cache. */
  forum(action: ForumAction): Promise<ForumResult>;
  /** The user's own notebook of ideas, kept on this computer: every call answers with the whole list. */
  ideas(action: IdeasAction): Promise<IdeasResult>;
  /** The projects the purge of ephemeral files lists (docs/purge-ephemeres.md). */
  purgeProjects(): Promise<PurgeProject[]>;
  /** Folders right under a wide one (the Desktop) where agents wrote: reads the transcripts (some seconds the first time). */
  purgeSuggest(): Promise<PurgeProject[]>;
  /** Scans a listed project: nothing moves. */
  purgeScan(root: string): Promise<PurgeReport>;
  /** Sends entries of the scan (by id) to the trash, each checked again first. */
  purgeTrash(scanId: string, ids: number[]): Promise<PurgeTrashResult>;
  /** What the folders this scan skipped weigh, and what is left on the disk: slower than the scan, asked after it. */
  purgeSpace(scanId: string): Promise<PurgeSpace>;
  purgeHistory(root: string): Promise<PurgeLogEntry[]>;
  purgeRestore(logId: string): Promise<PurgeRestoreResult>;
  purgeSettings(root: string): Promise<PurgeSettingsView>;
  purgeSaveSettings(root: string, exclude: string[]): Promise<PurgeSettingsView>;
  /** Picks a folder to add; null when cancelled. */
  purgeAdd(): Promise<{ project: PurgeProject | null } | { problem: string } | null>;
  purgeRemove(root: string): Promise<PurgeProject[]>;
  purgeOpen(root: string): Promise<void>;
  purgeReveal(scanId: string, id: number): Promise<void>;
  /** The worktrees whose worker is gone, with why each stays (docs/purge-ephemeres.md). */
  oldTrees(): Promise<OldTreesView>;
  /** The user's answer: `go` leave when nothing would be lost, `leave` are never touched again. */
  cleanOldTrees(go: string[], leave: string[]): Promise<OldTreesCleaned>;
  laterOldTrees(): Promise<void>;
  neverOldTree(path: string, on: boolean): Promise<void>;
  openOldTree(path: string): Promise<void>;
  /** The scratch removed workers left, and a disk nearly full. */
  onSpace(cb: (notice: SpaceNotice) => void): void;
  /** True when all of it went to the trash. */
  trashDrafts(id: string): Promise<boolean>;
  leaveDrafts(id: string): Promise<void>;
  onOldTrees(cb: (view: OldTreesView) => void): void;
  /**
   * Has an agent sort a scan, a part of it, or the copies of projects (TREES_TARGET). '' once started, else why not:
   * one of TRIAGE_ERRORS, or a sentence.
   */
  triageStart(target: string, scanId: string, scope: TriageScope): Promise<string>;
  /** Its progress and its opinions, lowered by the facts as they are now. */
  triageView(target: string, scanId: string): Promise<TriageView>;
  triageStop(target: string): Promise<void>;
  /** Sends to the trash those of these files still judged deletable once checked again. */
  triageTrash(root: string, scanId: string, ids: number[]): Promise<PurgeTrashResult>;
  /** The same for copies of projects. */
  triageClean(paths: string[]): Promise<OldTreesCleaned>;
  /** A sorting moved on: what is shown is asked for again. */
  onTriage(cb: () => void): void;
  /** MCP servers, skills and plugins of the user's Claude Code, with the servers' state of the last check. */
  capabilities(): Promise<Capabilities>;
  /** Asks Claude Code for each server's state (some seconds). */
  checkCapabilities(): Promise<Capabilities>;
  addMcp(draft: McpDraft): Promise<CapResult>;
  removeMcp(name: string, source: McpSource, project: string): Promise<CapResult>;
  /** Signs in to a server in the browser, as /mcp does; answers once connected, cancelled, or left to claude.ai. */
  connectMcp(name: string): Promise<ConnectResult>;
  cancelConnectMcp(name: string): Promise<void>;
  /** Checks a server again (it is started anew), then the running sessions reconnect to it. */
  restartMcp(name: string): Promise<ConnectResult>;
  /** Disables a skill of the user's (moved to ~/.claude/skills-disabled), or enables it back. */
  moveSkill(dir: string, enable: boolean): Promise<CapResult>;
  deleteSkill(dir: string, disabled: boolean): Promise<CapResult>;
  pasteSkill(name: string, text: string): Promise<CapResult>;
  githubSkill(url: string, skill: string): Promise<CapResult>;
  setPlugin(id: string, on: boolean): Promise<CapResult>;
  /** The plugin rules and who they can name: the master, the posts, the one-offs, the open workers. */
  pluginGovernance(): Promise<GovView>;
  /** Saves the plugin rules (open sessions apply them at their next message); false when they are not valid. */
  savePluginRules(rules: PluginRules): Promise<GovView & { ok: boolean }>;
  /** The team changed outside the settings screen (the master's tools). */
  onTeam(cb: (team: TeamRole[]) => void): void;
  /** Ends the first-run setup and starts the master. */
  finishSetup(): Promise<void>;
  /** Closes and opens the hub again, without asking: the user clicked a restart button. */
  relaunch(): void;
  /** Sessions a restart would interrupt (a turn or background tasks in progress). */
  busySessions(): Promise<number>;
  onUpdate(cb: (state: UpdateState) => void): void;
  /** A discovery at a connected provider (a new model, a newer program), told once. */
  onNews(cb: (toast: NewsToast) => void): void;
  /** A sound to play (the settings allow it); `open`: a click on its system notification brought this session back, on this topic of the master's. */
  onAlert(cb: (kind: AlertKind) => void): void;
  onOpenSession(cb: (id: string, topic: string | null) => void): void;
  /** The user looked at a provider's news (opened its menu): the dots and the "New" tags go. */
  ackNews(provider: ProviderId): void;
  /** Updates a provider's program in one click (or moves it to another install): null when nothing started. */
  updateCli(provider: ProviderId, action: UpdateAction): Promise<CliRun | null>;
  /** The updates of programs shown now (running or finished). */
  cliUpdates(): Promise<CliRun[]>;
  /** The user closed a finished update's notice. */
  dismissCliUpdate(provider: ProviderId): void;
  onCliUpdate(cb: (run: CliRun) => void): void;
  updateState(): Promise<UpdateState>;
  /** Asks the official repository now. */
  checkUpdate(): Promise<UpdateState>;
  /**
   * "Update" (or "Realign", after a rewrite of the official history: confirmed in a native dialog). With sessions at
   * work, `ask` gets the state back with `confirm` set, and the window asks: `when-quiet` or `now`.
   */
  installUpdate(choice: UpdateChoice): Promise<UpdateState>;
  /** The answer to a countdown to an unattended restart. */
  answerUpdate(answer: import('./update').UpdateAnswer): void;
  /** Opens the hub's own folder (local modifications to look at). */
  openUpdateFolder(): void;
  /** What changed since the last start (docs/notes-de-version.md), null for nothing to show. */
  releaseNotes(): Promise<PendingNotes | null>;
  /** The window showed them: the next start shows only lines added since. */
  releaseNotesSeen(): void;
  /** Whether this machine can dictate (macOS 26 and later), and the voice asset is installed. */
  dictationSupport(): Promise<DictationSupport>;
  /** Asks for the microphone if needed; `error` is "denied" when the system refuses it. */
  dictationPermission(): Promise<Result>;
  /** Starts the engine; `terms` are names and jargon to favour. Audio follows with dictationAudio. */
  dictationStart(terms: string[]): Promise<Result>;
  /** 16 kHz mono 16-bit little-endian PCM. */
  dictationAudio(pcm: ArrayBuffer): void;
  /** The audio has ended: the engine settles the text and answers with a `final` event. */
  dictationStop(): void;
  dictationCancel(): void;
  /** Keeps (checked with the service first) or, with null, forgets the key of a transcription service. */
  dictationKey(preset: SttPresetId, key: string | null): Promise<SettingsView & Result>;
  onDictation(cb: (event: DictationEvent) => void): void;
  /** What the page counted of its own use since the last time (shared/uiUsage.ts): kept on this computer. */
  usageAdd(batch: UsageBatch): void;
  usageReport(): Promise<UsageReport>;
  /** Writes every day kept to a file the user picks; `path` is '' when they changed their mind. */
  usageExport(format: ExportFormat): Promise<Result & { path: string }>;
  /** Erases all that was counted. */
  usageClear(): Promise<Result>;
  usageOpenFolder(): void;
}

/** What became of the answers sent. `changed`: a question went or changed meanwhile, nothing left; `failed`: `detail` says why. */
export type DecisionSubmitResult = { ok: true } | { ok: false; error: 'invalid' | 'changed' | 'failed'; detail?: string };

/** What a card shows on demand. */
export interface DecisionDetail {
  /** The long form its source gave: the command to allow, the edit to make. */
  text: string;
  /** What each git link of the card gives, in the order of its links: the stat, or why it could not be read. */
  links: { ref: string; ok: boolean; text: string }[];
}
