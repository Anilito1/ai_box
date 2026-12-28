import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ChatItem, SessionView, TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

// What a session that cannot start says: the cause the user can fix, not the program's own guess.

const VENICE = 'a-ven00001';
const NO_CLAUDE = '/nonexistent/claude-for-tests';
const SPAWN_ENOENT =
  'Claude Code native binary at C:\\hub\\claude.exe exists but failed to launch. This usually means the binary does not match this system\'s libc. Specify a matching binary with options.pathToClaudeCodeExecutable.';

interface Inner {
  sessions: Map<string, { id: string; cwd: string; fixedModel: string; home: string | null }>;
  createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  failed(s: unknown, failure: string, noProgram: boolean, harness: string): void;
  missingModel(s: unknown, account: string): string;
  notifyMaster(shown: string, note: string): void;
}

/** `executable`: '' is "Claude Code not found"; a path that does not exist fails at once, and never runs a real one. */
async function hub(executable = '') {
  const dir = mkdtempSync(join(tmpdir(), 'hub-launch-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  cfg.accounts = [
    { id: VENICE, kind: 'openai', name: 'Venice', baseUrl: 'https://api.venice.ai/api/v1', model: 'venice-uncensored', smallModel: '', slug: 'venice', models: [], isolated: false },
  ];
  // The model each launch asks of its account's environment (the bridge runs that one).
  const envModels: (string | undefined)[] = [];
  const m = new SessionManager({
    cfg,
    dataDir: dir,
    executable: () => executable,
    codexExecutable: () => '',
    geminiExecutable: () => '',
    mcpHub: {} as McpHub,
    sessionEnv: (account, model) => {
      if (account === VENICE) envModels.push(model);
      return { set: {}, unset: [] };
    },
    persist: () => undefined,
    costLog: { today: () => 0 } as unknown as CostLog,
    capabilities: async () => '',
  });
  const inner = m as unknown as Inner;
  const told: string[] = [];
  inner.notifyMaster = (shown) => void told.push(shown);
  await inner.createRole({ name: 'venice', description: 'general tasks', folders: [work] }, new AbortController().signal);
  const role = cfg.team.find((r) => r.name === 'venice') as TeamRole;
  const s = inner.sessions.get(role.id) as { id: string; cwd: string; fixedModel: string; home: string | null };
  const view = () => m.snapshot().sessions.find((x) => x.id === s.id) as SessionView;
  const notices = () => (m.allItems().find(([id]) => id === s.id)?.[1] ?? []).filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice');
  const crashed = new Promise<void>((resolve) => m.on('event', (id: string, kind: string) => id === s.id && kind === 'crashed' && resolve()));
  return { m, cfg, inner, s, role, work, told, view, notices, crashed, envModels, done: () => (m.killAll(), rmSync(dir, { recursive: true, force: true })) };
}

test('a worker whose folder was deleted says so, keeps the message and starts nothing', async () => {
  const { m, s, work, told, view, notices, crashed, done } = await hub();
  try {
    rmSync(work, { recursive: true, force: true });
    m.send(s.id, 'hello');
    await crashed;
    assert.equal(view().error, 'Working folder not found');
    const [notice] = notices();
    assert.match(notice.text, /working folder no longer exists/);
    assert.equal(notice.detail, work);
    assert.ok((m.allItems().find(([id]) => id === s.id)?.[1] ?? []).some((i) => i.kind === 'user'));
    assert.equal(told.length, 1);
    assert.equal(view().status, 'exited');
  } finally {
    done();
  }
});

test('a worker fixed on a model of a provider the user added runs it, checked or not', async () => {
  const { m, cfg, s, role, envModels, crashed, done } = await hub(NO_CLAUDE);
  try {
    role.account = VENICE;
    // The provider's check at startup failed (no catalog came): the models chosen in the settings still stand.
    cfg.accounts[0].models = ['venice-uncensored', 'llama-3.3-70b'];
    m.setModel(s.id, 'llama-3.3-70b');
    m.send(s.id, 'hello');
    await crashed;
    assert.ok(envModels.length > 0 && envModels.every((x) => x === 'llama-3.3-70b'), `launched on ${envModels.join(', ')}`);
  } finally {
    done();
  }
});

test('a worker fixed on a model its account does not offer says so and runs no other one', async () => {
  const { m, cfg, s, role, told, view, notices, envModels, crashed, done } = await hub(NO_CLAUDE);
  try {
    role.account = VENICE;
    cfg.accounts[0].models = ['venice-uncensored'];
    m.setModel(s.id, 'qwen4-max');
    m.send(s.id, 'hello');
    await crashed;
    assert.deepEqual(envModels, [], 'nothing launched on the account');
    assert.match(view().error ?? '', /qwen4-max/);
    assert.match(notices()[0].text, /qwen4-max.*Venice/);
    assert.ok((m.allItems().find(([id]) => id === s.id)?.[1] ?? []).some((i) => i.kind === 'user'), 'the message stays');
    assert.equal(told.length, 1);
  } finally {
    done();
  }
});

test('a post in Auto does not stay on a model the workers’ settings have left', async () => {
  const { m, cfg, s, role, view, envModels, crashed, done } = await hub(NO_CLAUDE);
  try {
    role.account = VENICE;
    cfg.accounts[0].models = ['venice-uncensored'];
    s.fixedModel = 'gpt-5-codex'; // The settings' when it was created.
    cfg.worker.model = '';
    m.send(s.id, 'hello');
    await crashed;
    assert.ok(envModels.length > 0, 'launched');
    assert.doesNotMatch(view().error ?? '', /gpt-5-codex/);
  } finally {
    done();
  }
});

test('only a model its account surely lacks stops a launch', async () => {
  const { cfg, inner, s, done } = await hub(NO_CLAUDE);
  try {
    cfg.accounts[0].models = ['venice-uncensored'];
    const missing = (model: string, account = VENICE) => ((s.fixedModel = model), inner.missingModel(s, account));
    assert.equal(missing('venice-uncensored'), '');
    // Claude's name on another provider is its usual model; the account's own model is what runs there anyway.
    assert.equal(missing('sonnet'), '');
    assert.equal(missing('qwen4-max'), 'qwen4-max');
    // On Anthropic, another provider's name would run Claude's default under that name.
    assert.equal(missing('qwen4-max', 'default'), 'qwen4-max');
    assert.equal(missing('opus', 'default'), '');
    // Away on a fallback step, the step decides.
    s.home = 'default';
    assert.equal(missing('qwen4-max', 'default'), '');
    s.home = null;
    // A list not read yet says nothing: the provider's own program or server decides.
    cfg.accounts[0].models = [];
    assert.equal(missing('llama-3.3-70b'), '');
  } finally {
    done();
  }
});

test('Claude Code failing on another provider\'s account does not send the user to sign in to Anthropic', async () => {
  const { inner, s, role, notices, done } = await hub();
  try {
    role.account = VENICE;
    inner.failed(s, SPAWN_ENOENT, true, 'claude');
    const [notice] = notices();
    assert.match(notice.text, /Your Venice account is not the cause/);
    assert.doesNotMatch(notice.text, /Sign in to Anthropic/);
    assert.equal(notice.detail, SPAWN_ENOENT);
  } finally {
    done();
  }
});

test('Claude Code failing on an Anthropic account still points to the Anthropic sign-in', async () => {
  const { inner, s, notices, done } = await hub();
  try {
    inner.failed(s, SPAWN_ENOENT, true, 'claude');
    assert.match(notices()[0].text, /Sign in to Anthropic/);
  } finally {
    done();
  }
});
