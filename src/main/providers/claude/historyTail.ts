import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { getSessionMessages, type SessionMessage, type SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { projectDirName, projectsRoot } from '../../subagentTail';

// The last messages of a long conversation, without reading its whole transcript: a conversation kept for weeks weighs
// hundreds of megabytes, which the SDK parses entirely (seconds, and a gigabyte of memory) to give its last page.

const FIRST = 8 * 1024 * 1024;
const GROW = 4;
const SESSION_ID = /^[A-Za-z0-9-]+$/;

const sizeOf = (path: string) => stat(path).then((s) => (s.isFile() ? s.size : 0), () => 0);

/** The file of a conversation, null when none or several are found. */
export async function transcriptOf(id: string, cwd: string, root: string): Promise<{ path: string; size: number } | null> {
  const direct = join(root, projectDirName(cwd), `${id}.jsonl`);
  const size = await sizeOf(direct);
  if (size > 0) return { path: direct, size };
  // The folder name of a long or odd path differs, and a conversation may have been resumed elsewhere.
  const found: { path: string; size: number }[] = [];
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const path = join(root, e.name, `${id}.jsonl`);
    const size = await sizeOf(path);
    if (size > 0) found.push({ path, size });
  }
  return found.length === 1 ? found[0] : null; // Several: the SDK knows which one.
}

/** The entries whole in the last `length` bytes of the file. */
async function lastEntries(path: string, size: number, length: number): Promise<SessionStoreEntry[]> {
  const buffer = Buffer.allocUnsafe(length);
  const file = await open(path, 'r');
  let read = 0;
  try {
    while (read < length) {
      const { bytesRead } = await file.read(buffer, read, length - read, size - length + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
  } finally {
    await file.close();
  }
  const entries: SessionStoreEntry[] = [];
  // From the first line break: the line cut by the start of the reading is not one.
  for (let at = buffer.indexOf(10) + 1; at > 0 && at < read; ) {
    const end = buffer.indexOf(10, at);
    const stop = end < 0 || end > read ? read : end;
    try {
      entries.push(JSON.parse(buffer.toString('utf8', at, stop)) as SessionStoreEntry);
    } catch {
      // A line being written.
    }
    at = stop + 1;
  }
  return entries;
}

/** The chain of messages starts here: nothing before its first one (a new conversation, or the last compaction). */
function reachesStart(entries: SessionStoreEntry[], first: string | undefined): boolean {
  if (!first) return false;
  const parents = new Map(entries.flatMap((e) => (e.uuid ? [[e.uuid, e.parentUuid] as const] : [])));
  // A compaction keeps the latest messages it follows: they stand before its mark in the file.
  const compaction = entries.filter((e) => e.type === 'system' && e.subtype === 'compact_boundary').at(-1);
  const kept = (compaction?.compactMetadata as { preservedSegment?: { headUuid?: unknown } } | undefined)?.preservedSegment?.headUuid;
  if (typeof kept === 'string' && !parents.has(kept)) return false;
  let at: unknown = first;
  for (let n = parents.size; n >= 0 && typeof at === 'string' && parents.has(at); n--) at = parents.get(at);
  return at === null;
}

/**
 * At least the last `want` messages of a conversation, the oldest first, or all of them when it holds fewer. Null when
 * its transcript is small or not found: the SDK reads it. The SDK chains the messages here too (a rewound branch, a
 * parallel one stay out): given the end of the file only, its chain stops where a parent is missing.
 */
export async function lastMessages(id: string, cwd: string, want: number, root = projectsRoot(), first = FIRST): Promise<SessionMessage[] | null> {
  if (!SESSION_ID.test(id)) return null;
  const file = await transcriptOf(id, cwd, root);
  if (!file) return null;
  for (let length = first; length < file.size; length *= GROW) {
    const entries = await lastEntries(file.path, file.size, length);
    const messages = await getSessionMessages(id, { dir: cwd, sessionStore: { append: async () => undefined, load: async () => entries } });
    if (messages.length >= want || reachesStart(entries, messages[0]?.uuid)) return messages;
  }
  return null;
}
