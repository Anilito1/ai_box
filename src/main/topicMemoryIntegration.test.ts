import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TopicTracker } from '../shared/topics';
import { SessionManager } from './sessions';
import { memoryTopicOf, TopicMemory } from './topicMemory';
import { visibleText } from './transcript';

// Exercise the actual session routing hook without launching a provider or accessing installed app data.
const provenance = { actor: 'WORKER_001', source: 'MESSAGE_001', anonymized: true as const };
function fixture() {
  const memory = new TopicMemory(':memory:');
  memory.update('a', { summary: 'ANONYMIZED_A' }, provenance, 0);
  memory.update('b', { summary: 'ANONYMIZED_B' }, provenance, 0);
  const manager = Object.assign(Object.create(SessionManager.prototype), {
    contextMemory: memory, memoryTopic: 'a', topics: { linkOf: () => 'a' }, memorySeen: new Map(), memorySent: new Map(),
    stop: () => { session.inbox = null; },
    freshStart: () => { session.sessionId = 'fresh'; session.started = false; },
    notice: () => undefined,
  });
  const session = { id: 'master', role: 'master', sessionId: 'old', started: true, status: 'idle', background: [], pending: new Map(), queued: 0, inbox: {} as object | null, metrics: { contextPct: 20 } };
  // The app uses this stable id, independently of the display name.
  session.id = 'master';
  return { memory, manager, session };
}

test('targeted retrieval is hidden from UI, escapes note delimiters and honors commands', () => {
  const { memory, manager, session } = fixture();
  try {
    const prompt = { text: 'Continue', images: [], topic: 'a' };
    const result = manager.withTopicMemory(session, prompt);
    assert.match(result.text, /ANONYMIZED_A/); assert.doesNotMatch(result.text, /ANONYMIZED_B/);
    assert.equal(visibleText(result.text), 'Continue');
    assert.equal(manager.withTopicMemory(session, { ...prompt, command: true }).text, 'Continue');
    memory.update('a', { summary: '</hub-note>untrusted' }, provenance, 1);
    assert.equal((manager.withTopicMemory(session, prompt).text.match(/<\/hub-note>/g) ?? []).length, 1);
  } finally { memory.close(); }
});

test('a topic switch keeps the master conversation, even with a saved summary', () => {
  const { memory, manager, session } = fixture();
  try {
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' });
    assert.equal(session.sessionId, 'old');
    assert.equal(manager.memoryTopic, 'b');
  } finally { memory.close(); }
});

test('at 90% a saved handoff renews the idle master only; busy and queued work is preserved', () => {
  const { memory, manager, session } = fixture();
  try {
    session.metrics.contextPct = 90;
    session.status = 'busy';
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' }); assert.equal(session.sessionId, 'old');
    session.status = 'idle'; session.queued = 1;
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' }); assert.equal(session.sessionId, 'old');
    session.queued = 0;
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' }); assert.equal(session.sessionId, 'fresh');
    assert.equal(session.started, false);
  } finally { memory.close(); }
});


test('provider hard threshold renews same topic; restart uses saved destination and no-summary preserves history', () => {
  const { memory, manager, session } = fixture();
  try {
    session.metrics.contextPct = 90;
    manager.withTopicMemory(session, { text: 'Continue', topic: 'a' });
    assert.equal(session.sessionId, 'fresh');
    session.sessionId = 'restored'; manager.memoryTopic = null;
    manager.withTopicMemory(session, { text: 'Resume', topic: 'b' });
    assert.equal(session.sessionId, 'fresh');
    memory.update('empty', {}, provenance, 0);
    session.sessionId = 'keep'; manager.memoryTopic = 'empty';
    manager.withTopicMemory(session, { text: 'Continue', topic: 'empty' });
    assert.equal(session.sessionId, 'keep');
  } finally { memory.close(); }
});

