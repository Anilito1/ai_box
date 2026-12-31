// Reads a Claude Code transcript line by line (the conversations and the sub-agents'), for the other providers that
// run through it too.

import type { Category } from '../../shared/tokens';
import { newThread, Thread, type Part, type RequestUsage, type Sink, type ThreadState } from './engine';
import { imageTokens, jsonTokens, labelOf, mcpCategory, serversIn, textTokens, toolOf } from './parts';
import type { Price } from './prices';

/** A conversation's running totals per model, as Claude Code records them: they count its own model calls too. */
export type ModelTotals = Record<string, { input: number; output: number; read: number; write: number; searches: number }>;

export interface LogEvents {
  /** 'mine': already counted in this journal; 'copy': counted in another (a copied history). */
  claim(key: string): 'new' | 'mine' | 'copy';
  /** `start`: when the process that keeps the totals began. */
  totals(at: number, start: number, models: ModelTotals): void;
  /** What explains a model call the journal does not list: a web search, a page read, a summary. */
  cause(at: number, kind: 'websearch' | 'webfetch' | 'compaction', tokens: number): void;
  name(name: string): void;
  /** The folder the conversation runs in, its last name only. */
  folder(name: string): void;
}

export interface ClaudeState {
  thread: ThreadState;
  /** Sub-agent lines written into the conversation's own journal (older versions). */
  side: ThreadState | null;
  /** Call id → [category, tool, label]. */
  calls: Record<string, [Category, string, string]>;
  /** Tool name → characters of its recorded definition. */
  tools: Record<string, number>;
  lastAt: number;
  folder: string;
}

export const newClaudeState = (): ClaudeState => ({ thread: newThread(), side: null, calls: {}, tools: {}, lastAt: 0, folder: '' });

/** Lines that hold nothing to count: skipped without being parsed (the recorded requests are copies of the rest). */
const SKIPPED = ['{"type":"api-request-blob"', '{"type":"api-request",', '{"type":"call-started"', '{"type":"queue-operation"', '{"type":"last-prompt"', '{"type":"session-owner"', '{"type":"api-request-route"', '{"type":"atis-latch"', '{"type":"mode"', '{"type":"pr-link"', '{"type":"tools-used"', '{"type":"file-history'];

/** Calls a long conversation keeps the names of, for the results that answer them. */
const CALLS_KEPT = 300;

type Block = Record<string, unknown> & { type: string };
type Line = Record<string, any>;

export interface Claude {
  state: ClaudeState;
  line(text: string): void;
  /** The journal is at rest: the request in progress is complete. */
  close(): void;
}

