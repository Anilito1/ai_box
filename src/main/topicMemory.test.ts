import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TopicTracker, parseTopicCall } from '../shared/topics';
import { frameSteps } from './topics';
import { estimateTokens, memoryTopicOf, stateDelta, TopicMemory, type Provenance } from './topicMemory';
const p: Provenance = { actor: 'WORKER_001', source: 'MESSAGE_001', anonymized: true };
const fixture = (fn: (path: string) => void) => { const dir = mkdtempSync(join(tmpdir(), 'context-memory-')); try { fn(join(dir, 'memory.sqlite')); } finally { rmSync(dir, { recursive: true, force: true }); } };

test('topic state, provenance and immutable decision revisions survive restart', () => fixture(path => {
  let m = new TopicMemory(path);
  const initial = m.update('topic-a', { objective: 'Anonymized goal', tasks: ['TASK_001'] }, p, 0);
  assert.equal(initial.version, 1);
  const decided = m.decision('topic-a', 'Keep local', p, 1);
  const revised = m.decision('topic-a', 'Keep local with export', { ...p, source: 'MESSAGE_002' }, 2, decided.decisions[0].id);
  assert.equal(revised.decisions.length, 2);
  assert.equal(revised.decisions[1].supersedes, decided.decisions[0].id);
  assert.throws(() => m.update('topic-a', { tasks: ['TASK_002'] }, p, 0), /conflict/);
  assert.throws(() => m.update('topic-a', { decisions: [] } as never, p, 3), /append-only/);
  m.close(); m = new TopicMemory(path);
  assert.deepEqual(m.get('topic-a'), revised);
  assert.equal(m.history('topic-a').length, 3);
  assert.equal(m.get('topic-b'), null); m.close();
}));

test('compaction keeps decisions and constraints, versions handoff, bounds packet and recent messages', (t) => {
  const m = new TopicMemory(':memory:', { warning: 1800, compact: 2400, hard: 3200, packetTokens: 1800, summaryTokens: 400, recentMessages: 2 });
  m.update('a', { constraints: ['Local only'] }, p, 0);
  m.decision('a', 'DECISION_001', p, 1);
  for (let i = 0; i < 6; i++) m.remember('a', 'Useful '.repeat(130), p);
  assert.equal(m.pressure('a').level, 'warning');
  assert.throws(() => m.remember('a', 'x'.repeat(9000), p), /hard limit/);
  const result = m.compact('a', 'Handoff: next TASK_002', p, 2);
  assert.ok(result.afterTokens < result.beforeTokens);
  t.diagnostic(`Compaction fixture: ${result.beforeTokens} -> ${result.afterTokens} estimated tokens (${Math.round(100 * (1 - result.afterTokens / result.beforeTokens))}% reduction)`);
  assert.equal(result.state.summaryVersion, 1);
  assert.equal(result.state.decisions.length, 1);
  assert.deepEqual(result.state.constraints, ['Local only']);
  const packet = m.packet('a'); assert.ok(estimateTokens(packet) <= 1800); assert.ok(packet.recent.length <= 2);
  m.update('b', { summary: 'PRIVATE_TOPIC_B' }, p, 0);
  m.remember('b', 'OTHER_TOPIC_MESSAGE', p);
  assert.ok(!JSON.stringify(m.packet('a')).includes('PRIVATE_TOPIC_B'));
  assert.ok(!JSON.stringify(m.packet('a')).includes('OTHER_TOPIC_MESSAGE'));
  const old = m.get('a'); assert.throws(() => m.compact('a', 'x'.repeat(4000), p, 3), /budget/); assert.deepEqual(m.get('a'), old);
  m.close();
});

test('thresholds and Unicode packet estimate are conservative; compact pressure and validation', () => {
  assert.ok(estimateTokens('漢'.repeat(100)) >= 100);
  assert.throws(() => new TopicMemory(':memory:', { hard: 1 }), /limits/);
  const m = new TopicMemory(':memory:', { warning: 1000, compact: 1500, hard: 2500 });
  m.update('a', {}, p, 0);
  m.remember('a', 'x'.repeat(4500), p);
  assert.equal(m.pressure('a').level, 'compact');
  m.compact('a', 'Short', p, 1); assert.ok(m.pressure('a').tokens < 1500);
  assert.throws(() => m.remember('a', 'contact person@example.org', p), /Sensitive/);
  assert.throws(() => m.update('a', {}, { ...p, anonymized: false } as never, 2), /Anonymized/);
  assert.throws(() => m.update('a', { tasks: [123] } as never, p, 2), /Invalid/);
  m.close();
});

