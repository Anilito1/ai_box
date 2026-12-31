import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { TopicMemory, type Provenance } from './topicMemory';
import { memoryCall, memoryShape, type MemoryCaller } from './topicMemoryTool';

// The calls of `topic_memory` that were refused without cause, or with a refusal that did not say what to send.
const p: Provenance = { actor: 'hub-other', source: 'synthetic', anonymized: true };

function fixture(over: Partial<MemoryCaller> = {}, path = ':memory:') {
  const memory = new TopicMemory(path);
  const seen = new Map<string, { version: number; event: number }>();
  const caller: MemoryCaller = {
    id: 'id-w', name: 'hub-w', role: 'worker', linked: 'mine', listed: () => false, declared: () => false,
    seen: (topic) => seen.get(topic),
    saw: (topic) => void seen.set(topic, { version: memory.get(topic)?.version ?? 0, event: memory.lastEvent(topic) }),
    ...over,
  };
  // As the SDK does: the arguments are parsed by the tool's schema, then the call runs.
  const call = (args: Record<string, unknown>) => JSON.parse(memoryCall(memory, caller, z.object(memoryShape).parse(args)));
  const write = (args: Record<string, unknown>) => call({ anonymized: true, ...args });
  return { memory, caller, call, write };
}

test('a call with nothing in it reads the mission topic; one that holds a write names its action', () => {
  const { memory, call } = fixture();
  try {
    memory.update('mine', { objective: 'GOAL' }, p, 0);
    assert.equal(call({}).packet.state.objective, 'GOAL');
    assert.throws(() => call({ state: { nextStep: 'X' }, anonymized: true }), /Name the action/);
    assert.equal(memory.get('mine')?.version, 1);
  } finally { memory.close(); }
});

test('a write without anonymized is refused and says what to send; secrets stay refused, anywhere in a long source', () => {
  const { memory, call, write } = fixture();
  try {
    assert.throws(() => call({ action: 'remember', text: 'NOTE' }), /pass anonymized: true.*same call/);
    assert.throws(() => write({ action: 'remember', text: 'Ask someone@example.com' }), /Sensitive content/);
    assert.throws(() => write({ action: 'decision', text: 'Keep it', source: `${'x'.repeat(400)} Bearer abcdef123456` }), /Sensitive content/);
    assert.equal(memory.get('mine')?.decisions.length ?? 0, 0);
  } finally { memory.close(); }
});

test('a long quotation as the source of a decision is kept short, not refused', () => {
  const { memory, write } = fixture();
  try {
    write({ action: 'decision', text: 'Keep it', source: 'The user said '.repeat(40) });
    assert.equal(memory.get('mine')?.decisions[0].provenance.source.length, 160);
  } finally { memory.close(); }
});

test('any topic that exists is read; writing to another needs to be on it', () => {
  const { memory, call, write } = fixture();
  try {
    memory.update('other', { objective: 'THEIRS' }, p, 0);
    assert.equal(call({ topic: 'other' }).packet.state.objective, 'THEIRS');
    assert.throws(() => write({ topic: 'other', action: 'remember', text: 'NOTE' }), /Your topic is mine.*name you/);
    assert.throws(() => call({ topic: 'typo' }), /Unknown topic "typo".*Yours is mine/);
    assert.throws(() => write({ topic: 'My Topic', action: 'remember', text: 'N' }), /Your topic is mine/);
    assert.equal(memory.lastNoteSeq('other'), 0);
  } finally { memory.close(); }
});

test('a worker keeps the topic it was on once its mission moved, after a restart too', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hub-memory-'));
  const path = join(folder, 'context-memory.sqlite');
  try {
    const before = fixture({ linked: 'first' }, path);
    before.call({}); // Only read, while it was its mission.
    before.memory.join('id-w', 'handed'); // As the hub does when it hands a topic's memory with a message.
    before.memory.close();
    const { memory, caller, write } = fixture({ linked: 'second' }, path);
    write({ topic: 'first', action: 'compact', text: 'HANDOFF' });
    assert.equal(memory.get('first')?.summary, 'HANDOFF');
    caller.linked = undefined;
    write({ topic: 'handed', action: 'remember', text: 'DONE' });
    assert.throws(() => write({ action: 'remember', text: 'WHERE' }), /No topic is linked.*master/);
    assert.ok(!memory.joined('id-x', 'first'));
    memory.close();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('an update from an older read goes through unless it replaces a field changed since, and says which', () => {
  const { memory, call, write } = fixture();
  try {
    memory.update('mine', { tasks: ['A'], nextStep: 'N0' }, p, 0);
    call({});
    memory.update('mine', { tasks: ['A', 'B'] }, p, 1);
    const done = write({ action: 'update', state: { nextStep: 'N1' } });
    assert.deepEqual([done.tasks, done.nextStep], [['A', 'B'], 'N1']);
    memory.update('mine', { tasks: ['C'] }, p, 3);
    assert.throws(() => write({ action: 'update', state: { tasks: ['A', 'B', 'D'], nextStep: 'N2' } }), /changed tasks\..*version 4: \{"tasks":\["C"\]\}.*version: 4/);
    assert.equal(memory.get('mine')?.nextStep, 'N1', 'nothing of a refused update is written');
    assert.throws(() => write({ action: 'update', state: { tasks: ['D'] } }), /version conflict/, 'sent again as it was, still refused');
    assert.deepEqual(write({ action: 'update', version: 4, state: { tasks: ['C', 'D'] } }).tasks, ['C', 'D']);
    memory.update('mine', { blockers: ['B'] }, p, 5);
    assert.throws(() => write({ action: 'update', version: 5, state: { summary: 'OUTDATED' } }), /changed blockers/, 'a summary speaks of all of it');
  } finally { memory.close(); }
});

test('a budget refusal says how large and what to shorten', () => {
  const { memory, write } = fixture();
  try {
    assert.throws(() => write({ action: 'compact', text: 'x'.repeat(5000) }), /about 1667 tokens, 1600 at most/);
    write({ action: 'update', state: { tasks: Array.from({ length: 20 }, () => 't'.repeat(450)) } });
    assert.throws(() => write({ action: 'update', state: { artifacts: Array.from({ length: 20 }, () => 'a'.repeat(450)) } }), /at most\. Largest: (tasks|artifacts) ~\d+.*with update/);
  } finally { memory.close(); }
});

test('the master is told which call to make: a topic to name, or to declare', () => {
  const { memory, call, write } = fixture({ role: 'master', linked: undefined, declared: (topic) => topic === 'declared' });
  try {
    assert.throws(() => call({}), /Name the topic/);
    assert.throws(() => write({ topic: 'unknown', action: 'remember', text: 'N' }), /declare it with the topic tool/);
    write({ topic: 'declared', action: 'decision', text: 'Go', source: 'MESSAGE_001' });
  } finally { memory.close(); }
});
