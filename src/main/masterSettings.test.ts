import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig, masterCwd } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

test('a new effort for the master in Settings leaves the model picked in its composer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-master-settings-'));
  try {
    const cfg = loadConfig(dir, 'en');
    const manager = new SessionManager({ cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub, sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: {} as CostLog, capabilities: async () => '' });
    const inner = manager as unknown as { create(id: string, role: string, name: string, mission: string, cwd: string, model: string, effort: string | null): { fixedModel: string; fixedEffort: string | null } };
    cfg.master = { ...cfg.master, model: 'opus', effort: 'high' };
    const s = inner.create('master', 'master', 'Master', '', masterCwd(cfg), 'opus', 'high');
    manager.setModel('master', 'sonnet');

    let before = { model: cfg.master.model, effort: cfg.master.effort };
    cfg.master = { ...cfg.master, effort: 'xhigh' };
    manager.updateMaster(before);
    assert.deepEqual([s.fixedModel, s.fixedEffort], ['sonnet', 'xhigh']);

    before = { model: cfg.master.model, effort: cfg.master.effort };
    cfg.master = { ...cfg.master, model: 'fable' };
    manager.updateMaster(before);
    assert.deepEqual([s.fixedModel, s.fixedEffort], ['fable', 'xhigh'], 'a model changed in Settings applies');
    manager.killAll();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
