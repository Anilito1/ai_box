import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

test('the usage count is on by default, can be switched off, and an odd value keeps it on', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-usage-cfg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = loadConfig(dir, 'en');
  assert.equal(cfg.usageStats, true);
  assert.equal(applyPatch(cfg, { usageStats: false }), null);
  assert.equal(cfg.usageStats, false);
  assert.equal(applyPatch(cfg, { usageStats: 'no' as unknown as boolean }), 'usageStats');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 2, usageStats: false }));
  assert.equal(loadConfig(dir, 'en').usageStats, false);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;

test('the master alone can read the counts, over 30 days unless it asks for fewer', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-usage-tool-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const asked: number[] = [];
  const hub = (uiUsage?: (days: number) => Promise<string>): Internal => {
    const cfg = loadConfig(dir, 'en');
    cfg.workspaces = [work];
    return new SessionManager({
      cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub, uiUsage,
      sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, append: () => undefined } as unknown as CostLog, capabilities: async () => '',
    });
  };
  const m = hub(async (days) => (asked.push(days), '{"clicks":{}}'));
  const without = hub();
  t.after(() => (m.killAll(), without.killAll(), rmSync(dir, { recursive: true, force: true })));
  const named = (on: Internal, role: string) => on.hubTools(on.create(`id-${role}`, role, role, '', work, '', null)).find((x: Internal) => x.name === 'ui_usage');
  assert.equal(named(m, 'worker'), undefined);
  assert.equal(named(without, 'master'), undefined);
  const tool = named(m, 'master');
  assert.equal((await tool.handler({}, {})).content[0].text, '{"clicks":{}}');
  await tool.handler({ days: 7 }, {});
  assert.deepEqual(asked, [30, 7]);
});