export function claudeReader(state: ClaudeState, sink: Sink, events: LogEvents, price: (model: string, prompt: number, at: number) => Price | null, isSub: boolean): Claude {
  const main = new Thread(state.thread, sink, price);
  let side: Thread | null = state.side ? new Thread(state.side, sink, price) : null;

  let kept = Object.keys(state.calls).length;
  const nameCall = (id: string, call: [Category, string, string]) => {
    state.calls[id] = call;
    if (++kept <= CALLS_KEPT * 2) return;
    const ids = Object.keys(state.calls);
    for (const old of ids.slice(0, ids.length - CALLS_KEPT)) delete state.calls[old];
    kept = CALLS_KEPT;
  };

  function shape(recorded: Line): Part[] {
    const system = (recorded.system ?? []).reduce((n: number, b: Line) => n + (typeof b.text === 'string' ? b.text.length : 0), 0);
    const parts: Part[] = [{ cat: 'system', detail: 'prompt', label: '', est: textTokens(system) }];
    const by = new Map<string, Part>();
    for (const tool of recorded.tools ?? []) {
      const size = JSON.stringify(tool).length;
      state.tools[tool.name] = size;
      if (tool.defer_loading) continue;
      const mcp = /^mcp__(.+?)__/.exec(tool.name);
      const cat: Category = mcp ? mcpCategory(mcp[1]) : 'system';
      const detail = mcp ? 'definitions' : 'tools';
      const part = by.get(`${cat}:${detail}`) ?? { cat, detail, label: '', est: 0 };
      part.est += jsonTokens(size);
      by.set(`${cat}:${detail}`, part);
    }
    return [...parts, ...by.values()].filter((p) => p.est > 0);
  }

  function attachment(o: Line, thread: Thread): void {
    const a = o.attachment ?? {};
    const type: string = a.type ?? '';
    const rendered: unknown = o.rendered;
    const chars = Array.isArray(rendered) ? rendered.reduce((n: number, r: Line) => n + JSON.stringify(r.content ?? r).length, 0) : typeof rendered === 'string' ? rendered.length : 0;
    // What was sent to the model is kept as rendered; older journals render nothing for these, which are sent too.
    const unrendered = /^(instructions|skill_listing|file|edited_text_file|queued_command|hook_additional_context|mcp_instructions_delta|deferred_tools_delta|agent_listing_delta|todo_reminder|task_reminder)$/;
    const est = textTokens(chars || (rendered === undefined && unrendered.test(type) ? JSON.stringify(a).length : 0));
    if (!est) return;
    const part = (cat: Category, detail: string, tokens = est, label = '') => thread.input({ cat, detail, label, est: tokens });

    if (type === 'mcp_instructions_delta' || type === 'deferred_tools_delta') {
      // Lines naming each server or tool: each server takes its own share, the rest is the fixed prompt's.
      const servers: string[] = type === 'mcp_instructions_delta' ? (a.addedNames ?? []).map(String) : serversIn(a.addedNames);
      const sizes = new Map<string, number>();
      const lines: unknown[] = (type === 'mcp_instructions_delta' ? a.addedBlocks : a.addedLines) ?? [];
      servers.forEach((server, i) => sizes.set(server, (sizes.get(server) ?? 0) + String(lines[i] ?? '').length + 1));
      const all = [...sizes.values()].reduce((s, n) => s + n, 0);
      if (!all) return part('system', 'listing');
      for (const [server, size] of sizes) part(server ? mcpCategory(server) : 'system', type === 'mcp_instructions_delta' ? 'instructions' : 'listing', (est * size) / all);
      return;
    }
    if (type === 'instructions') return part('system', 'instructions');
    if (type === 'skill_listing') return part('system', 'skills');
    if (type === 'agent_listing_delta') return part('system', 'listing');
    if (type === 'invoked_skills') return part('tools', 'Skill');
    if (type.startsWith('hook')) return part('system', 'hooks');
    if (type === 'queued_command') return part('user', 'message', est, String(JSON.stringify(a.prompt ?? '').length - 2));
    if (type === 'file' || type === 'selected_lines_in_ide' || type === 'pdf_reference') return part('user', 'file', est, a.filename ? labelOf('Read', { file_path: a.filename }) : '');
    if (type === 'compact_file_reference') return part('compaction', 'files', est, a.filename ? labelOf('Read', { file_path: a.filename }) : '');
    if (type === 'edited_text_file') return part('files', 'changed', est, a.filename ? labelOf('Read', { file_path: a.filename }) : '');
    part('system', 'reminders');
  }

  function toolResult(block: Block, thread: Thread): void {
    const id = String(block.tool_use_id ?? '');
    const [cat, tool, label] = state.calls[id] ?? (['tools', 'result', ''] as [Category, string, string]);
    const content = block.content;
    let est = 0;
    let pictures = 0;
    if (typeof content === 'string') est = textTokens(content.length);
    for (const c of Array.isArray(content) ? (content as Line[]) : []) {
      if (c.type === 'text') est += textTokens(String(c.text ?? '').length);
      else if (c.type === 'image') pictures += imageTokens(c.source?.data);
      else if (c.type === 'document') est += textTokens(JSON.stringify(c.source ?? '').length / 8);
      else if (c.type === 'tool_reference') {
        // A definition loaded on demand: it weighs for its server from here on.
        const name = String(c.tool_name ?? '');
        const of = toolOf(name);
        thread.input({ cat: of.cat.startsWith('mcp:') || of.cat === 'chrome' ? of.cat : 'system', detail: 'definitions', label: of.detail, est: jsonTokens(state.tools[name] ?? 1200) });
      }
    }
    if (pictures) thread.input({ cat, detail: cat === 'chrome' || /screenshot|computer|browser/i.test(tool) ? 'screenshot' : `${tool} (image)`, label, est: pictures, action: id });
    if (est || !pictures) thread.input({ cat, detail: tool, label, est, action: id });
  }

  function user(o: Line, thread: Thread): void {
    const content = o.message?.content;
    const source = o.sourceToolUseID ? state.calls[String(o.sourceToolUseID)] : undefined;
    const meta = (est: number, chars: number) => {
      if (o.isCompactSummary) return thread.input({ cat: 'compaction', detail: 'summary', label: '', est });
      if (source) return thread.input({ cat: source[0], detail: source[1], label: source[2], est, action: String(o.sourceToolUseID) });
      thread.input(o.isMeta ? { cat: 'system', detail: 'reminders', label: '', est } : { cat: 'user', detail: 'message', label: String(chars), est });
    };
    if (typeof content === 'string') return meta(textTokens(content.length), content.length);
    for (const b of (Array.isArray(content) ? content : []) as Block[]) {
      if (b.type === 'tool_result') toolResult(b, thread);
      else if (b.type === 'text') meta(textTokens(String(b.text ?? '').length), String(b.text ?? '').length);
      else if (b.type === 'image') thread.input({ cat: 'user', detail: 'image', label: '', est: imageTokens((b.source as Line)?.data) });
      else thread.input({ cat: 'user', detail: 'file', label: '', est: textTokens(JSON.stringify(b).length / 4) });
    }
  }

  function assistant(o: Line, thread: Thread, at: number): void {
    const m = o.message;
    const u = m?.usage;
    if (!u || m.model === '<synthetic>') return;
    const key = `${m.id}|${o.requestId ?? ''}`;
    // The lines of one answer repeat its usage; the last one has the final output.
    let counted = true;
    if (thread.state.open?.key !== key && !thread.reopen(key)) {
      const claim = events.claim(key);
      if (claim === 'mine') return;
      counted = claim === 'new';
    }
    const usage: RequestUsage = {
      input: u.input_tokens ?? 0,
      write5m: u.cache_creation?.ephemeral_5m_input_tokens ?? 0,
      write1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      read: u.cache_read_input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      thinking: u.output_tokens_details?.thinking_tokens || undefined,
    };
    // A total without its split by lifetime counts as the short one.
    usage.write5m += Math.max(0, (u.cache_creation_input_tokens ?? 0) - usage.write5m - usage.write1h);
    thread.request({ key, at, model: String(m.model), usage, counted });

    for (const b of (Array.isArray(m.content) ? m.content : []) as Block[]) {
      if (b.type === 'text') thread.block(key, { cat: 'answer', detail: 'text', label: '', est: textTokens(String(b.text ?? '').length), kind: 'text' });
      else if (b.type === 'thinking' || b.type === 'redacted_thinking') thread.block(key, { cat: 'answer', detail: 'thinking', label: '', est: textTokens(String(b.thinking ?? b.data ?? '').length), kind: 'thinking' });
      else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
        const name = String(b.name ?? '');
        const of = toolOf(name);
        const label = labelOf(name, b.input);
        const id = String(b.id);
        nameCall(id, [of.cat, of.detail, label]);
        if ((of.cat === 'websearch' || of.cat === 'webfetch') && thread.state.open?.counted) events.cause(at, of.cat, 0);
        thread.block(key, { cat: of.cat, detail: of.detail, label, est: jsonTokens(JSON.stringify(b.input ?? {}).length), action: id, kind: 'call' });
      }
    }
  }

  return {
    state,
    line(text) {
      if (SKIPPED.some((s) => text.startsWith(s))) return;
      let o: Line;
      try {
        o = JSON.parse(text);
      } catch {
        return;
      }
      if (!o || typeof o !== 'object') return;
      const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) || state.lastAt : state.lastAt;
      state.lastAt = at;
      if (!state.folder && typeof o.cwd === 'string') events.folder((state.folder = o.cwd.split(/[\\/]/).filter(Boolean).pop() ?? ''));
      if (o.type === 'agent-name' || o.type === 'custom-title') return o.agentName || o.customTitle ? events.name(String(o.agentName ?? o.customTitle)) : undefined;
      if (o.type === 'cost-state') {
        const models: ModelTotals = {};
        for (const [model, v] of Object.entries<Line>(o.modelUsage ?? {}))
          models[model] = { input: v.inputTokens ?? 0, output: v.outputTokens ?? 0, read: v.cacheReadInputTokens ?? 0, write: v.cacheCreationInputTokens ?? 0, searches: v.webSearchRequests ?? 0 };
        return events.totals(at, Number(o.startTime) || 0, models);
      }
      let thread = main;
      // Older journals hold their sub-agents: their totals count, their actions would overwrite the conversation's.
      if (o.isSidechain && !isSub) thread = side ??= new Thread((state.side ??= newThread()), { bucket: sink.bucket, segment: () => {}, end: () => {}, request: () => {} }, price);
      if (o.type === 'api-request-shape') return thread.shape(shape(o.shape ?? {}));
      if (o.type === 'assistant') return assistant(o, thread, at);
      if (o.type === 'user') return user(o, thread);
      if (o.type === 'attachment') return attachment(o, thread);
      if (o.type === 'system' && o.subtype === 'compact_boundary') {
        events.cause(at, 'compaction', Number(o.compactMetadata?.preTokens) || 0);
        thread.compacted();
      }
    },
    close() {
      main.close();
      side?.close();
    },
  };
}