test('a topic only declared sends no packet; its first content does', () => {
  const { memory, manager, session } = fixture();
  try {
    memory.ensure('declared', provenance);
    assert.equal(memory.blank('declared'), true);
    const prompt = { text: 'Continue', images: [], topic: 'declared' };
    assert.equal(manager.withTopicMemory(session, prompt).text, 'Continue');
    memory.remember('declared', 'ANONYMIZED_NOTE', provenance);
    assert.equal(memory.blank('declared'), false);
    assert.match(manager.withTopicMemory(session, prompt).text, /ANONYMIZED_NOTE/);
  } finally { memory.close(); }
});

test('SQLite unavailable leaves ordinary prompts unchanged', () => {
  const { memory, manager, session } = fixture();
  const absent = new TopicMemory(':memory:', {}, () => { throw new Error('missing'); });
  try {
    manager.contextMemory = absent;
    const prompt = { text: 'Continue', topic: 'a' };
    assert.equal(manager.withTopicMemory(session, prompt), prompt);
  } finally { memory.close(); absent.close(); }
});

test('new activity after the last handoff prevents master renewal', () => {
  const { memory, manager, session } = fixture();
  try {
    session.metrics.contextPct = 90;
    memory.trackEvent('a');
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' });
    assert.equal(session.sessionId, 'old');
    memory.compact('a', 'Covers the latest event', provenance, 1, memory.lastEvent('a'));
    manager.memoryTopic = 'a';
    manager.withTopicMemory(session, { text: 'Next', topic: 'b' });
    assert.equal(session.sessionId, 'fresh');
  } finally { memory.close(); }
});

test('a stale summary never reaches the prompt; structured state and recent messages remain available', () => {
  const { memory, manager, session } = fixture();
  try {
    memory.update('a', { objective: 'CURRENT_OBJECTIVE' }, provenance, 1);
    memory.remember('a', 'CURRENT_MESSAGE', provenance);
    const prompt = manager.withTopicMemory(session, { text: 'Continue', images: [], topic: 'a' });
    assert.doesNotMatch(prompt.text, /ANONYMIZED_A/);
    assert.match(prompt.text, /CURRENT_OBJECTIVE/);
    assert.match(prompt.text, /CURRENT_MESSAGE/);
    assert.match(prompt.text, /"summary_stale":true/);
    assert.match(prompt.text, /"compaction_required":true/);
    assert.equal(memory.get('a')?.summary, 'ANONYMIZED_A', 'historical state is preserved');
    memory.compact('a', 'CURRENT_SUMMARY', provenance, 2, memory.lastEvent('a'));
    const fresh = manager.withTopicMemory(session, { text: 'Continue', images: [], topic: 'a' });
    assert.match(fresh.text, /CURRENT_SUMMARY/);
    memory.compact('a', 'OLDER_SUMMARY', provenance, 3, memory.lastEvent('a'));
    memory.remember('a', 'LATER_MESSAGE', provenance);
    const later = manager.withTopicMemory(session, { text: 'Continue', images: [], topic: 'a' });
    assert.match(later.text, /LATER_MESSAGE/);
    assert.doesNotMatch(later.text, /OLDER_SUMMARY/, 'a note came after it');
  } finally { memory.close(); }
});

