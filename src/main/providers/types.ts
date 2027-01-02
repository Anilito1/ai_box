import type { ZodRawShape } from 'zod';
import type { Totals } from '../../shared/costs';
import type { ProgramReminder } from '../../shared/reminders';
import type { Effort, HarnessId, Mode, RateLimits, RemotePhone, RemoteRefusal } from '../../shared/types';
import type { Block } from './blocks';
import type { EffectivePolicy, ProviderCapabilities } from './capabilities';

// What the session manager knows of an AI agent, whichever program runs it. An adapter (providers/<harness>) starts the
// program, turns its own protocol into AgentEvents and carries the hub's requests back; the manager keeps everything
// that is the hub's own (topics, worktrees, posts, handoff, costs, idle closing).

export type { HarnessId };

/** A model an account offers, with the efforts it takes. */
export interface AgentModel {
  value: string;
  displayName: string;
  description: string;
  /** The canonical model id `value` stands for (an alias), when known. */
  resolvedModel?: string;
  efforts: Effort[];
  /** The model takes no effort setting. */
  noEffort?: boolean;
}

/** A command or skill of the program (typed with a "/"), as it lists them. */
export interface AgentCommand {
  name: string;
  description: string;
  argumentHint: string;
  aliases?: string[];
}

/** A tool of the hub offered to an agent (spawn_worker, message_master…), in MCP's shape. */
export interface HubToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}
export interface HubTool {
  name: string;
  description: string;
  shape: ZodRawShape;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any, extra?: unknown) => Promise<HubToolResult>;
  /** Always in the prompt, never deferred behind the tool search (Claude Code). */
  alwaysLoad?: boolean;
  /**
   * Every call asks the user, even in "Allow everything": left out of the allowed tools and under an ask rule of its
   * own, which Claude Code applies in bypass too. Claude Code only: no other program is given such a tool.
   */
  confirm?: boolean;
}

/** A message for the agent: text, or text and images, as the Messages API writes it. */
export interface AgentInput {
  content: string | Block[];
}

export interface PermissionRequest {
  tool: string;
  input: Record<string, unknown>;
  /** Why the program asks, in its own words (may be empty). */
  reason: string;
  /** Asked by a turn started from the phone (Codex), under the permissions chosen there: no mode of the hub answers it. */
  phone?: boolean;
  /** Allowing it for good is possible (the program proposed a rule). */
  canAlways: boolean;
  /** Asked only because a permission rule says "ask" (a repo's `permissions.ask`); unknown to some providers. */
  byRule?: boolean;
  /** The call it is about (Claude Code): the same id reaches the hub's tool when it runs. */
  toolUseId?: string;
  signal: AbortSignal;
}
export type PermissionAnswer = { behavior: 'allow'; always: boolean } | { behavior: 'deny'; message: string };

/** An MCP server asking the user something (a confirmation before a destructive query, a form, a sign-in). */
export interface ElicitationRequest {
  serverName: string;
  message: string;
  mode?: 'form' | 'url';
  requestedSchema?: Record<string, unknown>;
}
export type ElicitationAnswer = { action: 'accept'; content: Record<string, boolean | string> } | { action: 'decline' };

/**
 * A provider told the agent it cannot go on for now. `resetsAt` (epoch seconds) says when it can, when it knows.
 * Phase 4 turns these into a cooldown of the account and a fallback to the next one.
 */
export interface LimitSignal {
  kind: 'rate' | 'quota' | 'overloaded' | 'auth';
  resetsAt: number | null;
  /** Where it came from (an event or error name), for the log. */
  source: string;
}

