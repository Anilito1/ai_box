import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClaudeReader, CodexReader, geminiFacts, geminiHash, patchPaths, placePath, TranscriptIndex } from './purgeIndex';
import { TRIAGE_MARK } from '../shared/triage';

const at = (s: number) => new Date(Date.UTC(2026, 10, 10, 10, 0, s)).toISOString();
const ms = (s: number) => Date.parse(at(s));

test('placePath places relative paths against the folder they were written in, on either system', () => {
  assert.equal(placePath('qc/a.png', 'C:\\Proj'), 'C:\\Proj\\qc\\a.png');
  assert.equal(placePath('C:/Proj/x.png', '/home/u'), 'C:\\Proj\\x.png');
  assert.equal(placePath('/c/Users/u/p/a.png', 'C:\\Users\\u'), 'c:\\Users\\u\\p\\a.png');
  assert.equal(placePath('shots/b.png', '/home/u/p'), '/home/u/p/shots/b.png');
  assert.equal(placePath('/tmp/x.png', '/home/u/p'), '/tmp/x.png');
  assert.equal(placePath('rel.png', ''), '');
});

test('Claude Code transcript: writes, commands with their run, background runs, citations and the hub name', () => {
  const r = new ClaudeReader();
  const lines = [
    { type: 'agent-name', agentName: 'title-of-tab', sessionId: 's' },
    { type: 'user', timestamp: at(0), cwd: 'C:\\Proj', message: { content: '[Mission du maître — tu es le worker "hub-qa"] Livre KIT-DEMO.zip et la planche `qc/sheets/planche.png`.' } },
    { type: 'assistant', timestamp: at(1), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'C:\\Proj\\notes\\essai.py', content: 'print(1)' } }] } },
    { type: 'user', timestamp: at(2), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { type: 'create' } },
    { type: 'assistant', timestamp: at(3), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ffmpeg -i in.mp4 qc/frames/f_%03d.png' } }] } },
    { type: 'user', timestamp: at(30), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }] } },
    { type: 'assistant', timestamp: at(31), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'python render.py --out renders/', run_in_background: true } }] } },
    { type: 'user', timestamp: at(32), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: 'started' }] } },
    { type: 'assistant', timestamp: at(33), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_use', id: 't4', name: 'mcp__hub__message_master', input: { message: 'Rendu livré : renders/final/hero.png' } }] } },
    { type: 'assistant', timestamp: at(34), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_use', id: 't5', name: 'mcp__hub__spawn_worker', input: { name: 'publi', mission: 'Publie les images de out/frames/.' } }] } },
    { type: 'assistant', timestamp: at(200), cwd: 'C:\\Proj', message: { content: [{ type: 'text', text: 'Fini.' }] } },
  ];
  for (const l of lines) r.line(JSON.stringify(l));
  r.line('{"type":"api-request","params":{"messages":"C:\\\\Proj\\\\secret.png"}}');
  r.line('not json');
  // A line too large to parse: only which calls it ends.
  r.line(`{"type":"user","timestamp":"${at(201)}","message":{"content":[{"type":"tool_result","tool_use_id":"none","content":"${'x'.repeat(9 * 1024 * 1024)}"}]}}`);
  const f = r.facts('fallback');
  assert.equal(f.format, 'claude');
  assert.equal(f.session, 'hub-qa');
  assert.deepEqual(f.cwds, ['C:\\Proj']);
  const write = f.acts.find((a) => a.kind === 'write');
  assert.deepEqual(write && { paths: write.paths, start: write.start, end: write.end }, { paths: ['C:\\Proj\\notes\\essai.py'], start: ms(1), end: ms(2) });
  const cmds = f.acts.filter((a) => a.kind === 'cmd');
  assert.deepEqual(cmds[0].paths, ['C:\\Proj\\in.mp4', 'C:\\Proj\\qc\\frames\\f_%03d.png']);
  assert.equal(cmds[0].end, ms(30));
  // The background run lasts as long as the session kept working, not until its "started" answer.
  assert.ok(cmds[1].end >= ms(200), 'background command spans the rest of the stretch');
  for (const c of ['kit-demo.zip', 'qc/sheets/planche.png', 'renders/final/hero.png', 'out/frames/']) assert.ok(f.cites.includes(c), c);
  assert.ok(!f.cites.some((c) => c.includes('secret')), 'api requests are not read');
  assert.ok(f.acts.some((a) => a.kind === 'turn'));
});