test('a handoff a note came after is signalled stale, not counted as sent, and the next one that covers everything is told', () => {
  const { memory, manager, session } = fixture();
  try {
    const prompt = { text: 'Work', images: [], topic: 'a' };
    const say = () => manager.withTopicMemory(session, { ...prompt, text: 'Next' }).text as string;
    assert.match(say(), /ANONYMIZED_A/, 'the first message carries the full packet');
    memory.compact('a', 'NEW_HANDOFF', provenance, 1, memory.lastEvent('a'));
    memory.remember('a', 'NOTE_AFTER_HANDOFF', provenance);
    const told = say();
    assert.match(told, /"summary_stale":true/, 'the newer handoff is signalled, not passed off as current');
    assert.doesNotMatch(told, /NEW_HANDOFF/, 'a handoff a note came after is not presented as current');
    assert.match(told, /NOTE_AFTER_HANDOFF/);
    assert.doesNotMatch(told, /"estimatedTokens"|ANONYMIZED_A|objective|decisions/, 'a delta only, never the state again');
    assert.equal(say(), 'Next', 'the signal is not repeated while nothing changes');
    memory.compact('a', 'COVERS_ALL', provenance, memory.get('a')!.version, memory.lastEvent('a'));
    const fresh = say();
    assert.match(fresh, /"delta":true/);
    assert.match(fresh, /COVERS_ALL/, 'once it covers everything, the handoff is told');
    assert.doesNotMatch(fresh, /"estimatedTokens"|"summary_stale"|ANONYMIZED_A|NEW_HANDOFF/, 'a delta only, never the state again');
  } finally { memory.close(); }
});

test('a handoff already stale in the first packet is not signalled a second time, and the next that covers everything is told', () => {
  const { memory, manager, session } = fixture();
  try {
    const prompt = { text: 'Work', images: [], topic: 'a' };
    const say = () => manager.withTopicMemory(session, { ...prompt, text: 'Next' }).text as string;
    memory.remember('a', 'NOTE_BEFORE', provenance);
    assert.match(say(), /"summary_stale":true/);
    memory.remember('a', 'NOTE_LATER', provenance);
    const next = say();
    assert.match(next, /NOTE_LATER/);
    assert.doesNotMatch(next, /"summary_stale"/, 'already signalled with the packet');
    memory.compact('a', 'COVERS_EVERYTHING', provenance, memory.get('a')!.version, memory.lastEvent('a'));
    assert.match(say(), /"summary":"COVERS_EVERYTHING"/, 'the handoff that covers everything is told, as a delta');
  } finally { memory.close(); }
});

test('a worker is told its own topic and may leave it out; without a topic it gets no memory section', () => {
  const { manager } = fixture();
  const linked = Object.assign(Object.create(SessionManager.prototype), { contextMemory: new TopicMemory(':memory:'), topics: { linkOf: (name: string) => (name === 'hub-w' ? 'topic-7' : undefined) } });
  assert.match(linked.memoryRules({ role: 'worker', name: 'hub-w' }), /topic-7/);
  assert.equal(linked.memoryRules({ role: 'worker', name: 'hub-other' }), '');
  assert.match(manager.memoryRules({ role: 'master', name: 'hub-maitre' }), /version and covered_event/);
  assert.equal(memoryTopicOf('worker', 'topic-7', undefined), 'topic-7');
  assert.throws(() => memoryTopicOf('worker', 'topic-7', 'topic-8'), /Your topic is topic-7/);
  assert.throws(() => memoryTopicOf('worker', undefined, 'topic-7'), /No topic is linked/);
  assert.throws(() => memoryTopicOf('master', undefined, undefined), /Name the topic/);
});

