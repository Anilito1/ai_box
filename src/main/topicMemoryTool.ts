import { z } from 'zod';
import { check, memoryTopicOf, type Provenance, type TopicMemory } from './topicMemory';

// The `topic_memory` tool, without the session that calls it (sessions.ts): its arguments and what each one does.

const SOURCE_KEPT = 160;

export const memoryShape = {
  topic: z.string().optional(),
  action: z.enum(['read', 'update', 'decision', 'remember', 'compact']).optional(),
  version: z.number().int().nonnegative().optional(), covered_event: z.number().int().nonnegative().optional(),
  source: z.string().max(12000).optional(),
  anonymized: z.literal(true).optional(), text: z.string().max(12000).optional(), supersedes: z.string().optional(),
  state: z.object({ objective: z.string().max(2000).optional(), summary: z.string().max(6000).optional(),
    constraints: z.array(z.string().max(1000)).max(30).optional(), tasks: z.array(z.string().max(500)).max(30).optional(),
    blockers: z.array(z.string().max(500)).max(20).optional(), artifacts: z.array(z.string().max(500)).max(30).optional(),
    nextStep: z.string().max(1000).optional() }).optional(),
};
export type MemoryArgs = z.infer<z.ZodObject<typeof memoryShape>>;

/** The session that calls, as the hub knows it. */
export interface MemoryCaller {
  id: string;
  name: string;
  role: 'master' | 'worker';
  /** A worker's mission topic. */
  linked: string | undefined;
  /** The topic tool names this session on the topic. */
  listed: (topic: string) => boolean;
  declared: (topic: string) => boolean;
  /** What this session last saw of a topic. */
  seen: (topic: string) => { version: number; event: number } | undefined;
  /** The answer holds the topic as it is now; `wrote`: after a write, not a read. */
  saw: (topic: string, wrote: boolean) => void;
}

/** Runs one call of the tool; a thrown error is what the model reads, and says what to send instead. */
export function memoryCall(memory: TopicMemory, caller: MemoryCaller, args: MemoryArgs): string {
  // A call with nothing in it reads: a model that was not given the schema yet makes one.
  const writes = args.state || args.text || args.supersedes;
  if (!args.action && writes) throw new Error('Name the action: update, decision, remember or compact');
  const action = args.action ?? 'read';
  const sqlite = memory.status.mode === 'sqlite';
  const valid = (id: string) => /^[a-zA-Z0-9:_./-]{1,160}$/.test(id);
  const known = (id: string) => sqlite && valid(id) && (!!memory.get(id) || caller.declared(id));
  // Any topic that exists is open to read; to write, only the mission's, or one the session is or was on.
  const open = (id: string) => (action === 'read' ? known(id) : caller.listed(id) || (sqlite && valid(id) && memory.joined(caller.id, id)));
  if (caller.role === 'worker' && action === 'read' && args.topic && args.topic !== caller.linked && !open(args.topic)) {
    throw new Error(`Unknown topic "${args.topic}": nothing is stored under it.${caller.linked ? ` Yours is ${caller.linked}: leave topic out to read it.` : ''}`);
  }
  const topic = memoryTopicOf(caller.role, caller.linked, args.topic, open);
  if (!sqlite) return JSON.stringify(memory.status);
  // What a worker is on, it keeps once its mission moves on.
  if (caller.role === 'worker' && (topic === caller.linked || (action !== 'read' && caller.listed(topic)))) memory.join(caller.id, topic);
  if (action === 'read') {
    caller.saw(topic, false);
    return JSON.stringify({ lastEvent: memory.lastEvent(topic), packet: memory.get(topic) ? memory.packet(topic) : null, pressure: memory.pressure(topic) });
  }
  if (args.anonymized !== true) throw new Error('Anonymize first, then pass anonymized: true. Check what you write holds no client data or secret, then send the same call with anonymized: true.');
  // A user decision names the message it comes from; the session's own notes are its own.
  if (action === 'decision' && !args.source) throw new Error('A decision needs its source: the user message it comes from');
  const whole: Provenance = { actor: caller.name, source: args.source ?? caller.name, anonymized: true };
  // The whole quotation is checked for secrets, its start is what is kept.
  check({}, whole);
  const provenance: Provenance = { ...whole, source: whole.source.slice(0, SOURCE_KEPT) };
  // A worker's topic is its own (memoryTopicOf); the master's is one the topic tool declared, or one with a memory.
  if (caller.role !== 'worker' && !known(topic)) throw new Error(`Unknown topic "${topic}": declare it with the topic tool first, or pass the id of a declared one`);
  if (action === 'remember') return JSON.stringify(memory.remember(topic, args.text ?? '', provenance));
  // Left out, covered_event is what this session last saw of the topic (its read, the packet the hub gave it, its
  // own last write): the notes other sessions stored since are told back with the handoff, never a refusal. A
  // decision or a handoff only adds to the latest state, from any version read before; an update replaces fields,
  // so it goes through from an older version only when none of those fields changed since.
  const seen = caller.seen(topic);
  const current = memory.get(topic)?.version ?? 0;
  const covered = args.covered_event ?? seen?.event ?? memory.lastEvent(topic);
  // A write counts as a read of the topic up to now: the notes it had not seen come back with it, or it would
  // never see them.
  const unseen = memory.notesAfter(topic, covered, caller.name).map(({ note }) => ({ from: note.provenance.actor, text: note.text }));
  const written = (result: object) => {
    caller.saw(topic, true);
    return JSON.stringify(unseen.length && !('notes_since_read' in result) ? { ...result, notes_since_read: unseen } : result);
  };
  if (action === 'decision') return written(memory.decision(topic, args.text ?? '', provenance, args.version ?? current, args.supersedes));
  if (action === 'compact') return written(memory.compact(topic, args.text ?? args.state?.summary ?? '', provenance, args.version, covered));
  return written(memory.update(topic, args.state ?? {}, provenance, args.version ?? seen?.version ?? current));
}