export type AgentEvent =
  /** The conversation the process runs: its id (given by the program for some), model, effort and permission mode. */
  | { type: 'conversation'; id: string; mode: Mode; effort: Effort | null; model: string }
  | { type: 'compacted'; before: number; after?: number }
  | { type: 'commands'; commands: AgentCommand[] }
  | { type: 'compacting'; on: boolean }
  /** The context in use and the model's window, said during a turn by a program whose replies do not carry it. */
  | { type: 'context'; tokens: number; size: number }
  | { type: 'retry' }
  /** A hook of the user's settings failed (Claude Code goes on without it): its name and the end of what it said. */
  | { type: 'hookFailed'; hook: string; detail: string }
  /** Level signal: the background tasks running now (their descriptions). */
  | { type: 'background'; tasks: string[] }
  /**
   * A subagent task starts or ends. What the program says of it besides (the tool call that launched it, its
   * description and type, its summary at the end) comes only when it says it.
   */
  | {
      type: 'agentTask';
      id: string;
      state: 'start' | 'done' | 'failed' | 'stopped';
      toolUseId?: string;
      description?: string;
      agentType?: string;
      background?: boolean;
      summary?: string;
    }
  /** A subagent task goes on: the tool it last called, a line of progress, or its move to the background. */
  | { type: 'agentProgress'; id: string; toolUseId?: string; lastTool?: string; summary?: string; background?: boolean }
  /** What a subagent's model wrote or got back, by the id of the tool call that launched it. */
  | { type: 'agentSteps'; parent: string; blocks: Block[] }
  | { type: 'limit'; signal: LimitSignal }
  /** A fragment of the reply being written: a text block starts, or text is added to it. */
  | { type: 'stream'; textStart: boolean; delta: string }
  /** `local`: written by the program itself (its answer to /context...), no model was asked. */
  | { type: 'assistant'; id: string; blocks: Block[]; error: string; contextTokens: number; local?: boolean }
  /** One of the hub's prompts reached the model (the program replays it as it takes it). */
  | { type: 'promptTaken'; text: string }
  /** A message from another session, delivered by the program's own messaging. */
  | { type: 'peer'; id: string | null; from: string; body: string | null; blocks: Block[] }
  | { type: 'toolResults'; blocks: Block[] }
  | {
      type: 'turn';
      /** `subtype` is 'success' unless the turn was cut or failed; `isError`: a "success" that carries an error's wording. */
      subtype: string;
      isError: boolean;
      result: string;
      /** The program gave up on the turn on an error (its error frame says which), rather than being stopped. */
      failed?: boolean;
      /** Prompts still waiting in the program's queue, when it says. */
      queued: number | null;
      /** The window the program reports for each model of the turn, by model id (a subagent's too). */
      contextWindows: Record<string, number>;
      /** Running totals of the conversation. */
      usage: Totals;
    }
  /** Model content that is no reply text (its thinking, a tool's input), as an estimate for the turn's token count. */
  | { type: 'output'; tokens: number; /** The program does not say whose: a subagent's as well as the turn's. */ unattributed?: boolean }
  /** A real count of what the model sent: of the reply being written, or of the whole turn. */
  | { type: 'outputTokens'; of: 'reply' | 'turn'; tokens: number }
  /** The model starts another reply within the turn. */
  | { type: 'reply' }
  /** A subagent's model answered. Which subagent the program does not say of its limits and retries, so nor does this. */
  | { type: 'subagent' }
  /**
   * Remote Control: the state of the program's connection to its phone app, in Claude Code's words, and why it ended.
   * `why`: the refusal behind that end, where the program tells it (Codex).
   */
  | { type: 'remote'; state: string; detail: string; why?: RemoteRefusal }
  /** A message the user wrote from claude.ai, the Claude app or the ChatGPT app (Remote Control): the program takes it in itself. */
  | { type: 'remotePrompt'; id: string | null; blocks: Block[] }
  /** Something arrived that changes nothing but "the session is alive". */
  | { type: 'activity' };

