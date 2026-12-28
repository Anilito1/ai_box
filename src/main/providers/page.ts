import type { ChatItem } from '../../shared/types';
import type { HistoryMessage, HistoryPage } from './types';

/** The page of a whole history that ends before `before`: a message, a tool call, or how many messages come first. */
export function pageOf(messages: HistoryMessage[], before: string | number, want: number): HistoryPage | null {
  const end = typeof before === 'number' ? Math.min(before, messages.length) : messages.findIndex((m) => m.id === before || m.blocks.some((b) => b.type === 'tool_use' && b.id === before));
  if (end < 0) return null;
  const from = Math.max(0, end - want);
  return { messages: messages.slice(from, end), next: from || null };
}

/** Tool calls side by side get their results within this many messages. */
const NEAR = 50;

/** How many messages of a list cut from a longer one go with what was left out: results of tool calls that are not in it. */
export function unanswered(messages: HistoryMessage[]): number {
  let from = 0;
  let calls = new Set<string>();
  messages.slice(0, NEAR).forEach(({ blocks }, i) => {
    if (blocks.some((b) => b.type === 'tool_result' && !calls.has(String(b.tool_use_id)))) {
      from = i + 1;
      calls = new Set();
    }
    for (const b of blocks) if (b.type === 'tool_use') calls.add(String(b.id));
  });
  return from;
}

/** A message sent while the model writes is shown at once, and recorded after what it was writing. */
const WRITING = 5;

/** Where to cut a conversation that is too long, `min` items gone at least: at a tool call, no message of anyone just before it. -1: nowhere yet. */
export function trimAt(items: ChatItem[], min: number): number {
  return items.findIndex((item, i) => i >= min && item.kind === 'tool' && items[i - 1].kind !== 'tool' && !items.slice(i - WRITING, i).some((x) => x.kind === 'user' || x.kind === 'peer'));
}
