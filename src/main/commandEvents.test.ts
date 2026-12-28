import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

test('a push, a deploy and failed tests are told as they happen, whatever name the step shows', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-events-'));
  const m = new SessionManager({
    cfg: loadConfig(dir, 'en'),
    dataDir: dir,
    executable: () => '',
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: () => ({ set: {}, unset: [] }),
    persist: () => undefined,
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog,
    capabilities: async () => '',
  });
  t.after(() => {
    m.killAll();
    rmSync(dir, { recursive: true, force: true });
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inner = m as any;
  const s = inner.create('w-1', 'worker', 'hub-x', 'Fix', dir, '', null);
  s.query = { close: () => undefined };
  const seen: string[] = [];
  m.on('event', (_id: string, kind: string) => seen.push(kind));
  const run = (id: string, command: string, content: string) => {
    inner.onEvent(s, s.query, { type: 'assistant', id: `a-${id}`, blocks: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], error: '', contextTokens: 0 });
    inner.onEvent(s, s.query, { type: 'toolResults', blocks: [{ type: 'tool_result', tool_use_id: id, content }] });
  };
  run('1', 'git push origin next', 'a1b2c3..d4e5f6 next -> next');
  run('2', 'npm run deploy', 'Done');
  run('3', "/bin/zsh -lc 'npm test'", 'Tests 2 failed | 3 passed');
  s.query = null;
  assert.deepEqual(seen.filter((k) => ['pushed', 'deployed', 'tests_failed'].includes(k)), ['pushed', 'deployed', 'tests_failed']);
});