test('missing database initialized, corrupt file preserved, missing SQLite explicitly unavailable', () => fixture(path => {
  let m = new TopicMemory(path); assert.equal(m.status.mode, 'sqlite'); m.close();
  writeFileSync(path, 'corrupted fixture'); m = new TopicMemory(path);
  assert.equal(m.status.mode, 'unavailable'); assert.throws(() => m.get('a'), /unavailable/); m.close();
  const missing = new TopicMemory(':memory:', {}, () => { throw new Error('No SQLite'); });
  assert.equal(missing.status.mode, 'unavailable'); assert.throws(() => missing.update('a', {}, p, 0), /unavailable/);
}));

test('a handoff carries its covered event watermark; one from a stale packet tells the notes it missed', () => fixture(path => {
  let memory = new TopicMemory(path);
  memory.update('a', { summary: 'Saved initial state' }, p, 0);
  assert.equal(memory.hasFreshSummary('a'), true);
  const packet = memory.packet('a');
  memory.remember('a', 'NEW_EVENT_001', { ...p, actor: 'WORKER_002' });
  assert.equal(memory.hasFreshSummary('a'), false);
  assert.deepEqual(memory.compact('a', 'Stale summary', p, 1, packet.lastEvent).notes_since_read, [{ from: 'WORKER_002', text: 'NEW_EVENT_001' }]);
  const latest = memory.packet('a');
  const result = memory.compact('a', 'Covers NEW_EVENT_001', p, 1, latest.lastEvent);
  assert.equal(result.notes_since_read, undefined);
  assert.equal(result.state.summaryEvent, latest.lastEvent);
  assert.equal(result.state.summaryEvent, memory.lastEvent('a'));
  assert.equal(memory.hasFreshSummary('a'), true);
  memory.close(); memory = new TopicMemory(path);
  assert.equal(memory.hasFreshSummary('a'), true);
  memory.trackEvent('a');
  assert.equal(memory.hasFreshSummary('a'), false);
  memory.close();
}));

test('a message about another job cannot redirect a worker’s implicit memory write', () => {
  const memory = new TopicMemory(':memory:');
  try {
    const tracker = new TopicTracker(() => undefined);
    const worker = 'hub-reports';
    tracker.declare(parseTopicCall({ id: 'reports', title: 'Reports', workers: [worker] })!);
    tracker.end();
    memory.update('reports', { summary: 'FIRST' }, p, 0);
    memory.update('billing', { summary: 'UNRELATED' }, p, 0);
    for (const step of frameSteps([
      { type: 'tool_use', name: 'mcp__hub__topic', input: { id: 'billing', title: 'Billing' } },
      { type: 'tool_use', name: 'mcp__hub__message_worker', input: { name: worker } },
    ], [])) {
      if (step.kind === 'topic') tracker.declare(step.call);
      if (step.kind === 'wrote') tracker.wrote(step.worker);
    }
    const topic = memoryTopicOf('worker', tracker.linkOf(worker), undefined);
    memory.compact(topic, 'REPORTS_NOTE', p, 1);
    assert.equal(memory.get('billing')?.summary, 'UNRELATED');
    assert.equal(memory.get('reports')?.summary, 'REPORTS_NOTE');
    assert.throws(() => memoryTopicOf('worker', tracker.linkOf(worker), 'billing'), /Your topic is reports/);
  } finally { memory.close(); }
});

test('a delta holds the fields that changed; a long list tells what came and went', () => {
  const memory = new TopicMemory(':memory:');
  try {
    const by = { actor: 'WORKER_001', source: 'MESSAGE_001', anonymized: true as const };
    const tasks = Array.from({ length: 12 }, (_, i) => `TASK_${i} with enough words to weigh something`);
    const before = memory.update('a', { objective: 'GOAL', tasks, blockers: ['ONE'] }, by, 0);
    assert.deepEqual(stateDelta(before, before), {});
    const after = memory.update('a', { tasks: [...tasks.slice(1), 'TASK_NEW'], blockers: [] }, by, 1);
    assert.deepEqual(stateDelta(before, after), { tasks: { added: ['TASK_NEW'], removed: [tasks[0]] }, blockers: [] });
    const decided = memory.decision('a', 'DECISION_1', by, 2);
    assert.deepEqual(stateDelta(after, decided), { decisions: { added: [{ id: decided.decisions[0].id, text: 'DECISION_1' }] } });
    const replaced = memory.decision('a', 'DECISION_2', by, 3, decided.decisions[0].id);
    assert.deepEqual(stateDelta(decided, replaced), { decisions: { added: [{ id: replaced.decisions[1].id, text: 'DECISION_2', supersedes: decided.decisions[0].id }] } });
  } finally { memory.close(); }
});

test('of many notes stored since, the last ones are told', () => {
  const memory = new TopicMemory(':memory:');
  try {
    const by = { actor: 'WORKER_001', source: 'MESSAGE_001', anonymized: true as const };
    memory.update('a', {}, by, 0);
    for (let i = 1; i <= 7; i++) memory.remember('a', `NOTE_${i}`, by);
    assert.deepEqual(memory.notesSince('a', 0).map((n) => n.text), ['NOTE_4', 'NOTE_5', 'NOTE_6', 'NOTE_7']);
    assert.deepEqual(memory.notesSince('a', 0, 'WORKER_001'), []);
  } finally { memory.close(); }
});

