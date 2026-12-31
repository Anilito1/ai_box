// Reads a Codex rollout line by line. Codex records each answer's usage after what the model wrote, and runs most tools
// from inside one call ('exec') whose events say what it did: the call takes its category from them.
// What its rollouts do not hold: the tool definitions (part of the fixed prompt), and a split of its own side calls.

import type { Category } from '../../shared/tokens';
import { newThread, Thread, type OutBlock, type Part, type Sink, type ThreadState } from './engine';
import type { LogEvents } from './claudeLog';
import { imageTokens, jsonTokens, mcpCategory, programOf, textTokens, toolOf } from './parts';
import type { Price } from './prices';

export interface CodexState {
  thread: ThreadState;
  model: string;
  /** What the model wrote since the last usage record. */
  out: OutBlock[];
  /** Calls waiting for their output: id → [category, tool, label]. */
  calls: Record<string, [Category, string, string]>;
  /** The call whose events are arriving, and what they returned. */
  call: string;
  parts: Part[];
  /** The rollout has per-answer records: the running counts are not read too. */
  records: boolean;
  total: number;
  lastAt: number;
}

export const newCodexState = (): CodexState => ({ thread: newThread(), model: '', out: [], calls: {}, call: '', parts: [], records: false, total: 0, lastAt: 0 });

type Line = Record<string, any>;

const length = (v: unknown): number => (typeof v === 'string' ? v.length : v === undefined || v === null ? 0 : JSON.stringify(v).length);

/** Commands that only read are file reads; anything else is a command. */
function ofCommand(item: Line): [Category, string, string] {
  const parsed: Line[] = Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [];
  const reads = parsed.length > 0 && parsed.every((p) => ['read', 'list_files', 'search'].includes(p.type));
  const command = parsed[0]?.cmd ?? item.command;
  return reads ? ['files', 'read', String(parsed[0]?.name ?? '').slice(0, 48)] : ['commands', 'exec', programOf(command)];
}

