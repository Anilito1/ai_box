import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { loadConfig } from './config';
import { ClaudeProcess } from './providers/claude/adapter';
import { claudeStatus, claudeVersion } from './providers/claude/cli';
import type { AgentEvent } from './providers/types';

// A test instance's agents: the hub drives them like Claude Code, and nothing is sent.
const STAND_IN = resolve('scripts/stand-in-claude.mjs');

test('the stand-in takes a message like Claude Code, answers one line at no cost and writes no conversation', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hub-stand-in-'));
  try {
    const prompt = (async function* () {
      yield { type: 'user' as const, message: { role: 'user' as const, content: 'TASK_001' }, parent_tool_use_id: null };
      await new Promise(() => undefined);
    })();
    const q = query({ prompt, options: { cwd: home, env: { ...process.env, CLAUDE_CONFIG_DIR: join(home, 'claude') }, pathToClaudeCodeExecutable: STAND_IN, extraArgs: { 'replay-user-messages': null } } });
    const agent = new ClaudeProcess(q, '', () => undefined);
    const { models } = await agent.ready();
    assert.ok(models.length > 0, 'a model menu to look at');
    const seen: AgentEvent[] = [];
    for await (const ev of agent.events) {
      seen.push(ev);
      if (ev.type === 'turn') break;
    }
    assert.ok(seen.some((e) => e.type === 'promptTaken' && e.text === 'TASK_001'), 'the hub sees its message taken');
    const turn = seen.find((e) => e.type === 'turn');
    assert.match(turn?.type === 'turn' ? turn.result : '', /aucun agent réel/);
    assert.equal(turn?.type === 'turn' && turn.usage.cost, 0);
    agent.close();
    assert.equal(existsSync(join(home, 'claude')), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the stand-in reads as a Claude Code that is up to date and signed in', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hub-stand-in-'));
  process.env.AI_BOX_STAND_IN = STAND_IN;
  try {
    assert.equal(await claudeVersion(STAND_IN, process.env as Record<string, string>), '99.0.0');
    const { executable, status } = await claudeStatus(loadConfig(home, 'en'), process.env as Record<string, string>);
    assert.deepEqual([executable, status.error, status.account?.ready], [STAND_IN, '', true]);
  } finally {
    delete process.env.AI_BOX_STAND_IN;
    rmSync(home, { recursive: true, force: true });
  }
});

test('asked to be Codex or Gemini, the stand-in ends at once: no session starts on them in a test instance', () => {
  for (const args of [['app-server'], ['--experimental-acp']]) {
    const run = spawnSync(process.execPath, [STAND_IN, ...args], { encoding: 'utf8', timeout: 10_000 });
    assert.deepEqual([run.status, run.stdout], [0, '']);
  }
});