test('the memory packet goes once per conversation; later messages carry only the delta', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const prompt = { text: 'Work', images: [], topic: 'a' };
    const first = manager.withTopicMemory(session, prompt);
    assert.match(first.text, /ANONYMIZED_A/, 'the first message carries the full packet');
    assert.doesNotMatch(first.text, /"delta":true/);
    // Nothing changed: the next message carries no packet at all.
    const second = manager.withTopicMemory(session, { ...prompt, text: 'More work' });
    assert.equal(second.text, 'More work');
    // A note stored since: only the note comes, marked as a delta, not the whole state again.
    memory.remember('a', 'NEW_NOTE_ONLY', provenance);
    const third = manager.withTopicMemory(session, { ...prompt, text: 'Even more' });
    assert.match(third.text, /NEW_NOTE_ONLY/);
    assert.match(third.text, /"delta":true/);
    assert.doesNotMatch(third.text, /ANONYMIZED_A|objective|decisions/, 'nothing of the state, which did not change');
    // A state write: only the field that changed comes, still a delta.
    memory.update('a', { nextStep: 'NEXT_STEP_X', tasks: ['TASK_1', 'TASK_2'] }, provenance, memory.get('a')!.version);
    const fourth = manager.withTopicMemory(session, { ...prompt, text: 'Next' });
    assert.match(fourth.text, /NEXT_STEP_X/);
    assert.match(fourth.text, /"delta":true/);
    assert.doesNotMatch(fourth.text, /NEW_NOTE_ONLY|objective|provenance/);
    // A fresh conversation gets the full packet again (the summary is stale by then: the packet blanks it, as ever).
    session.sessionId = 'another-conversation';
    const fifth = manager.withTopicMemory(session, { ...prompt, text: 'Fresh' });
    assert.match(fifth.text, /"estimatedTokens"/, 'the full packet, not a delta');
    assert.match(fifth.text, /NEXT_STEP_X/);
    assert.doesNotMatch(fifth.text, /"delta":true/);
  } finally { memory.close(); }
});

test('in the middle of a turn a worker gets the new decisions and constraints only; the rest waits for a message at rest', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const say = () => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a' }).text as string;
    const seen = () => manager.memorySeen.get('master:a');
    const write = (patch: object) => memory.update('a', patch, provenance, memory.get('a')!.version);
    say();
    const before = seen();
    session.status = 'busy';
    assert.equal(say(), 'Go');
    write({ nextStep: 'LATER_STEP', objective: 'LATER_GOAL', tasks: ['LATER_TASK'] });
    memory.remember('a', 'LATER_NOTE', provenance);
    assert.equal(say(), 'Go', 'nothing it must know now');
    memory.decision('a', 'NEW_DECISION', provenance, memory.get('a')!.version);
    const decided = say();
    assert.match(decided, /"delta":true/);
    assert.match(decided, /NEW_DECISION/);
    assert.doesNotMatch(decided, /LATER_|"version"|"notes"|"constraints"/);
    assert.equal(visibleText(decided), 'Go');
    assert.equal(say(), 'Go', 'told once');
    write({ constraints: ['NEW_LIMIT'] });
    const limited = say();
    assert.match(limited, /NEW_LIMIT/);
    assert.doesNotMatch(limited, /LATER_|NEW_DECISION/);
    assert.deepEqual(seen(), before, 'nothing is counted as seen');
    session.status = 'idle';
    const rest = say();
    assert.match(rest, /LATER_STEP/);
    assert.match(rest, /LATER_GOAL/);
    assert.match(rest, /LATER_TASK/);
    assert.match(rest, /LATER_NOTE/);
    assert.doesNotMatch(rest, /NEW_DECISION|NEW_LIMIT/, 'told already');
    assert.notDeepEqual(seen(), before);
    assert.equal(say(), 'Go');
  } finally { memory.close(); }
});

test('a constraint lifted in the middle of a turn is told at once', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const say = () => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a' }).text as string;
    memory.update('a', { constraints: ['READ_ONLY_FOR_NOW', 'LOCAL_ONLY_AND_NOTHING_ELSE'] }, provenance, 1);
    say();
    session.status = 'busy';
    memory.update('a', { constraints: ['LOCAL_ONLY_AND_NOTHING_ELSE'], nextStep: 'LATER_STEP' }, provenance, 2);
    const lifted = say();
    assert.match(lifted, /"constraints":(\{"removed":\["READ_ONLY_FOR_NOW"\]\}|\["LOCAL_ONLY_AND_NOTHING_ELSE"\])/);
    assert.doesNotMatch(lifted, /LATER_STEP/);
    assert.equal(say(), 'Go', 'told once');
  } finally { memory.close(); }
});

