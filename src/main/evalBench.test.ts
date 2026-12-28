import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { staticChecks } from '../../scripts/eval/static.mjs';
import * as team from '../shared/team';
import { fullWindow, launchSettings, WORKER_WINDOW } from './providers/claude/adapter';

// The prompt bench (npm run eval) costs plan usage, so it runs seldom: what it checks without a model is checked here.

test("the bench's launch settings check passes on this tree, and sees a wrong window", () => {
  const h = { launchSettings, fullWindow, workerWindow: WORKER_WINDOW, renewal: team };
  assert.deepEqual(staticChecks(h), []);
  assert.match(staticChecks({ ...h, workerWindow: WORKER_WINDOW + 1 }).join(), /worker autoCompactWindow/);
  assert.match(staticChecks({ ...h, launchSettings: () => ({ autoCompactWindow: 200_000 }) }).join(), /user's own conversation/);
});

test('every scenario of the bench has its own name, messages and readable expectations', () => {
  const { scenarios } = JSON.parse(readFileSync('scripts/eval/scenarios.json', 'utf8')) as {
    scenarios: { id: string; messages: string[]; expect: { anyCall?: Spec[]; allCalls?: Spec[]; text?: string } }[];
  };
  assert.equal(new Set(scenarios.map((s) => s.id)).size, scenarios.length);
  for (const { id, messages, expect } of scenarios) {
    assert.ok(messages.length > 0, id);
    assert.ok(Object.keys(expect).length > 0, id);
    for (const spec of [...(expect.anyCall ?? []), ...(expect.allCalls ?? [])]) {
      new RegExp(spec.tool);
      for (const set of [spec.input ?? {}].flat()) for (const pattern of Object.values(set)) new RegExp(pattern);
    }
    if (expect.text) new RegExp(expect.text);
  }
});

interface Spec {
  tool: string;
  input?: Record<string, string> | Record<string, string>[];
}
