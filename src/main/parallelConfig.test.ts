import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPatch, loadConfig, saveConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import type { McpHub } from './mcpHub';
import { masterPrompt } from './prompts';
import { Inbox } from './providers/inbox';
import { SessionManager } from './sessions';

const withDir = (fn: (dir: string, file: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-parallel-'));
  try {
    fn(dir, join(dir, 'config.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('limits saved by an older version stay as they are', () =>
  withDir((dir, file) => {
    writeFileSync(file, JSON.stringify({ version: 3, parallel: { perPost: 5, maxWorkers: 20 } }));
    assert.deepEqual(loadConfig(dir, 'fr').parallel, { perPost: 5, maxWorkers: 20 });
  }));

test('"no limit" is saved and read back, over numbers an older version accepts', () =>
  withDir((dir, file) => {
    const cfg = loadConfig(dir, 'fr');
    assert.equal(applyPatch(cfg, { parallel: { perPost: 0, maxWorkers: 0 } }), null);
    saveConfig(dir, cfg);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).parallel, { perPost: 5, maxWorkers: 20, unlimited: ['perPost', 'maxWorkers'] });
    assert.deepEqual(loadConfig(dir, 'fr').parallel, { perPost: 0, maxWorkers: 0 });
    assert.equal(applyPatch(cfg, { parallel: { perPost: 6, maxWorkers: 0 } }), 'parallel');
  }));

test('the master reads each limit, or that there is none', () =>
  withDir((dir) => {
    const cfg = loadConfig(dir, 'fr');
    const read = (l: 'fr' | 'en', perPost: number, maxWorkers: number) => {
      setLang(l);
      cfg.parallel = { perPost, maxWorkers };
      return masterPrompt(cfg);
    };
    assert.match(read('fr', 5, 20), /5 instances par poste au plus.*20 workers actifs en tout/);
    assert.match(read('fr', 0, 0), /instances par poste sans limite.*workers actifs sans limite de nombre/);
    assert.match(read('en', 5, 0), /at most 5 instances per post.*no limit on the workers running/);
    assert.doesNotMatch(read('en', 0, 0), /\b0 (instances|workers)/);
    assert.doesNotMatch(read('fr', 0, 0), /\b0 (instances|workers)/);
  }));

test('45 workers running: refused at 20, not without a limit, and all of them listed', () =>
  withDir((dir) => {
    setLang('en');
    const cfg = loadConfig(dir, 'en');
    const work = join(dir, 'work');
    mkdirSync(work);
    cfg.workspaces = [work];
    const m = new SessionManager({
      cfg,
      dataDir: dir,
      executable: () => '',
      codexExecutable: () => '',
      geminiExecutable: () => '',
      mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }),
      persist: () => undefined,
      costLog: {} as CostLog,
      capabilities: async () => '',
    });
    const inner = m as unknown as {
      create(id: string, role: string, name: string, mission: string, cwd: string, model: string, effort: null): { inbox: unknown; status: string; name: string };
      uniqueName(raw: string): string;
      overCap(post: string | null): string;
      listWorkers(): string;
    };
    try {
      for (let i = 0; i < 45; i++) Object.assign(inner.create(`w-${i}`, 'worker', inner.uniqueName('job'), 'x', work, '', null), { inbox: new Inbox(), status: 'idle' });
      cfg.parallel = { perPost: 5, maxWorkers: 20 };
      assert.match(inner.overCap(null), /^20 workers are running/);
      cfg.parallel = { perPost: 5, maxWorkers: 0 };
      assert.equal(inner.overCap(null), '');
      assert.equal(new Set(inner.listWorkers().match(/hub-job(-\d+)?/g)).size, 45);
    } finally {
      m.killAll();
    }
  }));
