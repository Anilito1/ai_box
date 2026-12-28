import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { claudeAdapter } from './providers/claude/adapter';
import { SessionManager } from './sessions';
import type { KeepAliveResult, LaunchSpec } from './providers/types';
import { KEEP_ALIVE_EVERY_MS } from '../shared/keepAlive';

// The keep-alive's cost is the ping's own, never the forked conversation's whole history; and a quiet hub is not
// pinged at all (the gate). The adapter's keepAlive is replaced for the test: no program runs.

interface Inner {
  create(id: string, role: string, name: string, mission: string, cwd: string, model: string, effort: null): Record<string, unknown>;
  keepWarm(): void;
}

async function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-keepwarm-'));
  const cfg = loadConfig(dir, 'en');
  const log = new CostLog(dir);
  const mgr = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '',
    mcpHub: {} as McpHub, sessionEnv: () => ({ set: {}, unset: [] }), persist() {}, costLog: log,
    capabilities: async () => '',
  });
  const inner = mgr as unknown as Inner;
  const s = inner.create('w', 'worker', 'hub-w', '', dir, '', null) as Record<string, unknown>;
  const now = Date.now();
  Object.assign(s, {
    runAccount: 'default', started: true, status: 'idle', sessionId: 'conv-1',
    warmSpec: { role: 'worker', model: 'claude-opus-5-5', executable: '', conversation: { id: 'conv-1', resume: true } } as unknown as LaunchSpec,
    warmAt: now - KEEP_ALIVE_EVERY_MS - 1000, pings: 0, pinging: false, warmProgram: 'bundled',
    heardAt: now, askedAt: now, activeAt: now,
    metrics: { contextTokens: 400_000, contextSize: 1_000_000, contextPct: 40, costUsd: 5 },
    usageSeen: { cost: 5, models: { 'claude-opus-5-5': { cost: 5, input: 100_000, output: 10_000, cacheRead: 300_000, cacheWrite: 0 } } },
  });
  return { mgr, inner, s, log, dir, now };
}

test('a ping logs its own delta, not the forked conversation\'s cumulative totals', async () => {
  const { inner, s, log, dir, mgr } = await hub();
  const real = claudeAdapter.keepAlive!;
  // The fork's result carries the whole history plus the ping's own read (10k) and reply (20 tokens).
  claudeAdapter.keepAlive = async () => ({
    read: 310_000, written: 4_000,
    totals: { cost: 5.02, models: { 'claude-opus-5-5': { cost: 5.02, input: 100_000, output: 10_020, cacheRead: 310_000, cacheWrite: 0 } } },
  } as KeepAliveResult);
  try {
    inner.keepWarm();
    await new Promise((r) => setTimeout(r, 20));
    const records = await log.read(0, Date.now() + 1);
    assert.equal(records.length, 1);
    const [ping] = records;
    assert.equal(ping.kind, 'keepAlive');
    assert.deepEqual(ping.models['claude-opus-5-5'], { cost: 0.02, input: 0, output: 20, cacheRead: 10_000, cacheWrite: 0 }, 'the ping alone: not 310k of cache and $5.02 again');
    // The fork counts a little less than the session did: nothing certain, so nothing is logged.
    Object.assign(s, { usageSeen: { cost: 5.1, models: { 'claude-opus-5-5': { cost: 5.1, input: 100_000, output: 10_100, cacheRead: 300_000, cacheWrite: 0 } } }, warmAt: Date.now() - KEEP_ALIVE_EVERY_MS - 1000, pings: 0, heardAt: Date.now(), askedAt: Date.now() });
    inner.keepWarm();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await log.read(0, Date.now() + 1)).length, 1, 'lower totals: the history is not counted again');
    // Nothing known of the conversation's totals: nothing is logged rather than the whole history.
    Object.assign(s, { usageSeen: null, warmAt: Date.now() - KEEP_ALIVE_EVERY_MS - 1000, pings: 0, heardAt: Date.now(), askedAt: Date.now() });
    inner.keepWarm();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await log.read(0, Date.now() + 1)).length, 1, 'no baseline: no cost invented');
  } finally {
    claudeAdapter.keepAlive = real;
    mgr.killAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the gate: a hub quiet since the worker\'s last read gets no ping', async () => {
  const { inner, s, log, dir, mgr, now } = await hub();
  const real = claudeAdapter.keepAlive!;
  let pings = 0;
  claudeAdapter.keepAlive = async () => { pings++; return { read: 310_000, written: 4_000, totals: { cost: 5.02, models: {} } } as KeepAliveResult; };
  try {
    // The worker's own last read is the hub's last activity: nothing since.
    Object.assign(s, { heardAt: s.warmAt, askedAt: s.warmAt });
    inner.keepWarm();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pings, 0, 'a night of pings on a worker nobody comes back to');
    assert.equal((await log.read(0, Date.now() + 1)).length, 0);
    // Another session made a request since: the ping goes out.
    const other = inner.create('x', 'worker', 'hub-x', '', dir, '', null) as Record<string, unknown>;
    Object.assign(other, { heardAt: now, askedAt: now });
    inner.keepWarm();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pings, 1);
  } finally {
    claudeAdapter.keepAlive = real;
    mgr.killAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
