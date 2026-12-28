import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from './config';
import type { CostLog } from './costLog';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';

// What a stop cut short, told in the conversation with a button that takes it up.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);
const tick = () => new Promise((r) => setImmediate(r));

function hub(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'notice-acts-'));
  const work = join(dir, 'work');
  mkdirSync(work);
  const cfg = loadConfig(dir, 'en');
  cfg.workspaces = [work];
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = (): Internal => {
    const m: Internal = new SessionManager({ cfg, dataDir: dir, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, mission: () => undefined } as unknown as CostLog, capabilities: async () => '' });
    m.launch = async (s: Internal, _resume: boolean, first?: Internal) => {
      run(m, s);
      if (first) m.pushUser(s, first);
    };
    t.after(() => m.killAll());
    return m;
  };
  const add = (m: Internal, id: string, role = 'worker') => m.create(id, role, `hub-${id}`, 'MISSION', work, '', null);
  return { open, add };
}

/** A program that takes its messages and says nothing of them; what it took is in `got`. */
const got = new WeakMap<object, string[]>();
function run(m: Internal, s: Internal): void {
  const q = { close: () => undefined, interrupt: async () => undefined, context: never, totals: never, rateLimits: never };
  Object.assign(s, { started: true, status: 'idle', query: q, inbox: m.deliveryInbox(s), launchedAt: Date.now() });
  const box: string[] = [];
  got.set(s, box);
  void (async () => { for await (const v of s.inbox) box.push(m.inputText(v)); })();
}
const offers = (s: Internal, action: string): Internal[] => [...s.items.values()].filter((i: Internal) => i.kind === 'notice' && i.action === action);

test('messages of the user the stop left unconfirmed are quoted, and go again only on a click', async (t) => {
  const { open, add } = hub(t);
  const a = open();
  const s = add(a, 'master', 'master');
  run(a, s);
  a.send('master', 'FIRST question');
  a.send('master', '', [{ mediaType: 'image/png', data: 'AAAA' }]);
  await tick();
  a.killAll();
  const b = open();
  const back = b.sessions.get('master');
  const [notice] = offers(back, 'resend');
  assert.match(notice.text, /These messages may not have been received before the stop: “FIRST question” “picture”/);
  b.startMaster();
  await tick();
  assert.deepEqual(got.get(back), [], 'nothing goes by itself');
  b.act('master', notice.id);
  await tick();
  assert.match(got.get(back)!.join('|'), /^FIRST question/);
  assert.equal(got.get(back)!.length, 2);
  assert.equal(back.deliveries.filter((e: Internal) => Array.isArray(e.value.content) && e.value.content.some((x: Internal) => x.type === 'image')).length, 1, 'with its picture');
  assert.equal(offers(back, 'resend').length, 0);
  b.act('master', notice.id);
  await tick();
  assert.equal(got.get(back)!.length, 2, 'once');
});

test('a report the master\'s program had not confirmed comes back by itself, told as maybe read; an old one does not', async (t) => {
  const { open, add } = hub(t);
  const a = open();
  const s = add(a, 'master', 'master');
  const w = add(a, 'w1');
  run(a, s);
  a.messageMaster(w, 'REPORT_1');
  await tick();
  a.killAll();
  const b = open();
  const back = b.sessions.get('master');
  assert.equal(offers(back, 'resend').length, 0, 'nothing for the user to do');
  b.startMaster();
  await tick();
  const reports = got.get(back)!.filter((x) => x.includes('REPORT_1'));
  assert.equal(reports.length, 1);
  assert.match(reports[0], /You may have read it already[\s\S]*REPORT_1/);
  b.killAll();
  const c = open();
  const later = c.sessions.get('master');
  for (const e of later.deliveries) e.updatedAt -= 5 * 3_600_000;
  c.startMaster();
  await tick();
  assert.ok(got.get(later)!.every((x) => !x.includes('REPORT_1')));
});
