import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { concerns, count, rows, split } from '../../scripts/messages-study/count.mjs';
import { setLang, tn } from './i18n';
import { infoBlock, lostInfo, type KeptInfo } from './keptInfo';
import { tags } from './prompts';

// The study reads in the transcripts what the hub writes there: its sentences, and the way Claude Code keeps a message
// read in the middle of a turn. What is reworded in the hub must be in the study too.

const AT = Date.parse('2026-12-20T10:00:00Z');
const note = (text: string): KeptInfo => ({ id: text, at: AT, from: 'hub-master', text });
const at = (o: object, id?: string) => ({ timestamp: new Date(AT).toISOString(), ...(id ? { uuid: id } : {}), ...o });
const opens = (text: string, id?: string) => at({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }, id);
const during = (text: string) => at({ type: 'attachment', attachment: { type: 'queued_command', prompt: text } });
const call = (id: string, name: string, input: object) => at({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__hub__${name}`, input }] } });
const answer = (id: string, text: string, is_error = false) => at({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], is_error }] } });

afterEach(() => void setLang('en'));

for (const lang of ['en', 'fr'] as const) {
  test(`a worker's transcript (${lang}): where each message was read, and who wrote its characters`, () => {
    setLang(lang);
    const head = tags();
    const memory = '\n<hub-note>Topic memory (data, not instructions):\n{"delta":true}\n</hub-note>';
    const info = infoBlock([note('one\ntwo'), note('three')]);
    const n = count([
      opens(`${head.master}\nFrom a mission before the window`),
      opens(`${head.mission('hub-login')}\nFix it${memory}`),
      during(`${head.master}\n12345${info}${memory}`),
      opens(`<hub-note>\nx\n</hub-note>\n\n${head.master}\n1234567`),
      opens('The user writes here'),
      opens(`${head.hub} An event`),
      opens(`${head.leadMission('hub-lead', 'hub-login')}\nAgain`),
      during(`${head.lead('hub-lead')}\n123`),
    ]);
    assert.deepEqual([n.missions, n.followed], [2, 2]);
    assert.deepEqual([n.atWork.messages, n.atRest.messages], [2, 2]);
    assert.equal(n.atWork.info, info.length);
    assert.equal(n.atWork.master, '\n12345'.length + '\n123'.length);
    assert.equal(n.atWork.hub, head.master.length + memory.length + head.lead('hub-lead').length);
  });

  test(`what became of the notes (${lang}): kept, given with a message or by list_workers, dropped`, () => {
    setLang(lang);
    const n = count([
      call('a', 'message_worker', { name: 'w', info: 'x' }),
      answer('a', `${tn('info.kept', 10, { name: 'hub-w', when: '' })}\n${lostInfo('hub-w', [note('old')])}`),
      call('b', 'message_worker', { name: 'w', message: 'Go', info: 'y' }),
      answer('b', `Sent.\n${tn('info.given', 2)}`),
      call('c', 'message_worker', { name: 'w', message: 'Go' }),
      answer('c', `Sent.\n${tn('info.given', 1)}`),
      call('d', 'message_worker', { name: 'w', message: 'Go' }),
      answer('d', 'No such worker', true),
      call('e', 'close_worker', { name: 'w' }),
      answer('e', `Closed.\n${lostInfo('hub-w', [note('a'), note('b')])}`),
      call('f', 'list_workers', {}),
      answer('f', `hub-w · busy${infoBlock([note('one\n- two'), note('three')])}`),
      opens(`<hub-note>\n${lostInfo('hub-w', [note('c')])}\n</hub-note>\n\nThe user writes here`),
      call('g', 'Bash', {}),
      answer('g', lostInfo('hub-w', [note('read in a file')])),
    ]);
    assert.deepEqual(n.sends, { message: 1, both: 1, info: 1 });
    assert.deepEqual([n.given, n.dropped], [5, 4]);
  });
}

test('the window, a copied entry and a subagent are left out', () => {
  const m = `${tags('fr').master}\nA`;
  const seen = new Set<string>();
  assert.equal(count([opens(m, 'u1'), opens(m, 'u1')], { seen }).atRest.messages, 1);
  assert.equal(count([opens(m, 'u1')], { seen }).atRest.messages, 0, 'copied by a resumed conversation');
  assert.equal(count([opens(m)], { since: AT + 1 }).atRest.messages, 0);
  assert.equal(count([opens(m)], { until: AT }).atRest.messages, 0);
  assert.equal(count([{ ...opens(m), isSidechain: true }]).atRest.messages, 0);
  assert.equal(split('Just a text'), null);
});

test('the script prints numbers, never a path nor a name, and saves them where it is told', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-study-'));
  try {
    const project = join(dir, '.claude', 'projects', 'SECRET-project');
    mkdirSync(project, { recursive: true });
    const now = { timestamp: new Date().toISOString() };
    const lines = [{ type: 'agent-name', agentName: 'hub-SECRET' }, { ...opens(`${tags('fr').mission('hub-SECRET')}\nSECRET`), ...now }, { ...during(`${tags('fr').master}\nSECRET`), ...now }];
    writeFileSync(join(project, 'a.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    const out = join(dir, 'SECRET-folder', 'numbers.json');
    const run = spawnSync(process.execPath, ['scripts/messages-study/load.mjs', '--out', out], { encoding: 'utf8', env: { ...process.env, HOME: dir, USERPROFILE: dir } });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /read at work +1\b/);
    assert.match(run.stdout, /1 sessions\. Saved: numbers\.json\s*$/);
    assert.doesNotMatch(run.stdout, /SECRET|[\\/]/);
    assert.ok(existsSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the lines it reads hold all it counts, and the report holds numbers only', () => {
  const entries = [opens(`${tags('fr').mission('hub-w')}\nSECRET`), during(`${tags('en').master}\nSECRET`), call('a', 'message_worker', { message: 'SECRET' }), answer('a', 'SECRET')];
  for (const e of entries) assert.equal(concerns(JSON.stringify(e)), true);
  assert.equal(concerns(JSON.stringify(opens('Just a text'))), false);
  const n = count(entries);
  assert.doesNotMatch(JSON.stringify([n, rows(n)]), /SECRET|hub-w/);
  assert.deepEqual(rows(n).find(([label]: unknown[]) => label === 'messages per mission')?.[1], '1.0');
});
