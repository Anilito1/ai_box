import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SnapshotReceiver, SnapshotSender } from './snapshotWire';
import type { ClosedDecision, DecisionCard } from './decisions';
import type { ServiceView } from './services';
import type { HubSnapshot, SessionView } from './types';

const session = (id: string, extra: object = {}) => ({ id, name: id, status: 'idle', background: [], ...extra }) as unknown as SessionView;
const decisions: DecisionCard[] = [], closedDecisions: ClosedDecision[] = [];
const snapshot = (...sessions: SessionView[]) => ({ sessions, topics: [], decisions, closedDecisions, services: [] }) as unknown as HubSnapshot;

test('only the sessions that changed travel, and the page ends with the whole hub', () => {
  const sender = new SnapshotSender(), receiver = new SnapshotReceiver();
  const first = receiver.take(sender.full(snapshot(session('a'), session('b'))))!;
  const wire = sender.changed(snapshot(session('a'), session('b', { status: 'busy' }), session('c')));
  assert.deepEqual(wire.sessions.map((s) => (typeof s === 'string' ? s : s.id + '!')), ['a', 'b!', 'c!']);
  const next = receiver.take(structuredClone(wire))!;
  assert.deepEqual(next.sessions.map((s) => [s.id, s.status]), [['a', 'idle'], ['b', 'busy'], ['c', 'idle']]);
  assert.equal(next.sessions[0], first.sessions[0], 'an untouched session is the very same object');
});

test('a list the hub changed in place travels', () => {
  const sender = new SnapshotSender();
  const background: unknown[] = [];
  sender.full(snapshot(session('a', { background })));
  background.push({ id: 'job' });
  assert.equal(typeof sender.changed(snapshot(session('a', { background }))).sessions[0], 'object');
});

test('a value that went away travels, a session that left is forgotten, an order that changed is kept', () => {
  const sender = new SnapshotSender(), receiver = new SnapshotReceiver();
  receiver.take(sender.full(snapshot(session('a', { error: 'x' }), session('b'))));
  const next = receiver.take(sender.changed(snapshot(session('b'), session('a'))))!;
  assert.deepEqual(next.sessions.map((s) => [s.id, 'error' in s]), [['b', false], ['a', false]]);
  receiver.take(sender.changed(snapshot(session('b'))));
  assert.equal(typeof sender.changed(snapshot(session('b'), session('a'))).sessions[1], 'object');
});

test('the services travel only when one changed, and the page keeps the ones it has', () => {
  const sender = new SnapshotSender(), receiver = new SnapshotReceiver();
  const service = { id: 's1', state: 'queued' } as unknown as ServiceView;
  const hub = (services: ServiceView[], status = 'idle') => ({ ...snapshot(session('a', { status })), services });
  const first = receiver.take(sender.full(hub([service])))!;
  const wire = sender.changed(hub([{ ...service }], 'busy'));
  assert.ok(!('services' in wire), 'a session at work does not send them again');
  assert.equal(receiver.take(structuredClone(wire))!.services, first.services);
  // Changed in place by the hub: it travels.
  service.state = 'running';
  assert.deepEqual(receiver.take(sender.changed(hub([service])))!.services.map((v) => v.state), ['running']);
  assert.deepEqual(receiver.take(sender.changed(hub([])))!.services, []);
  assert.equal(new SnapshotReceiver().take({ ...sender.changed(hub([])), sessions: [] }), null, 'a page that never got them asks for all of it');
});

test('a page that just loaded gets everything, and says when it is missing a session', () => {
  const sender = new SnapshotSender();
  sender.full(snapshot(session('a')));
  const fresh = new SnapshotReceiver();
  assert.equal(fresh.take(sender.changed(snapshot(session('a')))), null);
  assert.equal(fresh.take(sender.full(snapshot(session('a'))))?.sessions[0].id, 'a');
});

test('the decisions queue travels when a card changed, and to a page that just loaded', () => {
  const sender = new SnapshotSender(), receiver = new SnapshotReceiver();
  const first = receiver.take(structuredClone(sender.full(snapshot(session('a')))))!;
  const still = sender.changed(snapshot(session('a', { status: 'busy' })));
  assert.ok(!('decisions' in still) && !('closedDecisions' in still));
  // The very same arrays: the table knows nothing changed.
  assert.equal(receiver.take(structuredClone(still))!.decisions, first.decisions);
  const more = [{ id: 1 }] as unknown as DecisionCard[];
  assert.deepEqual(receiver.take(structuredClone(sender.changed({ ...snapshot(session('a')), decisions: more })))!.decisions, more);
  assert.equal(new SnapshotReceiver().take(sender.changed({ ...snapshot(), decisions: more })), null);
  assert.ok('decisions' in sender.full({ ...snapshot(session('a')), decisions: more }));
});
