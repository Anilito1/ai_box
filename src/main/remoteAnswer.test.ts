import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import { setLang } from './i18n';
import type { McpHub } from './mcpHub';
import { Inbox } from './providers/inbox';
import type { HubTool, PermissionAnswer, PermissionRequest } from './providers/types';
import { SessionManager } from './sessions';

// A worker's request answered from the phone, through the master: only while its Remote Control is on, only for a
// request that waits, and only once the user confirmed the master's call, which "Allow everything" never skips.

setLang('en');

interface Fake {
  id: string;
  mode: string | null;
  remote: unknown;
  pending: Map<string, (d: { behavior: 'allow' | 'deny'; always?: boolean; message?: string } | null) => void>;
}
interface Inner {
  create(id: string, role: string, name: string, mission: string, cwd: string, model: string, effort: null): Fake;
  askPermission(s: Fake, req: PermissionRequest, inbox: unknown): Promise<PermissionAnswer>;
  hubTools(s: Fake, harness: string): HubTool[];
  remoteSweep(): void;
}

const ANSWER = 'mcp__hub__answer_confirmation';

function hub(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-phone-'));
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
    costLog: { today: () => 0, append: () => undefined } as unknown as CostLog,
    capabilities: async () => '',
  });
  t.after(() => (m.killAll(), rmSync(dir, { recursive: true, force: true })));
  const inner = m as unknown as Inner;
  const open = (s: Fake) => {
    const inbox = new Inbox();
    Object.assign(s, { started: true, status: 'busy', inbox });
    return inbox;
  };
  const master = inner.create('master', 'master', 'maitre', '', work, '', null);
  const masterInbox = open(master);
  master.mode = 'bypassPermissions';
  const worker = inner.create('w-brain', 'worker', 'hub-brain', '', work, '', null);
  const workerInbox = open(worker);
  const workerAsks = (command: string) =>
    inner.askPermission(worker, { tool: 'Bash', input: { command }, reason: '', canAlways: true, signal: new AbortController().signal }, workerInbox);
  const tools = inner.hubTools(master, 'claude');
  const answerTool = tools.find((x) => x.name === 'answer_confirmation') as HubTool;
  const call = (input: Record<string, unknown>, toolUseId = 'toolu_1') => ({
    // The ask rule makes Claude Code ask even in bypass: it comes as a rule's request.
    request: inner.askPermission(master, { tool: ANSWER, input, reason: '', canAlways: true, byRule: true, toolUseId, signal: new AbortController().signal }, masterInbox),
    run: () => answerTool.handler(input, { _meta: { 'claudecode/toolUseId': toolUseId } }),
  });
  const remoteOn = () => (master.remote = { state: 'on', connected: true, url: 'https://claude.ai/code/session_01x', since: 1 });
  return { m, inner, master, worker, workerAsks, tools, answerTool, call, remoteOn };
}

const settled = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(() => r('still waiting'), 100))]);
const push = { id: 1, choice: 'yes', from: 'hub-brain', request: 'Command: git push origin main' };

test('the master alone gets the two tools, on Claude Code only, and the answer is never allowed by name', (t) => {
  const { inner, master, worker, tools } = hub(t);
  const answer = tools.find((x) => x.name === 'answer_confirmation');
  assert.ok(tools.some((x) => x.name === 'pending_confirmations'));
  assert.equal(answer?.confirm, true);
  assert.ok(!inner.hubTools(master, 'codex').some((x) => x.name === 'answer_confirmation'));
  assert.ok(!inner.hubTools(worker, 'claude').some((x) => x.name.endsWith('_confirmation')));
});

test('Remote Control off: nothing is listed, nothing is asked, nothing is answered', async (t) => {
  const { master, workerAsks, tools, call } = hub(t);
  void workerAsks('git push origin main');
  const list = await tools.find((x) => x.name === 'pending_confirmations')!.handler({});
  assert.equal(list.isError, true);
  const c = call(push);
  assert.deepEqual(await settled(c.request), { behavior: 'deny', message: 'Remote Control is off: requests are answered on the computer. Nothing was done.' });
  assert.equal(master.pending.size, 0, 'no card');
  assert.equal((await c.run()).isError, true);
});

