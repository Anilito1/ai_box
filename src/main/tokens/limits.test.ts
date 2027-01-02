import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonAccount } from '../../shared/accounts';
import { loadConfig } from '../config';
import { CostLog } from '../costLog';
import type { McpHub } from '../mcpHub';
import { PriceBook } from '../providers/pricing';
import { SessionManager } from '../sessions';
import { dropFolder } from '../testFolder';

test("the token screen is given Claude's plan limits, never another provider's", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-tokens-limits-'));
  const cfg = loadConfig(dir, 'en');
  cfg.accounts = [{ id: 'a-gpt00001', kind: 'openai', name: 'GPT', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: false }];
  const mgr = new SessionManager({
    cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '',
    mcpHub: {} as McpHub, sessionEnv: () => ({ set: {}, unset: [] }), persist() {}, costLog: new CostLog(dir), prices: new PriceBook(join(dir, 'prices.json')),
    capabilities: async () => '',
  });
  const inner = mgr as unknown as { create(...args: unknown[]): { usageAccount: string }; usage: Map<string, unknown> };
  try {
    inner.create('master', 'master', 'hub-maitre', '', dir, '', null).usageAccount = 'a-gpt00001';
    inner.usage.set('a-gpt00001', { limits: { fiveHourPct: 90 } });
    assert.equal(mgr.tokenRoster().limits, null, 'the ChatGPT figures are not Claude’s');
    inner.usage.set(canonAccount('default', ''), { limits: { fiveHourPct: 12 } });
    assert.equal(mgr.tokenRoster().limits?.fiveHourPct, 12);
  } finally {
    // Its memory is a database it keeps open: Windows removes no folder that holds one.
    mgr.killAll();
    await dropFolder(dir);
  }
});
