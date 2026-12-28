import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectDirName } from '../../subagentTail';
import type { HistoryPage } from '../types';
import type { ChatItem } from '../../../shared/types';
import { pageOf, trimAt, unanswered } from '../page';
import { pageBefore } from './historyPages';

type Entry = Record<string, unknown>;
const user = (text: string, over: Entry = {}): Entry => ({ type: 'user', uuid: randomUUID(), isSidechain: false, message: { role: 'user', content: text }, ...over });
const said = (text: string, over: Entry = {}): Entry => ({ type: 'assistant', uuid: randomUUID(), isSidechain: false, message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] }, ...over });
const call = (id: string): Entry => ({ type: 'assistant', uuid: randomUUID(), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } });
const result = (id: string): Entry => user('', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const textOf = (page: HistoryPage | null) => page?.messages.map((m) => m.blocks.map((b) => b.text ?? b.id ?? b.tool_use_id).join());

async function stored(entries: Entry[], run: (page: (before: string | number, want: number, step?: number) => Promise<HistoryPage | null>) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'hub-pages-'));
  const id = randomUUID();
  const cwd = join(root, 'work');
  mkdirSync(join(root, projectDirName(cwd)));
  writeFileSync(join(root, projectDirName(cwd), `${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
  try {
    await run((before, want, step) => pageBefore(id, cwd, before, want, root, step));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('pages go back to the first message, past the compactions, each from the start of a turn, whatever the size read at once', async () => {
  const turn = (n: number) => [user(`demande ${n} é`), call(`t${n}`), result(`t${n}`), said(`réponse ${n} ${'x'.repeat(200)}`)];
  const last = user('la suite');
  const entries = [...turn(1), ...turn(2), { type: 'system', subtype: 'compact_boundary', uuid: randomUUID() }, user('This session is being continued…', { isCompactSummary: true }), ...turn(3), last, said('fin')];
  await stored(entries, async (page) => {
    for (const step of [64, 700, 1 << 20]) {
      const first = await page(String(last.uuid), 3, step);
      assert.deepEqual(textOf(first), ['demande 3 é', 't3', 't3', `réponse 3 ${'x'.repeat(200)}`]);
      const second = await page(first?.next as number, 5, step);
      assert.deepEqual(textOf(second)?.filter((t) => t.startsWith('demande')), ['demande 1 é', 'demande 2 é']);
      assert.equal(second?.next, null);
    }
    assert.deepEqual(textOf(await page('t2', 1))?.at(0), 'demande 2 é');
    assert.equal(await page('inconnu', 1), null);
  });
});

test('only what the conversation showed comes back: no subagent, no note of Claude Code; a message sent mid-turn does', async () => {
  const end = user('fin');
  const entries = [
    user('avant'),
    user('sous-agent', { isSidechain: true }),
    user('rappel', { isMeta: true }),
    user('collègue', { isMeta: true, origin: { kind: 'peer' } }),
    { type: 'attachment', uuid: randomUUID(), attachment: { type: 'queued_command', prompt: 'pendant le tour', source_uuid: 'envoi' } },
    { type: 'attachment', uuid: randomUUID(), attachment: { type: 'date' } },
    { type: 'api-request-blob', uuid: randomUUID(), message: { role: 'user', content: 'copie' } },
    end,
  ];
  await stored(entries, async (page) => {
    assert.deepEqual(textOf(await page(String(end.uuid), 50)), ['avant', 'collègue', 'pendant le tour']);
    assert.deepEqual(textOf(await page('envoi', 50)), ['avant', 'collègue']);
  });
});

test('a program that gives its whole history is cut in pages the same way', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({ role: 'user' as const, id: `m${i}`, blocks: [] }));
  const first = pageOf(messages, 'm8', 5);
  assert.deepEqual([first?.messages.map((m) => m.id), first?.next], [['m3', 'm4', 'm5', 'm6', 'm7'], 3]);
  assert.deepEqual(pageOf(messages, 3, 5)?.next, null);
  assert.equal(pageOf(messages, 'inconnu', 5), null);
});

test('a very long turn is never cut between a tool call and its result', async () => {
  const end = user('fin');
  const entries = [user('demande'), ...Array.from({ length: 12 }, (_, n) => [call(`a${n}`), call(`b${n}`), result(`a${n}`), result(`b${n}`)]).flat(), end];
  await stored(entries, async (page) => {
    for (const want of [1, 2, 3]) {
      let before: string | number | null = String(end.uuid);
      const all: string[] = [];
      while (before !== null) {
        const got: HistoryPage | null = await page(before, want);
        const ids = textOf(got) ?? [];
        assert.equal(ids.filter((id) => /^[ab]/.test(id)).length % 2, 0);
        for (const id of ids) assert.ok(id === 'demande' || ids.filter((x) => x === id).length === 2, `${id} apart from its result`);
        all.unshift(...ids);
        before = got?.next ?? null;
      }
      assert.equal(all.length, 49);
    }
  });
});

test('a list cut from a longer one leaves results behind with their tool calls', () => {
  const m = (type: string, id: string) => ({ role: 'user' as const, id: `${type}-${id}`, blocks: [type === 'tool_use' ? { type, id } : type === 'tool_result' ? { type, tool_use_id: id } : { type, text: id }] });
  assert.equal(unanswered([m('text', 'x'), m('tool_use', 'a'), m('tool_result', 'a')]), 0);
  assert.equal(unanswered([m('tool_result', 'a'), m('text', 'x')]), 1);
  // Side by side: "a" was left out, so is "b", whose result comes after that of "a".
  assert.equal(unanswered([m('tool_use', 'b'), m('tool_result', 'a'), m('tool_result', 'b'), m('text', 'x')]), 3);
});

test('a conversation too long is cut at a tool call, never just after a message that may be recorded later', () => {
  const items = (kinds: string) => [...kinds].map((k, i) => ({ kind: k === 't' ? 'tool' : k === 'u' ? 'user' : 'assistant', id: `${i}` })) as ChatItem[];
  assert.equal(trimAt(items('aaaaaaaaataa'), 3), 9);
  assert.equal(trimAt(items('uaaauataaaaaat'), 3), 13);
  assert.equal(trimAt(items('uaaaaaaaa'), 3), -1);
});
