// One run of a prompt-eval scenario: the hub's real instructions and hub tools (built by the real SessionManager on a
// test roster), the real Claude Code through the Agent SDK, and no side effect. Hub tools that act (spawn, message,
// close...) are recorded and answered with a canned reply; Claude Code's own tools that write or run are recorded and
// refused ("not run in the eval"). Bundled by run.mjs against the current tree or another one (--ref).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSdkMcpServer, query, tool, type HookCallback, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { loadConfig, type HubConfig } from '../../src/main/config';
import type { CostLog } from '../../src/main/costLog';
import { setLang } from '../../src/main/i18n';
import type { McpHub } from '../../src/main/mcpHub';
import { clientDataVariant, groupInfo, masterPrompt, scratchSection, setMasterName, setProviderLines, tags, workerPrompt } from '../../src/main/prompts';
import type { HubTool } from '../../src/main/providers/types';
import { SessionManager } from '../../src/main/sessions';
import type { ProviderLine } from '../../src/shared/favorites';
import { SCRATCH_ENV } from '../../src/shared/purge';

export interface PostSpec {
  name: string;
  description: string;
  instructions?: string;
  folder: string;
  model?: string;
}
export interface WorkerSpec {
  name: string;
  mission: string;
  folder: string;
  model?: string;
  userModel?: boolean;
  lastMessage?: string;
  /** Instance of this post. */
  instanceOf?: string;
}
export interface Scenario {
  id: string;
  role: 'master' | 'worker';
  title: string;
  posts?: PostSpec[];
  workers?: WorkerSpec[];
  /** For a worker scenario: the session that runs (one of `workers`). */
  self?: string;
  /** Local repositories list_repos shows (folders of the test workspace). */
  repos?: string[];
  /** Models the user allows for workers (Settings); the app's default when left out. */
  models?: string[];
  /** The user's own rule for the models (Settings); empty = the hub's grid. */
  modelRule?: string;
  /** The other providers the master is told of. */
  providers?: ProviderLine[];
  messages: string[];
  replies?: Record<string, string>;
  model?: string;
  effort?: string;
  maxTurns?: number;
}
export interface Call {
  tool: string;
  input: Record<string, unknown>;
  /** The API message (request) it came in. */
  request: string;
  refused?: boolean;
}
export interface RunResult {
  calls: Call[];
  /** Tool names per API response, in order. */
  requests: string[][];
  text: string;
  costUsd: number;
  turns: number;
  error: string;
  scratch: string;
  /** Tokens of the first request's prompt: the fixed prefix and the first message. */
  prefix: number;
  /** Of the whole run, every request added up. */
  tokens: { in: number; out: number; read: number; write: number };
}

/** Claude Code tools that only read: they run. Every other one is recorded and refused. */
const READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'LS', 'ToolSearch', 'TodoWrite', 'Skill']);
/** Hub tools that only read the hub: their real answer, from the test roster. */
const REAL = new Set(['list_workers', 'topic']);

interface Inner {
  sessions: Map<string, Record<string, unknown>>;
  create(id: string, role: string, name: string, mission: string, cwd: string, model: string, effort: string | null): Record<string, unknown>;
  createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  hubTools(s: unknown, harness?: string, remote?: boolean): HubTool[];
  memoryRules?(s: unknown): string;
  postOf(s: unknown): unknown;
  instanceInfo(s: unknown, post: unknown): unknown;
  groupsLed(s: unknown): unknown[];
  groupOf(s: unknown): unknown;
  prepareScratch(s: unknown): string | null;
  killAll?(): void;
}

const defaultReply = (name: string, input: Record<string, unknown>): string => {
  const who = String(input.name ?? input.worker ?? '').replace(/^hub-/, '');
  if (name === 'spawn_worker') return `Worker hub-${who || 'nouveau'} lancé.`;
  if (name === 'message_worker') return `Message remis à hub-${who}.`;
  if (name === 'close_worker') return `hub-${who} fermé.`;
  if (name === 'message_master') return 'Remis au maître.';
  return 'ok';
};

/** The hub's real session manager on an empty data folder: nothing starts, nothing is saved. */
function testManager(cfg: HubConfig, dir: string): Inner {
  return new SessionManager({
    cfg,
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: { limits: () => undefined, append: () => undefined } as unknown as CostLog,
    capabilities: async () => '',
  } as ConstructorParameters<typeof SessionManager>[0]) as unknown as Inner;
}

/**
 * `dir`: a folder to run in, emptied first. Runs that follow each other in the same one show the model the same paths,
 * so they share the cached prefix instead of each writing its own. `model` and `effort`: the master's, for a sweep.
 * `executable`: a stand-in for Claude Code.
 */
