import { open, type FileHandle } from 'node:fs/promises';
import { projectsRoot } from '../../subagentTail';
import { blocksOf } from '../blocks';
import type { HistoryPage } from '../types';
import { transcriptOf } from './historyTail';

// What came before the messages on screen, page by page from the end of the transcript. The SDK gives one chain of
// messages, which stops at the last compaction: a conversation kept for days has dozens. The file has them all.

const STEP = 4 * 1024 * 1024;
/** Lines that hold no message, told by their first bytes: some weigh megabytes, not worth parsing. */
const OTHER = /^\{"type":"(?!user"|assistant"|attachment")/;

interface Entry {
  type?: string;
  uuid?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { role?: string; model?: string; content?: unknown };
  attachment?: { type?: string; prompt?: unknown; source_uuid?: string };
}

type Message = HistoryPage['messages'][number];

/** The message a line of the transcript holds, null for anything else (a subagent's, Claude Code's own notes). */
export function messageOf(entry: Entry): Message | null {
  if (!entry.uuid || entry.isSidechain || entry.isCompactSummary) return null;
  // Sent while a turn was under way: the model got it between two steps. Under the id the SDK gives it.
  if (entry.type === 'attachment') {
    const { type, prompt, source_uuid } = entry.attachment ?? {};
    return type === 'queued_command' ? { role: 'user', id: source_uuid ?? entry.uuid, blocks: blocksOf({ content: prompt }) } : null;
  }
  if ((entry.type !== 'user' && entry.type !== 'assistant') || (entry.isMeta && entry.origin?.kind !== 'peer')) return null;
  // An API error stored as a reply, in Claude Code's own words.
  const synthetic = entry.message?.model === '<synthetic>';
  return { role: entry.type, id: entry.uuid, blocks: blocksOf(entry.message).filter((b) => !synthetic || b.type !== 'text') };
}

/** Someone wrote it: a turn, or what is filed with it, starts there. */
const opens = (m: Message) => m.role === 'user' && m.blocks.some((b) => b.type !== 'tool_result');

async function bytes(file: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(to - from);
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await file.read(buffer, read, buffer.length - read, from + read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return buffer.subarray(0, read);
}

/** The lines that end before `end`, the last first, with where each starts; read by steps, so the hub stays free. */
async function* linesBefore(file: FileHandle, end: number, step: number): AsyncGenerator<{ at: number; line: Buffer }> {
  let length = step;
  while (end > 0) {
    const from = Math.max(0, end - length);
    const buffer = await bytes(file, from, end);
    // The line cut by the start of the reading waits for the next one.
    const first = from === 0 ? 0 : buffer.indexOf(10) + 1;
    if (from > 0 && (first === 0 || first >= buffer.length)) {
      length *= 2;
      continue;
    }
    for (let stop = buffer.length; stop > first; ) {
      const start = Math.max(first, buffer.lastIndexOf(10, stop - 2) + 1);
      yield { at: from + start, line: buffer.subarray(start, stop) };
      stop = start;
    }
    end = from + first;
    length = step;
  }
}

function entryOf(line: Buffer): Entry | null {
  if (OTHER.test(line.toString('latin1', 0, 32))) return null;
  try {
    return JSON.parse(line.toString('utf8')) as Entry;
  } catch {
    return null; // A line being written.
  }
}

/** Where the message or the tool call `id` is written; -1 when it is not. */
async function find(file: FileHandle, size: number, id: string, step: number): Promise<number> {
  const needle = Buffer.from(`"${id}"`);
  for await (const { at, line } of linesBefore(file, size, step)) {
    if (!line.includes(needle)) continue;
    const entry = entryOf(line);
    const message = entry && messageOf(entry);
    if (entry?.uuid === id || message?.id === id || message?.blocks.some((b) => b.type === 'tool_use' && b.id === id)) return at;
  }
  return -1;
}

/**
 * About `want` messages written before `before` (a message, a tool call, or the `next` of the page after this one), the
 * oldest first, from the start of a turn. Null when the conversation or `before` is not found.
 */
export async function pageBefore(id: string, cwd: string, before: string | number, want: number, root = projectsRoot(), step = STEP): Promise<HistoryPage | null> {
  const transcript = await transcriptOf(id, cwd, root);
  if (!transcript) return null;
  const file = await open(transcript.path, 'r');
  try {
    const end = typeof before === 'number' ? Math.min(before, transcript.size) : await find(file, transcript.size, before, step);
    if (end < 0) return null;
    const messages: Message[] = [];
    // Results whose tool call is further back: never cut between them.
    const calls = new Set<string>();
    let next = 0;
    for await (const { at, line } of linesBefore(file, end, step)) {
      const message = messageOf(entryOf(line) ?? {});
      if (!message) continue;
      messages.push(message);
      for (const b of message.blocks) {
        if (b.type === 'tool_result') calls.add(String(b.tool_use_id));
        if (b.type === 'tool_use') calls.delete(String(b.id));
      }
      // A turn longer than several pages is cut where it is.
      if ((messages.length >= want && opens(message)) || (messages.length >= want * 4 && calls.size === 0) || messages.length >= want * 8) {
        next = at;
        break;
      }
    }
    return { messages: messages.reverse(), next: next || null };
  } finally {
    await file.close();
  }
}