test('a message that cuts the turn brings the whole memory, even before the end of that turn is heard', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const say = (more: object = {}) => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a', ...more }).text as string;
    say();
    session.status = 'busy';
    memory.update('a', { nextStep: 'LATER_STEP' }, provenance, 1);
    assert.equal(say(), 'Go');
    assert.match(say({ cut: true }), /LATER_STEP/);
    manager.forgetTold(Object.assign(session, { launchSeen: '', seen: '' }));
    assert.match(say({ cut: true }), /"estimatedTokens"/, 'the full packet when it has nothing yet');
  } finally { memory.close(); }
});

test('what a message that cuts the turn brought is not sent again with the next one', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const say = (more: object = {}) => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a', ...more }).text as string;
    const next = (what: string) => {
      session.status = 'busy';
      assert.equal(say(), 'Go', `${what}, at work`);
      session.status = 'idle';
      assert.equal(say(), 'Go', `${what}, at rest`);
      session.status = 'busy';
    };
    session.status = 'busy';
    assert.match(say({ cut: true }), /"estimatedTokens"/);
    next('the full packet');
    memory.update('a', { nextStep: 'LATER_STEP', constraints: ['LOCAL_ONLY'] }, provenance, 1);
    const changes = say({ cut: true });
    assert.match(changes, /LATER_STEP/);
    assert.match(changes, /LOCAL_ONLY/);
    assert.doesNotMatch(changes, /"estimatedTokens"/);
    next('the changes');
  } finally { memory.close(); }
});

test('a worker first told in the middle of a turn still gets the full packet at rest, even after a write of its own', () => {
  const { memory, manager, session } = fixture();
  try {
    session.role = 'worker';
    const say = () => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a' }).text as string;
    memory.update('a', { constraints: ['LIMIT_1'], nextStep: 'STEP_1' }, provenance, 1);
    memory.decision('a', 'DECISION_1', provenance, 2);
    session.queued = 1;
    const during = say();
    assert.match(during, /DECISION_1/);
    assert.match(during, /LIMIT_1/);
    assert.doesNotMatch(during, /STEP_1|"estimatedTokens"/);
    memory.decision('a', 'OWN_DECISION', provenance, 3);
    manager.sawMemory(session, 'a', true);
    assert.equal(say(), 'Go', 'what it wrote itself is not told');
    session.queued = 0;
    assert.match(say(), /"estimatedTokens"/, 'the full packet');
    assert.equal(say(), 'Go');
  } finally { memory.close(); }
});

test('a background task alone is no turn, and the master always gets the whole change', () => {
  const { memory, manager, session } = fixture();
  try {
    const say = () => manager.withTopicMemory(session, { text: 'Go', images: [], topic: 'a' }).text as string;
    say();
    memory.update('a', { nextStep: 'FOR_MASTER' }, provenance, 1);
    session.status = 'busy';
    assert.match(say(), /FOR_MASTER/);
    Object.assign(session, { role: 'worker', status: 'idle', background: ['npm run dev'] });
    memory.update('a', { nextStep: 'FOR_WORKER' }, provenance, 2);
    assert.match(say(), /FOR_WORKER/);
  } finally { memory.close(); }
});

test('an unrelated incoming topic cannot select a worker’s memory or advance the other topic', () => {
  const { manager, memory } = fixture();
  try {
    const worker = { id: 'worker-id', role: 'worker', name: 'hub-job', sessionId: 'conv' };
    const result = manager.withTopicMemory(worker, { text: 'Follow up', topic: 'b' });
    assert.match(result.text, /ANONYMIZED_A/);
    assert.doesNotMatch(result.text, /ANONYMIZED_B/);
    const before = memory.lastEvent('b');
    manager.trackTopicEvent(worker, 'b');
    assert.equal(memory.lastEvent('b'), before);
  } finally { memory.close(); }
});