export async function runScenario(sc: Scenario, opts: { lang: 'fr' | 'en'; signal?: AbortSignal; dir?: string; model?: string; effort?: string; executable?: string }): Promise<RunResult> {
  setLang(opts.lang);
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), `hub-eval-${sc.id}-`));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ws = join(dir, 'ws');
  mkdirSync(ws);
  const cfg = loadConfig(dir, opts.lang);
  cfg.workspaces = [ws];
  if (sc.models) cfg.workerModels = sc.models;
  if (sc.modelRule) cfg.modelRule = sc.modelRule;
  const folder = (f: string) => {
    const p = join(ws, f);
    mkdirSync(p, { recursive: true });
    return p;
  };
  const inner = testManager(cfg, dir);
  const result: RunResult = { calls: [], requests: [], text: '', costUsd: 0, turns: 0, error: '', scratch: '', prefix: 0, tokens: { in: 0, out: 0, read: 0, write: 0 } };
  try {
    const signal = opts.signal ?? new AbortController().signal;
    for (const p of sc.posts ?? []) {
      await inner.createRole({ name: p.name, description: p.description, instructions: p.instructions ?? '', folders: [folder(p.folder)], ...(p.model ? { model: p.model } : {}) }, signal);
    }
    const byName = (name: string) => [...inner.sessions.values()].find((s) => s.name === `hub-${name}`);
    for (const w of sc.workers ?? []) {
      const post = w.instanceOf ? cfg.team.find((r) => r.name === w.instanceOf) : undefined;
      const s = inner.create(`w-${w.name}`, 'worker', `hub-${w.name}`, w.mission, folder(w.folder), w.model ?? '', null);
      Object.assign(s, { status: 'idle', started: true, lastMessage: w.lastMessage ?? '', ...(w.userModel ? { userModel: true, fixedModel: w.model ?? '' } : {}), ...(post ? { instanceOf: post.id } : {}) });
    }
    const repos = (sc.repos ?? []).map((r) => `- ${r} · ${folder(r)} · origin https://github.com/example/${r}.git · main`).join('\n');
    const master = inner.create('master', 'master', opts.lang === 'fr' ? 'hub-maitre' : 'hub-master', '', folder('master'), '', null);
    setMasterName(String(master.name));
    const self = sc.role === 'master' ? master : byName(sc.self ?? '');
    if (!self) throw new Error(`no session ${sc.self}`);

    // The instructions the hub appends to Claude Code's own, as at a launch (sessions.ts, launch()).
    let append: string;
    // Set and read in one go: runs share it.
    setProviderLines(sc.providers ?? []);
    if (sc.role === 'master') append = masterPrompt(cfg);
    else {
      const post = inner.postOf(self);
      const instance = post && self.instanceOf ? inner.instanceInfo(self, post) : undefined;
      append = workerPrompt(cfg, (post ?? undefined) as never, instance as never, groupInfo(cfg, inner.groupsLed(self) as never, inner.groupOf(self) as never), clientDataVariant(cfg, ''));
      const scratch = inner.prepareScratch(self);
      if (scratch) {
        result.scratch = scratch;
        append += scratchSection(scratch, SCRATCH_ENV);
      }
    }
    append += inner.memoryRules ? inner.memoryRules(self) : '';

    const defs = inner.hubTools(self, 'claude', false);
    let request = '';
    const record = (name: string, input: Record<string, unknown>, refused = false) => result.calls.push({ tool: name, input, request, ...(refused ? { refused } : {}) });
    const hub = createSdkMcpServer({
      name: 'hub',
      version: 'eval',
      tools: defs.map((d) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        tool(d.name, d.description, d.shape, (async (input: Record<string, unknown>, extra: unknown) => {
          record(`mcp__hub__${d.name}`, input);
          if (REAL.has(d.name)) return d.handler(input as never, extra as never);
          const text = sc.replies?.[d.name] ?? (d.name === 'list_repos' && repos ? repos : defaultReply(d.name, input));
          return { content: [{ type: 'text' as const, text }] };
        }) as any, (d as { alwaysLoad?: boolean }).alwaysLoad ? { alwaysLoad: true } : undefined),
      ),
    });
    const guard: HookCallback = async (input) => {
      const call = input as { tool_name?: string; tool_input?: Record<string, unknown> };
      const name = call.tool_name ?? '';
      if (READ_ONLY.has(name) || name.startsWith('mcp__hub__')) return {};
      record(name, call.tool_input ?? {}, true);
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Eval: this tool call is recorded, not run. Go on as if it had worked.' } };
    };
    const disallowed = sc.role === 'master' ? ['Edit', 'Write', 'NotebookEdit', 'AskUserQuestion', 'SendMessage'] : ['AskUserQuestion', 'Workflow', 'ScheduleWakeup'];

    // The user turns, one at a time: the next once the previous turn ended.
    let next = null as (() => void) | null;
    const prompts = (async function* (): AsyncGenerator<SDKUserMessage> {
      for (const text of sc.messages) {
        yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' };
        await new Promise<void>((resolve) => (next = resolve));
      }
    })();
    const q = query({
      prompt: prompts,
      options: {
        cwd: String(self.cwd),
        model: sc.model ?? (sc.role === 'master' ? (opts.model ?? 'claude-opus-5-6') : 'claude-sonnet-5-6'),
        effort: (sc.effort ?? (sc.role === 'master' ? (opts.effort ?? 'high') : 'medium')) as never,
        systemPrompt: { type: 'preset', preset: 'claude_code', append },
        disallowedTools: disallowed,
        mcpServers: { hub },
        allowedTools: defs.map((d) => `mcp__hub__${d.name}`),
        strictMcpConfig: true,
        maxTurns: sc.maxTurns ?? 10,
        maxBudgetUsd: 1,
        ...(opts.executable ? { pathToClaudeCodeExecutable: opts.executable } : {}),
        // Cheaper writes for runs that follow each other within minutes; the main conversation is on 1 h in production.
        env: { ...(process.env as Record<string, string>), CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', ...(sc.role === 'worker' ? { SLASH_COMMAND_TOOL_CHAR_BUDGET: '8000' } : {}) },
        // Before any permission rule of the user's settings: nothing that writes or runs leaves the eval.
        hooks: { PreToolUse: [{ hooks: [guard] }] },
      },
    });
    for await (const msg of q) {
      if (msg.type === 'assistant') {
        const id = msg.message.id;
        if (id !== request) {
          request = id;
          result.requests.push([]);
          const u = msg.message.usage;
          if (!result.prefix && u) result.prefix = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
        }
        for (const b of msg.message.content) {
          if (b.type === 'tool_use') {
            result.requests[result.requests.length - 1].push(b.name);
            // Claude Code's own tools that ran are not recorded by canUseTool: noted here.
            if (READ_ONLY.has(b.name)) record(b.name, b.input as Record<string, unknown>);
          } else if (b.type === 'text') result.text += `${b.text}\n`;
        }
      } else if (msg.type === 'result') {
        result.costUsd = msg.total_cost_usd; // Of the whole session, not of the turn.
        result.turns += msg.num_turns;
        const used = Object.values(msg.modelUsage ?? {});
        const sum = (of: (u: (typeof used)[number]) => number) => used.reduce((n, u) => n + of(u), 0);
        result.tokens = { in: sum((u) => u.inputTokens), out: sum((u) => u.outputTokens), read: sum((u) => u.cacheReadInputTokens), write: sum((u) => u.cacheCreationInputTokens) };
        if (msg.subtype !== 'success') result.error = msg.subtype;
        const go = next;
        next = null;
        if (go) go();
      }
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    inner.killAll?.();
    rmSync(dir, { recursive: true, force: true });
  }
  return result;
}

/**
 * What the hub gives an ad-hoc worker for a mission in `cwd` (replay.mjs --prompt hub): its instructions, its tools
 * (recorded, answered with a canned reply), the words around the mission, and what it reads again after a summary.
 */
export function hubWorker(cwd: string, mission: string, lang: 'fr' | 'en') {
  setLang(lang);
  const dataDir = mkdtempSync(join(tmpdir(), 'hub-replay-'));
  const cfg = loadConfig(dataDir, lang);
  cfg.workspaces = [cwd];
  const inner = testManager(cfg, dataDir);
  const self = inner.create('w-replay', 'worker', 'hub-replay', mission, cwd, '', null);
  const scratch = inner.prepareScratch(self);
  const append = workerPrompt(cfg, undefined, undefined, groupInfo(cfg, [], null), clientDataVariant(cfg, '')) + (scratch ? scratchSection(scratch, SCRATCH_ENV) : '') + (inner.memoryRules?.(self) ?? '');
  const reports: string[] = [];
  const defs = inner.hubTools(self, 'claude', false);
  const server = createSdkMcpServer({
    name: 'hub',
    version: 'eval',
    tools: defs.map((d) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      tool(d.name, d.description, d.shape, (async (input: Record<string, unknown>) => {
        if (d.name === 'message_master') reports.push(String(input.message ?? ''));
        return { content: [{ type: 'text' as const, text: defaultReply(d.name, input) }] };
      }) as any, (d as { alwaysLoad?: boolean }).alwaysLoad ? { alwaysLoad: true } : undefined),
    ),
  });
  const { recallHook } = adapter as { recallHook?: (recall: () => string) => HookCallback };
  const { recallText } = recall as { recallText?: (orders: object[], lang: string) => string };
  return {
    append,
    server,
    allowedTools: defs.map((d) => `mcp__hub__${d.name}`),
    reports,
    env: scratch ? { [SCRATCH_ENV]: scratch } : {},
    prompt: (text: string, first: boolean) => `${first ? tags(lang).mission('hub-replay') : tags(lang).master}\n${text}`,
    recall: recallHook && recallText ? recallHook(() => recallText([{ ids: ['1'], mission: true, from: 'hub-maitre', text: mission }], lang)) : null,
    close: () => {
      inner.killAll?.();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// The hub's own launch settings, for the static check (S11, static.mjs).
import * as adapter from '../../src/main/providers/claude/adapter';
export const launchSettings = adapter.launchSettings;
export const fullWindow = (adapter as unknown as { fullWindow?: (model: string) => string }).fullWindow;
export const workerWindow = (adapter as { WORKER_WINDOW?: number }).WORKER_WINDOW;
import * as recall from '../../src/shared/recall';
import * as team from '../../src/shared/team';
export const renewal = team as unknown as { FRESH_START_PCT?: number; STALE_CACHE_MS?: number };
