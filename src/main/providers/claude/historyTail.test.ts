import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { projectDirName } from '../../subagentTail';
import { lastMessages } from './historyTail';

type Entry = Record<string, unknown> & { uuid: string };
const FIRST = 20_000;

/** A transcript as Claude Code writes it, in a config folder of its own. */
async function transcript(run: (o: { id: string; cwd: string; say: (n: number, parent?: string | null) => Entry[]; write: (entries: Entry[]) => void; tail: (want: number) => ReturnType<typeof lastMessages>; whole: () => ReturnType<typeof getSessionMessages> }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-history-'));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  const cwd = join(dir, 'work');
  const id = randomUUID();
  mkdirSync(cwd);
  const folder = join(dir, 'projects', projectDirName(cwd));
  mkdirSync(folder, { recursive: true });
  let at = Date.UTC(2026, 0, 1);
  const say = (n: number, parent: string | null = null): Entry[] => {
    const out: Entry[] = [];
    for (let i = 0; i < n; i++) {
      const user = i % 2 === 0;
      const uuid = randomUUID();
      const content = `message ${i} é ${'x'.repeat(60)}`;
      out.push({ parentUuid: out.at(-1)?.uuid ?? parent, isSidechain: false, type: user ? 'user' : 'assistant', message: user ? { role: 'user', content } : { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: content }] }, uuid, timestamp: new Date((at += 1000)).toISOString(), sessionId: id, cwd, version: '2.0.0', userType: 'external' });
    }
    return out;
  };
  try {
    await run({
      id, cwd, say,
      write: (entries) => writeFileSync(join(folder, `${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join('')),
      tail: (want) => lastMessages(id, cwd, want, undefined, FIRST),
      whole: () => getSessionMessages(id, { dir: cwd }),
    });
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  }
}
const ids = (messages: { uuid: string }[] | null) => (messages ?? []).map((m) => m.uuid);

test('the last messages of a long conversation are those the whole transcript gives, from its end alone', () =>
  transcript(async ({ say, write, tail, whole }) => {
    write(say(3000));
    const all = await whole();
    assert.equal(all.length, 3000);
    const some = await tail(30);
    assert.ok(some && some.length >= 30 && some.length < 100, `${some?.length} read`);
    assert.deepEqual(ids(some), ids(all).slice(-some.length));
    // More than the first reading holds: a larger one.
    const more = await tail(400);
    assert.ok(more && more.length >= 400 && more.length < 3000);
    assert.deepEqual(ids(more), ids(all).slice(-more.length));
  }));

test('after a compaction the conversation starts at its mark: no need to look further back', () =>
  transcript(async ({ say, write, tail, whole }) => {
    const old = say(3000);
    const mark: Entry = { parentUuid: null, logicalParentUuid: old.at(-1)!.uuid, isSidechain: false, type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 1 }, uuid: randomUUID(), timestamp: new Date().toISOString() };
    write([...old, mark, ...say(10, mark.uuid)]);
    const some = await tail(400);
    assert.equal(some?.length, 10);
    assert.deepEqual(ids(some), ids(await whole()));
  }));

test('messages a compaction kept from before its mark are looked for', () =>
  transcript(async ({ say, write, tail, whole }) => {
    const old = say(200);
    const kept = old.slice(-6);
    const mark: Entry = { parentUuid: null, isSidechain: false, type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', uuid: randomUUID(), timestamp: new Date().toISOString() };
    const after = say(20, mark.uuid);
    mark.compactMetadata = { trigger: 'auto', preTokens: 1, preservedSegment: { headUuid: kept[0].uuid, anchorUuid: after[0].uuid, tailUuid: kept[5].uuid } };
    // Large lines between the two: the first reading does not reach the messages kept.
    const noise = Array.from({ length: 5 }, (): Entry => ({ type: 'file-history-snapshot', uuid: randomUUID(), snapshot: 'y'.repeat(5000) }));
    write([...old, ...noise, mark, ...after]);
    assert.deepEqual(ids(await tail(400)), ids(await whole()));
  }));

test('a small transcript, an unknown one or an odd id is left to the SDK', () =>
  transcript(async ({ cwd, say, write, tail }) => {
    write(say(5));
    assert.equal(await tail(400), null);
    assert.equal(await lastMessages(randomUUID(), cwd, 400, undefined, FIRST), null);
    assert.equal(await lastMessages('../../secret', cwd, 400, undefined, FIRST), null);
  }));