export interface LaunchSpec {
  role: 'master' | 'worker';
  /** A conversation the user opened by hand: it keeps the model's whole window, like the master's. */
  userOpened?: boolean;
  /** The session's name: how other sessions address it. */
  name: string;
  cwd: string;
  extraDirs: string[];
  /** Folders the session reads without working in them: the files the user attaches. */
  readDirs: string[];
  readOnly: boolean;
  /** The master on a ChatGPT sign-in: Remote Control may be asked of it, so its program is started able to take it (Codex). */
  phone?: boolean;
  /** Only looks into another session (a diagnosis): never writes to the others, whatever its tools. */
  observer?: boolean;
  /**
   * Only reads files and answers through the hub's tools (the sorting of ephemeral files): no command, no MCP server of
   * the user's, whatever the permission mode. Claude Code is held to it tool by tool; the others by their read-only mode.
   */
  lookOnly?: boolean;
  /** Empty = the program's own choice (its settings). */
  model: string;
  effort: Effort | null;
  /** Ultracode on from the start (Claude Code only; the others ignore it). */
  ultracode: boolean;
  /**
   * Claude Code plugins switched for this session alone, over the user's own settings (pluginGovernance.ts); absent or
   * empty = none. The other programs load no Claude Code plugin and ignore it.
   */
  plugins?: Record<string, boolean>;
  /** A worker may load the Notion connector too (settings.workersNotion); the master always has it. */
  workersNotion?: boolean;
  /** Claude Code only: Claude in Chrome on (true) or off (false) for this session; absent = the user's own setting. */
  chrome?: boolean;
  mode: Mode | null;
  /** The hub's instructions for this session, added to the program's own. */
  instructions: string;
  /** Instructions rendered afresh at each launch rather than recorded once (the master, a post, permanent skills). */
  stableInstructions: boolean;
  /** Its provider runs no web search: Claude Code's WebSearch is taken from it (the hub's web_search stands in). */
  noWebSearch?: boolean;
  tools: HubTool[];
  /** Where a program that cannot take in-process tools reaches the hub's tools: a local MCP server and its token. */
  mcp: { url: string; token: string } | null;
  /** Absolute path of the program, empty = its default. */
  executable: string;
  env: Record<string, string>;
  /** Prior process totals, for providers whose protocol only reports per-prompt usage. */
  initialUsage?: Totals;
  conversation: { id: string; resume: boolean };
  input: AsyncIterable<AgentInput>;
  /** Something really came from the process: called at reception, before any translation. No timer of its own. */
  onSignal(): void;
  /** The program's process exists: its PID, so the hub can end what it leaves running once closed. */
  onSpawn?(pid: number): void;
  onPermission(req: PermissionRequest): Promise<PermissionAnswer>;
  /** Before every shell command, asked about or not (Claude Code): why the hub refuses it, or null. */
  refuseCommand?(tool: string, input: Record<string, unknown>, cwd: string): string | null;
  /** The reminders living in the process: all of them when a turn ends (`whole`), or the one just set. */
  onReminders?(reminders: ProgramReminder[], whole: boolean): void;
  /** One of them rings: its text. Where the program does not say so (Claude Code 2.1.355), every prompt it takes. */
  onRing?(prompt: string): void;
  /** Its context was just summed up: what to tell it again, word for word ('' for nothing). Claude Code only: the others have no such step. */
  recall?(): string;
  onElicitation(req: ElicitationRequest, signal: AbortSignal): Promise<ElicitationAnswer>;
}

