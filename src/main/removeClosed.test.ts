import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

// The sidebar's "Done" group cleared at once: only closed ad-hoc workers and instances go, in one update, and their
// worktrees are retired one after the other (each fetches its repo; git locks it).

interface Fake {
  id: string;
  name: string;
  cwd: string;
  role: 'master' | 'worker';
  roleId: string | null;
  instanceOf: string | null;
  inbox: object | null;
  status: string;
  tree: { state: string; kept: string[]; branch: string } | null;
  extraTrees: never[];
  keptInfo: never[];
  subagentTails: { stop(): void };
  procs: never[];
}
interface Inner {
  sessions: Map<string, Fake>;
  changed(): void;
  retire(s: Fake): Promise<string>;
}

function hub(space?: { removed(gone: { name: string; dirs: string[] }[]): Promise<void>; check(): Promise<void>; saving(err: unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-remove-'));
  const m = new SessionManager({
    cfg: loadConfig(dir, 'en'),
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: {} as CostLog,
    capabilities: async () => '',
    space,
  });
  const inner = m as unknown as Inner;
  const add = (id: string, more: Partial<Fake> = {}) => {
    const s: Fake = { id, name: id, cwd: join(dir, 'repo'), role: 'worker', roleId: null, instanceOf: null, inbox: null, status: 'exited', tree: null, extraTrees: [], keptInfo: [], subagentTails: { stop: () => undefined }, procs: [], ...more };
    inner.sessions.set(id, s);
    return s;
  };
  return { m, dir, inner, add, done: () => (m.killAll(), rmSync(dir, { recursive: true, force: true })) };
}

test('clearing the done sessions spares a worker at work, a permanent one asleep, an inbox; one update for the lot', () => {
  const { m, inner, add, done } = hub();
  try {
    for (const id of ['a', 'b', 'c']) add(id);
    add('busy', { status: 'busy' });
    add('post', { roleId: 'r-1' });
    add('inbox', { inbox: { close: () => undefined } });
    let updates = 0;
    inner.changed = () => void updates++;
    m.remove(['a', 'b', 'c', 'busy', 'post', 'inbox', 'unknown']);
    assert.deepEqual([...inner.sessions.keys()].filter((id) => id !== 'master'), ['busy', 'post', 'inbox']);
    assert.equal(updates, 1);
    m.remove(['busy']);
    assert.equal(updates, 1);
  } finally {
    done();
  }
});

test('their worktrees are retired one after the other, one that fails does not stop the next', async () => {
  const { m, inner, add, done } = hub();
  try {
    for (const id of ['a', 'b', 'c']) add(id, { tree: { state: 'active', kept: [], branch: id } });
    add('gone', { tree: { state: 'removed', kept: [], branch: 'gone' } });
    const order: string[] = [];
    let running = 0;
    let most = 0;
    inner.retire = async (s) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      order.push(s.id);
      running--;
      if (s.id === 'b') throw new Error('git refused');
      return '';
    };
    m.remove(['a', 'b', 'c', 'gone']);
    // A loaded machine stretches the 5 ms waits: the chain is given time, its order and its one-at-a-time are what count.
    for (let i = 0; i < 100 && order.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ['a', 'b', 'c']);
    assert.equal(most, 1);
  } finally {
    done();
  }
});

test('their scratch is told once their worktrees are gone: where it went, not where it was only', async () => {
  const told: { name: string; dirs: string[] }[] = [];
  const { m, dir, inner, add, done } = hub({ removed: async (gone) => void told.push(...gone), check: async () => undefined, saving: () => undefined });
  try {
    const tree = { state: 'active', kept: [], branch: 'a' } as NonNullable<Fake['tree']> & { scratch?: string[] };
    add('hub-a', { tree });
    add('hub-b');
    inner.retire = async () => {
      Object.assign(tree, { state: 'removed', scratch: ['/repo/.aibox/scratch/hub-a'] });
      return '';
    };
    m.remove(['hub-a', 'hub-b']);
    for (let i = 0; i < 100 && told.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    const own = (name: string) => join(dir, 'repo', '.aibox', 'scratch', name);
    assert.deepEqual(told.map((g) => g.dirs), [[own('hub-a'), '/repo/.aibox/scratch/hub-a'], [own('hub-b')]]);
  } finally {
    done();
  }
});
