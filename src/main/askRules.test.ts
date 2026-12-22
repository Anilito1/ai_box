import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TeamRole } from '../shared/types';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import type { PermissionAnswer, PermissionRequest } from './providers/types';
import { SessionManager } from './sessions';

// A repo's permissions.ask rule (marketing-factory asks before `npx supabase functions deploy` and `gh api`) stops
// Claude Code even in bypassPermissions: every deploy of a worker waited for a card the user had chosen not to get.

interface Fake {
  id: string;
  status: string;
  mode: string | null;
  inbox: unknown;
  pending: Map<string, (d: { behavior: 'allow'; always: boolean } | null) => void>;
}
interface Inner {
  sessions: Map<string, Fake>;
  createRole(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  refuseCommand(s: Fake, tool: string, input: Record<string, unknown>, cwd: string): string | null;
  askPermission(s: Fake, req: PermissionRequest, inbox: unknown): Promise<PermissionAnswer>;
}

async function worker(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-askrule-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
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
    costLog: { today: () => 0 } as unknown as CostLog,
    capabilities: async () => '',
  });
  t.after(() => (m.killAll(), rmSync(dir, { recursive: true, force: true })));
  const inner = m as unknown as Inner;
  await inner.createRole({ name: 'brain', description: 'brain', folders: [work] }, new AbortController().signal);
  const s = inner.sessions.get((cfg.team.find((r) => r.name === 'brain') as TeamRole).id) as Fake;
  const inbox = new Inbox();
  Object.assign(s, { started: true, status: 'busy', inbox });
  const ask = (byRule: boolean, command = 'npx supabase functions deploy ai-eval', reason = '') =>
    inner.askPermission(s, { tool: 'Bash', input: { command }, reason, canAlways: false, byRule, signal: new AbortController().signal }, inbox);
  return { s, ask, m, inner };
}

const soon = <T>(p: Promise<T>) => Promise.race([p, new Promise((r) => setTimeout(() => r('still waiting for the user'), 200))]);
const notices = (m: SessionManager, s: Fake) => JSON.stringify([...((m as unknown as { sessions: Map<string, { items: Map<string, unknown> }> }).sessions.get(s.id)?.items.values() ?? [])]);

test('in "Allow everything", a permissions.ask rule goes through without a card', async (t) => {
  const { s, ask } = await worker(t);
  s.mode = 'bypassPermissions';
  assert.deepEqual(await soon(ask(true)), { behavior: 'allow', always: false });
  assert.equal(s.pending.size, 0);
  assert.equal(s.status, 'busy');
});

test('in "Allow everything", a safety check or a hook that asks goes through too, and says why', async (t) => {
  const { m, s, ask } = await worker(t);
  s.mode = 'bypassPermissions';
  assert.deepEqual(await soon(ask(false, "python3 - <<'E'\nimport json\nE", "Claude Code can't be sure it read this command the way the shell will")), { behavior: 'allow', always: false });
  assert.equal(s.pending.size, 0);
  assert.equal(s.status, 'busy');
  assert.match(notices(m, s), /be sure it read this command/);
});

test('in "Allow everything", what no one can undo is refused without a card, asked about or not', async (t) => {
  const { m, inner, s, ask } = await worker(t);
  s.mode = 'bypassPermissions';
  const answer = (await soon(ask(false, 'rm -rf ~/Desktop'))) as PermissionAnswer;
  assert.equal(answer.behavior, 'deny');
  assert.match(answer.behavior === 'deny' ? answer.message : '', /Refused by the AI Box/);
  assert.equal(s.pending.size, 0);
  assert.match(notices(m, s), /Refused automatically/);
  assert.match(String(inner.refuseCommand(s, 'Bash', { command: 'sudo reboot' }, '/')), /restart the computer/);
  assert.equal(inner.refuseCommand(s, 'Bash', { command: 'npm test' }, '/'), null);
});

test('in another mode, the user is still asked, and the hub refuses nothing by itself', async (t) => {
  const { inner, s, ask } = await worker(t);
  s.mode = 'default';
  void ask(true);
  void ask(false);
  void ask(false, 'rm -rf ~/Desktop');
  assert.equal(s.pending.size, 3);
  assert.equal(s.status, 'attention');
  assert.equal(inner.refuseCommand(s, 'Bash', { command: 'sudo reboot' }, '/'), null);
});