test('counting an event does not wait for the disk, a state does, and nothing is lost when the app dies', () => fixture(path => {
  const m = new TopicMemory(path);
  const level = () => Number((m as unknown as { db: DatabaseSync }).db.prepare('PRAGMA synchronous').get()?.synchronous);
  m.trackEvent('topic-a'); m.trackEvent('topic-a');
  assert.equal(level(), 1, 'every reply of every session would block the hub on the disk');
  const db = (m as unknown as { db: DatabaseSync }).db, levels: number[] = [];
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => { if (sql === 'COMMIT') levels.push(level()); exec(sql); };
  m.update('topic-a', { objective: 'Anonymized goal' }, p, 0);
  assert.deepEqual(levels, [2]);
  assert.equal(level(), 1);
  // Not closed: the files as a killed app leaves them.
  const dead = mkdtempSync(join(tmpdir(), 'context-memory-dead-'));
  try {
    for (const end of ['', '-wal']) copyFileSync(path + end, join(dead, `memory.sqlite${end}`));
    const next = new TopicMemory(join(dead, 'memory.sqlite'));
    assert.equal(next.lastEvent('topic-a'), m.lastEvent('topic-a'));
    assert.equal(next.get('topic-a')?.objective, 'Anonymized goal');
    next.close();
  } finally { rmSync(dead, { recursive: true, force: true }); }
  m.close();
}));

test('a memory whose journal cannot change stays usable', () => fixture(path => {
  const m = new TopicMemory(path, {}, () => ({ DatabaseSync: class extends DatabaseSync {
    prepare(sql: string) { if (sql.includes('WAL')) throw new Error('database is locked'); return super.prepare(sql); }
  } }) as unknown as typeof import('node:sqlite'));
  assert.equal(m.status.mode, 'sqlite');
  m.update('topic-a', { objective: 'Anonymized goal' }, p, 0);
  assert.equal(m.get('topic-a')?.objective, 'Anonymized goal');
  m.close();
}));

test('a topic nothing was stored for yet takes a decision, a note or a handoff; ensure stores it once', () => {
  const memory = new TopicMemory(':memory:');
  try {
    assert.equal(memory.decision('d', 'DECISION_1', p, 0).decisions.length, 1);
    memory.remember('n', 'NOTE_1', p);
    assert.equal(memory.packet('n').recent.length, 1);
    assert.equal(memory.compact('c', 'HANDOFF_1', p).state.summary, 'HANDOFF_1');
    assert.equal(memory.ensure('e', p).version, 1);
    assert.equal(memory.ensure('e', p).version, 1, 'already known: nothing stored again');
    assert.throws(() => memory.ensure('e', { ...p, source: '' }), /provenance/);
  } finally { memory.close(); }
});

test('a handoff from an older read passes: notes others stored since stay and are told back, its own are covered', () => {
  const memory = new TopicMemory(':memory:', { recentMessages: 1 });
  const other = { ...p, actor: 'WORKER_002' };
  try {
    memory.update('a', { objective: 'GOAL' }, p, 0);
    const read = memory.packet('a');
    memory.remember('a', 'OWN_NOTE', p);
    memory.remember('a', 'OTHER_1', other);
    memory.remember('a', 'OTHER_2', other);
    memory.update('a', { tasks: ['TASK_OTHER'] }, other, 1);
    const done = memory.compact('a', 'HANDOFF', p, read.state.version, read.lastEvent);
    assert.deepEqual(done.notes_since_read, [{ from: 'WORKER_002', text: 'OTHER_1' }, { from: 'WORKER_002', text: 'OTHER_2' }]);
    assert.deepEqual(done.state.tasks, ['TASK_OTHER'], 'on top of the latest state');
    assert.deepEqual(memory.notesSince('a', 0, '', 10).map((n) => n.text), ['OTHER_1', 'OTHER_2'], 'only what it covered went');
    assert.throws(() => memory.compact('a', 'TOO_NEW', p, done.state.version + 1), /version conflict/);
    assert.throws(() => memory.update('a', { tasks: ['STALE'] }, p, read.state.version), /version conflict/, 'an update never overwrites a field changed since its read');
  } finally { memory.close(); }
});

test('messages to the sessions of a topic never hide its handoff; a note after it does', () => {
  const memory = new TopicMemory(':memory:');
  try {
    memory.compact('a', 'HANDOFF', p);
    for (let i = 0; i < 3; i++) memory.trackEvent('a');
    assert.equal(memory.packet('a').state.summary, 'HANDOFF');
    assert.equal(memory.packet('a').summary_stale, false);
    memory.remember('a', 'LATER', p);
    assert.equal(memory.packet('a').state.summary, '');
    assert.equal(memory.packet('a').summary_stale, true);
  } finally { memory.close(); }
});