export interface AgentProcess {
  /** Optional for older adapters; built-in adapters report acknowledged controls before accepting input. */
  readonly capabilities?: ProviderCapabilities;
  readonly policy?: EffectivePolicy;
  /** Iterated once, by the manager; ends when the process ends, throws when it fails. */
  readonly events: AsyncIterable<AgentEvent>;
  /** Answers once the process is ready for prompts. `conversationLost`: the one to resume was gone, a new one started. */
  ready(): Promise<{ models: AgentModel[]; commands: AgentCommand[]; conversationLost?: boolean }>;
  interrupt(): Promise<void>;
  close(): void;
  setModel(model: string): Promise<void>;
  /** `ultracode`: the session's Ultracode choice, which a change of effort must carry along (Claude Code's would drop it). */
  setEffort(effort: Effort, ultracode?: boolean): Promise<void>;
  /** Turns Ultracode on or off in the running process; rejects when the program cannot (or the model, the plan). */
  setUltracode(on: boolean): Promise<void>;
  /**
   * Switches plugins for this session alone (the whole set it should have over the user's settings), then reloads
   * them; the next prompt reaches the program once they are. Absent: the program loads no Claude Code plugin.
   */
  setPlugins?(enabled: Record<string, boolean>): void;
  setMode(mode: Mode): Promise<void>;
  context(): Promise<{ tokens: number; size: number; model: string }>;
  /** Running totals of the conversation so far (a resumed one carries its earlier turns); rejects when unknown. */
  totals(): Promise<Totals>;
  /** The plan limits of the account, null when the program has none to tell. */
  rateLimits(): Promise<RateLimits | null>;
  /**
   * Connects the running process again to one of its MCP servers (just signed in to, or restarted): true once it is,
   * false when it could not, null when the process has no server of that name. Absent: the program cannot.
   */
  reconnectMcp?(name: string): Promise<boolean | null>;
  /**
   * Remote Control: makes the session reachable from claude.ai and the Claude app under `name`, or ends that. Resolves
   * with the session's page once on ('' once off, and for ChatGPT, which has none); rejects with the program's reason
   * (a RemoteRefused, refused.ts, where it can be told). Absent: the program has none.
   */
  remoteControl?(on: boolean, name: string): Promise<string>;
  /** The phones let in one by one, by a code (Codex). Absent: whoever is signed in to the account (Claude Code). */
  readonly phones?: AgentPhones;
}

export interface AgentPhones {
  /** The name this computer has on them. */
  computer(): string;
  list(): Promise<RemotePhone[]>;
  /** A code to type on one more phone, good until `until` (ms). */
  pair(): Promise<{ code: string; until: number }>;
  /** A phone has used that code. */
  paired(code: string): Promise<boolean>;
  /** The phone can no longer come in, until paired again. */
  remove(id: string): Promise<void>;
  /** About to be turned off: a connection still being made is dropped without waiting for its answer. */
  giveUp(): void;
}

/** A message of a stored conversation, as the program kept it. */
export interface HistoryMessage {
  role: 'user' | 'assistant';
  id: string;
  blocks: Block[];
}

/** Some messages of a stored conversation, the oldest first; `next`: where the ones before them end, null when there are none. */
export interface HistoryPage {
  messages: HistoryMessage[];
  next: number | null;
}

/** How to reach the program outside a session: its path and the environment of the account. */
export interface AdapterContext {
  executable: string;
  env: Record<string, string>;
}

/** What a keep-alive cost: the tokens it read from the cache, those it wrote, its reply. */
export interface KeepAliveResult {
  read: number;
  written: number;
  /** Its cost per model, for the cost log. */
  totals: Totals;
}

export interface ProviderAdapter {
  readonly harness: HarnessId;
  start(spec: LaunchSpec): AgentProcess;
  /**
   * Reads the conversation's prompt cache again so that it lives another hour, without adding anything to the
   * conversation (src/shared/keepAlive.ts). `spec` is the session's last launch; its input and callbacks are not used.
   * `signal` ends its process early (the hub quits).
   */
  keepAlive?(spec: LaunchSpec, signal: AbortSignal): Promise<KeepAliveResult>;
  /** The conversation is still stored (can be resumed); an unreadable check says yes rather than lose the link. */
  hasConversation(id: string, cwd: string, ctx: AdapterContext): Promise<boolean>;
  /** The stored conversation, oldest first; throws when it cannot be read. `last`: its last messages are enough, that many at least. */
  history(id: string, cwd: string, ctx: AdapterContext, last?: number): Promise<HistoryMessage[]>;
  /**
   * About `want` messages that come before `before` (a message, a tool call or a page's `next`), compactions included;
   * null when it is not found. Without it, the hub cuts pages out of history().
   */
  older?(id: string, cwd: string, ctx: AdapterContext, before: string | number, want: number): Promise<HistoryPage | null>;
  /** The permission mode the program would start in, before it says (from its own settings). */
  defaultMode(cwd: string): Promise<Mode | null>;
  /** The effort its settings give a model, when the program does not report it; undefined when they cannot be read. */
  inheritedEffort(cwd: string, models: string[]): Promise<Effort | null | undefined>;
  /** A start that failed because the program is not installed. */
  isMissingProgram(failure: string): boolean;
}