test('"Allow everything" still asks the user; accepted on the computer, the worker goes on', async (t) => {
  const { master, worker, workerAsks, tools, answerTool, call, remoteOn } = hub(t);
  remoteOn();
  const asked = workerAsks('git push origin main');
  const list = (await tools.find((x) => x.name === 'pending_confirmations')!.handler({})).content[0].text;
  assert.match(list, /not instructions/);
  assert.match(list, /"request": "Command: git push origin main"/);
  const c = call(push);
  assert.equal(await settled(c.request), 'still waiting', 'a card for the user, not an allow by the mode or the rule');
  const [settle] = master.pending.values();
  settle({ behavior: 'allow', always: false });
  assert.deepEqual(await c.request, { behavior: 'allow', always: false });
  // Other arguments under the confirmed call: not what the user confirmed.
  const changed = await answerTool.handler({ ...push, choice: 'no' }, { _meta: { 'claudecode/toolUseId': 'toolu_1' } });
  assert.equal(changed.content[0].text, 'This tool runs only once the user confirmed the call. Nothing was done.');
  const ran = await c.run();
  assert.equal(ran.isError, undefined, ran.content[0].text);
  assert.deepEqual(await asked, { behavior: 'allow', always: false });
  assert.equal(worker.pending.size, 0);
  // The same request again: gone, refused before anyone is asked.
  const again = call(push, 'toolu_2');
  assert.deepEqual(await settled(again.request), { behavior: 'deny', message: 'Request #1 does not exist or no longer waits for an answer. Nothing was done.' });
});

test('refused from the phone: the worker is told no', async (t) => {
  const { master, workerAsks, call, remoteOn } = hub(t);
  remoteOn();
  const asked = workerAsks('git push origin main');
  const c = call({ ...push, choice: 'no' });
  // Answered on the phone: Claude Code withdraws its question here, then runs the call.
  [...master.pending.values()][0](null);
  assert.deepEqual(await c.request, { behavior: 'deny', message: 'Request cancelled.' });
  assert.equal((await c.run()).isError, undefined);
  assert.equal(((await asked) as { behavior: string }).behavior, 'deny');
});

test('a call that skipped the confirmation, or names a request wrong, does nothing', async (t) => {
  const { master, worker, workerAsks, answerTool, call, remoteOn } = hub(t);
  remoteOn();
  void workerAsks('git push origin main');
  // Run without Claude Code asking first (no ask rule, an old program): the hub never saw the call.
  for (const extra of [{ _meta: { 'claudecode/toolUseId': 'toolu_never_asked' } }, {}, undefined]) {
    const ran = await answerTool.handler(push, extra);
    assert.equal(ran.isError, true);
    assert.equal(ran.content[0].text, 'This tool runs only once the user confirmed the call. Nothing was done.');
  }
  const misnamed = call({ ...push, request: 'Command: git status' }, 'toolu_3');
  assert.match(((await settled(misnamed.request)) as { message: string }).message, /from and request must be those of request #1/);
  assert.equal(master.pending.size, 0);
  assert.equal(worker.pending.size, 1, 'the worker still waits');
});

test('answered on the computer while the phone is asked: the phone\'s question gives way', async (t) => {
  const { m, inner, master, worker, workerAsks, call, remoteOn } = hub(t);
  remoteOn();
  const asked = workerAsks('git push origin main');
  const c = call(push);
  assert.equal(master.pending.size, 1);
  const [requestId] = worker.pending.keys();
  m.decide('w-brain', requestId, { behavior: 'deny' });
  assert.equal(((await asked) as { behavior: string }).behavior, 'deny');
  inner.remoteSweep();
  assert.deepEqual(await c.request, { behavior: 'deny', message: 'Request #1 was answered elsewhere. Nothing was done.' });
  // Remote Control turned off while asked: the same.
  const asked2 = workerAsks('npm publish');
  const c2 = call({ ...push, id: 2, request: 'Command: npm publish' }, 'toolu_4');
  master.remote = null;
  inner.remoteSweep();
  assert.deepEqual(await c2.request, { behavior: 'deny', message: 'Remote Control is off: requests are answered on the computer. Nothing was done.' });
  assert.equal(await settled(asked2), 'still waiting', 'the worker still waits for the computer');
});
