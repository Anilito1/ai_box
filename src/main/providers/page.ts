import type { HistoryMessage, HistoryPage } from './types';

/** The page of a whole history that ends before `before`: a message, a tool call, or how many messages come first. */
export function pageOf(messages: HistoryMessage[], before: string | number, want: number): HistoryPage | null {
  const end = typeof before === 'number' ? before : messages.findIndex((m) => m.id === before || m.blocks.some((b) => b.type === 'tool_use' && b.id === before));
  if (end < 0) return null;
  const from = Math.max(0, end - want);
  return { messages: messages.slice(from, end), next: from || null };
}