test('Codex rollout: shell calls with their folder, apply_patch files and messages', () => {
  const r = new CodexReader();
  const lines = [
    { timestamp: at(0), type: 'session_meta', payload: { id: 'abcdef123456', cwd: '/home/u/p' } },
    { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Garde final/hero.png' }] } },
    { timestamp: at(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['bash', '-lc', 'convert a.png shots/b.png'], workdir: '/home/u/p/web' }) } },
    { timestamp: at(9), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'ok' } },
    { timestamp: at(10), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch\n*** Add File: notes/tmp.txt\n+hi\n*** End Patch' } },
    { timestamp: at(11), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c2', output: 'ok' } },
    { timestamp: at(12), type: 'event_msg', payload: { type: 'agent_message', message: 'Capture dans `shots/b.png`' } },
  ];
  for (const l of lines) r.line(JSON.stringify(l));
  const f = r.facts('x');
  assert.equal(f.format, 'codex');
  assert.equal(f.session, 'codex-abcdef12');
  const cmd = f.acts.find((a) => a.kind === 'cmd');
  assert.deepEqual(cmd?.paths, ['/home/u/p/web/a.png', '/home/u/p/web/shots/b.png']);
  assert.deepEqual([cmd?.start, cmd?.end], [ms(2), ms(9)]);
  assert.deepEqual(f.acts.find((a) => a.kind === 'write')?.paths, ['/home/u/p/notes/tmp.txt']);
  assert.ok(f.cites.includes('final/hero.png'));
  assert.ok(f.cites.includes('shots/b.png'));
  assert.deepEqual(patchPaths('*** Update File: a.ts\n*** Move to: b/c.ts'), ['a.ts', 'b/c.ts']);
});

test('the conversation of a sorting agent cites nothing and made nothing; what the user says in it later counts', () => {
  const mission = `Sort the ephemeral files of this project.\n\n${TRIAGE_MARK}`;
  const claude = new ClaudeReader();
  for (const l of [
    { type: 'user', timestamp: at(0), cwd: 'C:\\Proj', message: { content: `[Mission] hub-tri\n${mission}` } },
    { type: 'assistant', timestamp: at(1), cwd: 'C:\\Proj', message: { content: [{ type: 'text', text: 'I look at `qc/old.png`.' }, { type: 'tool_use', id: 't1', name: 'mcp__hub__triage_verdicts', input: { verdicts: [{ id: 'f1', verdict: 'deletable', reason: 'qc/old.png is a trial' }] } }] } },
    { type: 'user', timestamp: at(2), cwd: 'C:\\Proj', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { type: 'user', timestamp: at(3), cwd: 'C:\\Proj', isCompactSummary: true, message: { content: 'Summary: `qc/old.png` was judged a trial.' } },
    { type: 'user', timestamp: at(9), cwd: 'C:\\Proj', message: { content: 'Keep `qc/mine.png`.' } },
  ]) claude.line(JSON.stringify(l));
  const codex = new CodexReader();
  for (const l of [
    { timestamp: at(0), type: 'session_meta', payload: { id: 'abcdef123456', cwd: '/home/u/p' } },
    // The program's own instructions come before the mission: they are no word of the agent's.
    { timestamp: at(0), type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'permissions' }] } },
    { timestamp: at(0), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'environment context' }] } },
    { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: mission }] } },
    { timestamp: at(2), type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['ls', 'qc/old.png'], workdir: '/home/u/p' }) } },
    { timestamp: at(3), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'ok' } },
    { timestamp: at(4), type: 'event_msg', payload: { type: 'agent_message', message: 'A trial: `qc/old.png`' } },
    { timestamp: at(9), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Keep qc/mine.png' }] } },
  ]) codex.line(JSON.stringify(l));
  const gemini = geminiFacts(
    JSON.stringify({
      sessionId: '0123456789', projectHash: geminiHash('/home/u/g'),
      messages: [{ type: 'user', timestamp: at(0), content: mission }, { type: 'gemini', timestamp: at(1), content: [{ text: 'See qc/old.png' }] }, { type: 'user', timestamp: at(9), content: 'Keep qc/mine.png' }],
    }), 'x', () => '/home/u/g');
  for (const f of [claude.facts('x'), codex.facts('x'), gemini]) {
    assert.ok(f);
    assert.deepEqual(f.acts, [], `${f.format}: no file was born of it`);
    assert.ok(!f.cites.includes('qc/old.png'), `${f.format}: judged, not asked for`);
    assert.ok(f.cites.includes('qc/mine.png'), `${f.format}: the user's own words`);
  }
});