export function codexReader(state: CodexState, sink: Sink, events: LogEvents, price: (model: string, prompt: number, at: number) => Price | null): { line(text: string): void; close(): void } {
  const thread = new Thread(state.thread, sink, price);

  function answer(key: string, at: number, usage: Line): void {
    const claim = events.claim(key);
    if (claim !== 'mine') {
      const cached = usage.cached_input_tokens ?? 0;
      const written = usage.cache_write_input_tokens ?? 0;
      thread.request({
        key,
        at,
        model: state.model || 'gpt-unknown',
        counted: claim === 'new',
        usage: { input: Math.max(0, (usage.input_tokens ?? 0) - cached - written), write5m: written, write1h: 0, read: cached, output: usage.output_tokens ?? 0, thinking: usage.reasoning_output_tokens || undefined },
      });
      for (const block of state.out) thread.block(key, block);
    }
    state.out = [];
  }

  function call(p: Line): void {
    const id = String(p.call_id ?? p.id);
    const name = String(p.name ?? p.type);
    let input: Line = {};
    try {
      input = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : {};
    } catch {
      // A free-form argument: its size still counts.
    }
    const of = toolOf(p.namespace?.startsWith('mcp__') ? `${p.namespace}__${name}`.replace('____', '__') : name);
    const label = of.cat === 'commands' ? programOf(input.command ?? input.cmd) : '';
    state.calls[id] = [of.cat, of.detail, label];
    state.call = id;
    state.parts = [];
    state.out.push({ cat: of.cat, detail: of.detail, label, est: jsonTokens(length(p.input ?? p.arguments)), action: id, kind: 'call' });
  }

  /** What a tool run by the call did: its category, and its share of the call's output. */
  function ran(item: Line): void {
    let of: [Category, string, string] | null = null;
    let est = 0;
    if (item.type === 'CommandExecution') {
      of = ofCommand(item);
      est = textTokens(length(item.aggregated_output));
    } else if (item.type === 'McpToolCall') {
      of = [mcpCategory(String(item.server)), String(item.tool), ''];
      est = textTokens(length(item.result));
    } else if (item.type === 'FileChange') {
      of = ['edits', 'apply_patch', String(Object.keys(item.changes ?? {})[0] ?? '').split(/[\\/]/).pop()!.slice(0, 48)];
      est = textTokens(length(item.stdout) + length(item.stderr));
    } else if (item.type === 'Extension' && /web\./.test(String(item.kind))) {
      of = ['websearch', 'web_search', ''];
      est = textTokens(length(item.results));
    } else if (item.type === 'ImageView') {
      of = ['files', 'image', String(item.path ?? '').split(/[\\/]/).pop()!.slice(0, 48)];
      est = 1500;
    }
    if (!of) return;
    state.parts.push({ cat: of[0], detail: of[1], label: of[2], est, action: state.call });
    // The call is what it ran; a command only when it ran nothing more telling.
    const block = [...state.out, ...(state.thread.open?.blocks ?? [])].find((b) => b.action === state.call);
    if (block && (block.cat === 'commands' || block.cat === 'tools')) Object.assign(block, { cat: of[0], detail: of[1], label: of[2] });
    if (state.calls[state.call]?.[0] === 'commands') state.calls[state.call] = of;
  }

  function result(p: Line): void {
    const id = String(p.call_id);
    const [cat, detail, label] = state.calls[id] ?? (['tools', 'result', ''] as [Category, string, string]);
    delete state.calls[id];
    let est = 0;
    let pictures = 0;
    for (const c of Array.isArray(p.output) ? (p.output as Line[]) : []) {
      if (c.type === 'input_image') pictures += imageTokens(String(c.image_url ?? '').split(',')[1]);
      else est += textTokens(length(c.text));
    }
    if (typeof p.output === 'string') est = textTokens(p.output.length);
    if (pictures) thread.input({ cat, detail: 'screenshot', label, est: pictures, action: id });
    const parts = id === state.call ? state.parts : [];
    const inner = parts.reduce((s, x) => s + x.est, 0);
    // The output's size is the call's; what ran inside only says how to split it.
    if (inner > 0) for (const part of parts) thread.input({ ...part, est: (est * part.est) / inner });
    else if (est) thread.input({ cat, detail, label, est, action: id });
    if (id === state.call) state.parts = [];
  }

  function message(p: Line): void {
    const text = (Array.isArray(p.content) ? p.content : []).map((c: Line) => String(c.text ?? '')).join('');
    if (p.role === 'assistant') return void state.out.push({ cat: 'answer', detail: 'text', label: '', est: textTokens(text.length), kind: 'text' });
    const injected = p.role !== 'user' || /^\s*(<|# AGENTS\.md)/.test(text);
    for (const c of (Array.isArray(p.content) ? p.content : []) as Line[])
      if (c.type === 'input_image') thread.input({ cat: 'user', detail: 'image', label: '', est: imageTokens(String(c.image_url ?? '').split(',')[1]) });
    if (text) thread.input({ cat: injected ? 'system' : 'user', detail: injected ? 'instructions' : 'message', label: injected ? '' : String(text.length), est: textTokens(text.length) });
  }

  return {
    line(raw) {
      let o: Line;
      try {
        o = JSON.parse(raw);
      } catch {
        return;
      }
      const p: Line = o?.payload ?? {};
      const at = Date.parse(o?.timestamp) || state.lastAt;
      state.lastAt = at;
      if (o.type === 'session_meta') return p.cwd ? events.folder(String(p.cwd).split(/[\\/]/).pop()!) : undefined;
      if (o.type === 'turn_context') return void (state.model = String(p.model ?? state.model));
      if (o.type === 'token_usage_record' && p.usage) {
        state.records = true;
        return answer(String(p.response_id ?? `${p.session_id}:${p.thread_token_usage?.total_tokens}`), at, p.usage);
      }
      if (o.type === 'compacted') {
        events.cause(at, 'compaction', 0);
        thread.compacted();
        state.out = [];
        return thread.input({ cat: 'compaction', detail: 'summary', label: '', est: textTokens(length(p.replacement_history ?? p.message)) });
      }
      if (p.type === 'token_count' && p.info?.last_token_usage && !state.records) {
        const total = p.info.total_token_usage?.total_tokens ?? 0;
        // The same counts are sent again with each change of the limits.
        if (total !== state.total) answer(`codex:${total}:${at}`, at, p.info.last_token_usage);
        state.total = total;
        return;
      }
      if (p.type === 'item_completed') return ran(p.item ?? {});
      if (o.type !== 'response_item') return;
      if (p.type === 'message') return message(p);
      if (p.type === 'reasoning') return void state.out.push({ cat: 'answer', detail: 'thinking', label: '', est: textTokens(length(p.summary)), kind: 'thinking' });
      if (p.type === 'function_call' || p.type === 'custom_tool_call') return call(p);
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') return result(p);
    },
    close: () => thread.close(),
  };
}