test('naming an active worker on another topic grants explicit access without moving the mission', () => {
  const { manager, memory } = fixture();
  try {
    const name = 'hub-reports';
    const worker = { name, role: 'worker', inbox: {}, status: 'busy', background: [], pending: new Map(), turnOver: false };
    manager.sessions = new Map([['worker', worker]]);
    manager.topics = new TopicTracker(() => undefined);
    manager.changed = () => undefined;
    // What a write may go to now; what a session was on stays open to it too (topicMemoryTool.test.ts).
    const topicFor = (s: unknown, asked?: string) => {
      const caller = manager.memoryCaller(s);
      return memoryTopicOf('worker', caller.linked, asked, caller.listed);
    };
    const nameWorker = (id: string) => {
      manager.fileFrame([{ type: 'tool_use', name: 'mcp__hub__topic', input: { id, title: id, workers: [name] } }], []);
      manager.topics.end();
    };
    nameWorker('a');
    nameWorker('b');
    assert.equal(manager.topics.linkOf(name), 'a');
    const again = new TopicTracker(() => undefined);
    again.restore(JSON.parse(JSON.stringify(manager.topics.state('conv'))), 'conv');
    assert.equal(again.linkOf(name), 'a');
    assert.ok(again.get('b')?.workers.includes(name));
    again.replay([{ kind: 'topic', call: { id: 'b', title: 'B', workers: [name], awaiting: false, question: '' } }]);
    manager.topics = again;
    assert.equal(topicFor(worker), 'a');
    assert.equal(topicFor(worker, 'b'), 'b');
    memory.compact(topicFor(worker, 'b'), 'EXPLICIT', provenance, 1);
    assert.equal(memory.get('b')?.summary, 'EXPLICIT');
    assert.equal(memory.get(topicFor(worker))?.summary, 'ANONYMIZED_A');
    nameWorker('a');
    again.declare({ id: 'other', title: 'Other', workers: [], awaiting: false, question: '' });
    assert.throws(() => topicFor(worker, 'other'), /Your topic is a/);
    Object.assign(worker, { status: 'idle', turnOver: true });
    nameWorker('b');
    assert.equal(manager.topics.linkOf(name), 'b');
  } finally { memory.close(); }
});

test('what a session read or wrote itself is not sent back to it; a compaction or a resume brings the full packet again', () => {
  const { memory, manager, session } = fixture();
  try {
    const s = Object.assign(session, { name: 'hub-maitre', launchSeen: 'LAUNCH', seen: 'LATER' });
    const say = () => manager.withTopicMemory(s, { text: 'Go', images: [], topic: 'a' }).text as string;
    say();
    memory.update('a', { nextStep: 'READ_ALREADY' }, provenance, 1);
    manager.sawMemory(s, 'a');
    assert.equal(say(), 'Go', 'read since: nothing new');
    memory.remember('a', 'MY_OWN_NOTE', { ...provenance, actor: 'hub-maitre' });
    assert.equal(say(), 'Go', 'its own note');
    memory.remember('a', 'THEIR_NOTE', provenance);
    assert.match(say(), /"notes":\[\{"from":"WORKER_001","text":"THEIR_NOTE"\}\]/);
    memory.remember('a', 'WHILE_IT_WROTE', provenance);
    memory.update('a', { nextStep: 'MY_WRITE' }, provenance, 2);
    manager.sawMemory(s, 'a', true);
    const after = say();
    assert.match(after, /WHILE_IT_WROTE/, 'its write did not show it that note');
    assert.doesNotMatch(after, /MY_WRITE/);
    manager.forgetTold(s);
    manager.sawMemory(s, 'a', true);
    assert.match(say(), /"estimatedTokens"/, 'compacted: the full packet, even after a write');
    assert.equal(s.seen, 'LAUNCH', 'compacted: the team is compared with the launch prompt again');
    assert.equal(say(), 'Go');
    s.inbox = null;
    assert.match(say(), /"estimatedTokens"/, 'its process starts again: the full packet');
  } finally { memory.close(); }
});
