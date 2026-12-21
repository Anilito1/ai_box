import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepAlive, KEEP_ALIVE_EVERY_MS, KEEP_ALIVE_MAX_PINGS, KEEP_ALIVE_MIN_TOKENS, KEEP_ALIVE_TOO_LATE_MS, KEEP_ALIVE_USER_RECENT_MS, pingRead, programStamp, sameProgram, type KeepAliveState } from './keepAlive';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const master = (over: Partial<KeepAliveState> = {}): KeepAliveState => ({ role: 'master', warmAt: NOW, pings: 0, contextTokens: 400_000, ...over });

test('a ping goes out between 45 and 55 minutes after the last read', () => {
  assert.equal(keepAlive(master(), NOW + 10 * MIN), 'wait');
  assert.equal(keepAlive(master(), NOW + KEEP_ALIVE_EVERY_MS - 1), 'wait');
  assert.equal(keepAlive(master(), NOW + KEEP_ALIVE_EVERY_MS), 'ping');
  assert.equal(keepAlive(master(), NOW + KEEP_ALIVE_TOO_LATE_MS - 1), 'ping');
});

test('later than that the cache may be gone: no ping pays the full write for nothing', () => {
  assert.equal(keepAlive(master(), NOW + KEEP_ALIVE_TOO_LATE_MS), 'expired');
  assert.equal(keepAlive(master({ warmAt: 0 }), NOW), 'expired');
});

test('a pause that outlasts its pings is left to expire: the master last, a post after one ping', () => {
  const at = NOW + KEEP_ALIVE_EVERY_MS;
  assert.equal(keepAlive(master({ pings: KEEP_ALIVE_MAX_PINGS.worker }), at), 'ping');
  assert.equal(keepAlive(master({ role: 'worker', pings: KEEP_ALIVE_MAX_PINGS.worker, hubActiveAt: NOW + MIN }), at), 'spent');
  assert.equal(keepAlive(master({ pings: KEEP_ALIVE_MAX_PINGS.master }), at), 'spent');
  for (const role of ['post', 'instance'] as const) {
    assert.equal(keepAlive(master({ role, hubActiveAt: NOW + MIN }), at), 'ping');
    assert.equal(keepAlive(master({ role, pings: 1, hubActiveAt: NOW + MIN }), at), 'spent');
  }
});

test('a small conversation is not worth a process', () => {
  assert.equal(keepAlive(master({ contextTokens: KEEP_ALIVE_MIN_TOKENS - 1 }), NOW + KEEP_ALIVE_EVERY_MS), 'small');
  assert.equal(keepAlive(master({ contextTokens: KEEP_ALIVE_MIN_TOKENS }), NOW + KEEP_ALIVE_EVERY_MS), 'ping');
});

test('a ping that wrote the context instead of reading it found the cache cold', () => {
  assert.equal(pingRead({ read: 380_000, written: 4_000 }), true);
  assert.equal(pingRead({ read: 12_800, written: 370_000 }), false);
  assert.equal(pingRead({ read: 0, written: 0 }), false);
});

test('a ping starts only the Claude Code the session was launched with', () => {
  const stat = (size: number, mtimeMs: number) => () => ({ size, mtimeMs });
  const launched = programStamp('C:/claude.exe', stat(200, 1_700_000_000_123.4));
  assert.equal(launched, '200:1700000000123');
  assert.equal(sameProgram(launched, programStamp('C:/claude.exe', stat(200, 1_700_000_000_123.4))), true);
  // Updated in place: another size or date.
  assert.equal(sameProgram(launched, programStamp('C:/claude.exe', stat(210, 1_800_000_000_000))), false);
  // Gone, or never told: no ping.
  const gone = programStamp('C:/claude.exe', () => {
    throw new Error('ENOENT');
  });
  assert.equal(gone, '');
  assert.equal(sameProgram(launched, gone), false);
  assert.equal(sameProgram('', ''), false);
  // The SDK's own program changes only with the app, which restarts the hub.
  assert.equal(sameProgram(programStamp('', stat(0, 0)), 'bundled'), true);
});

test('the gate: a worker is not pinged while the hub has been quiet since its last read; the master still is', () => {
  const at = NOW + KEEP_ALIVE_EVERY_MS;
  // No activity anywhere since the conversation's last read: a night of pings keeps warm what nothing will read.
  assert.equal(keepAlive(master({ role: 'worker', hubActiveAt: NOW }), at), 'quiet');
  assert.equal(keepAlive(master({ role: 'post', hubActiveAt: 0 }), at), 'quiet');
  assert.equal(keepAlive(master({ role: 'worker' }), at), 'quiet', 'never active: quiet');
  // Another session made a request since: the hub is in use, the ping goes out.
  assert.equal(keepAlive(master({ role: 'worker', hubActiveAt: NOW + 10 * MIN }), at), 'ping');
  // The master is the exception: the user comes back to it from most pauses.
  assert.equal(keepAlive(master({ hubActiveAt: NOW }), at), 'ping');
  // The gate never overrides the other verdicts.
  assert.equal(keepAlive(master({ role: 'worker', hubActiveAt: NOW, contextTokens: 10 }), at), 'small');
  assert.equal(keepAlive(master({ role: 'worker', hubActiveAt: NOW, pings: 4 }), at), 'spent');
});

test('a cap the user set replaces the role figure: fewer pings, more, or none at all', () => {
  const due = NOW + KEEP_ALIVE_EVERY_MS;
  assert.equal(keepAlive(master({ pings: 3, maxPings: 3 }), due), 'spent');
  assert.equal(keepAlive(master({ pings: 2, maxPings: 3 }), due), 'ping');
  assert.equal(keepAlive(master({ pings: KEEP_ALIVE_MAX_PINGS.master, maxPings: 15 }), due), 'ping');
  assert.equal(keepAlive(master({ maxPings: 0 }), due), 'spent');
  assert.equal(keepAlive(master({ role: 'post', pings: 1, maxPings: 2, hubActiveAt: NOW + 1 }), due), 'ping');
});

test('the master kept warm only while the user wrote within the hour', () => {
  const due = NOW + KEEP_ALIVE_EVERY_MS;
  assert.equal(keepAlive(master({ userWroteAt: due - KEEP_ALIVE_USER_RECENT_MS + 1 }), due), 'ping');
  assert.equal(keepAlive(master({ userWroteAt: due - KEEP_ALIVE_USER_RECENT_MS }), due), 'quiet');
  assert.equal(keepAlive(master({ userWroteAt: 0 }), due), 'quiet', 'never written since the hub started');
  assert.equal(keepAlive(master(), due), 'ping', 'mode off: pinged through any pause, as before');
  // The second ping of a pause is always more than an hour after the user's message: one ping per message at most.
  assert.equal(keepAlive(master({ warmAt: due, pings: 1, userWroteAt: NOW - MIN }), due + KEEP_ALIVE_EVERY_MS), 'quiet');
  assert.equal(keepAlive(master({ role: 'worker', userWroteAt: 0, hubActiveAt: NOW + 1 }), due), 'ping', 'only the master');
});