test('Gemini CLI chat: its project from the hash, writes and shell commands', () => {
  const json = JSON.stringify({
    sessionId: '0123456789',
    projectHash: geminiHash('/home/u/g'),
    messages: [
      { type: 'user', timestamp: at(0), content: 'Fais une capture' },
      { type: 'gemini', timestamp: at(1), content: [{ text: 'Voir qc/home.png' }], toolCalls: [{ name: 'run_shell_command', args: { command: 'npx playwright screenshot http://x qc/home.png' } }, { name: 'write_file', args: { file_path: '/home/u/g/tmp/log.txt' } }] },
      { type: 'gemini', timestamp: at(20), content: 'ok' },
    ],
  });
  const f = geminiFacts(json, 'x', (h) => (h === geminiHash('/home/u/g') ? '/home/u/g' : ''));
  assert.ok(f);
  assert.equal(f.session, 'gemini-01234567');
  assert.deepEqual(f.cwds, ['/home/u/g']);
  assert.deepEqual(f.acts.find((a) => a.kind === 'cmd')?.paths, ['/home/u/g/qc/home.png']);
  assert.deepEqual(f.acts.find((a) => a.kind === 'cmd')?.end, ms(20));
  assert.deepEqual(f.acts.find((a) => a.kind === 'write')?.paths, ['/home/u/g/tmp/log.txt']);
  assert.ok(f.cites.includes('qc/home.png'));
  assert.equal(geminiFacts('{broken', 'x', () => ''), null);
});

test('what was read is kept across restarts: only a transcript that changed is read again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'purge-index-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const kept = join(dir, 'purge-index.jsonl');
  const at = (name: string) => join(dir, 'projects', 'p', `${name}.jsonl`);
  const line = (cwd: string) => `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'x' } })}\n`;
  /** Always the same size and date: only a new reading sees another content. */
  const write = (name: string, cwd: string) => {
    writeFileSync(at(name), line(cwd));
    utimesSync(at(name), 1_700_000_000, 1_700_000_000);
  };
  const cwds = async () => (await new TranscriptIndex(() => [{ format: 'claude', dir: join(dir, 'projects') }], () => [], () => [], kept).all()).map((f) => f.cwds.join()).sort();
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  for (const name of ['a', 'b']) write(name, `/w/${name}1`);
  assert.deepEqual(await cwds(), ['/w/a1', '/w/b1']);
  write('a', '/w/a2');
  assert.deepEqual(await cwds(), ['/w/a1', '/w/b1'], 'not read again');

  // The app stopped in the middle of a line.
  appendFileSync(kept, '{"key":"claude:');
  appendFileSync(at('b'), line('/w/b2'));
  assert.deepEqual(await cwds(), ['/w/a1', '/w/b1,/w/b2']);
  assert.deepEqual(await cwds(), ['/w/a1', '/w/b1,/w/b2'], 'the reading after the cut line was kept');

  rmSync(at('b'));
  assert.deepEqual(await cwds(), ['/w/a1']);
  assert.doesNotMatch(readFileSync(kept, 'utf8'), /\/w\/b/, 'nothing left of a deleted conversation');
  // Another version's readings are not trusted.
  writeFileSync(kept, readFileSync(kept, 'utf8').replace('"version":1', '"version":0'));
  assert.deepEqual(await cwds(), ['/w/a2']);
  assert.deepEqual(await cwds(), ['/w/a2']);
});
