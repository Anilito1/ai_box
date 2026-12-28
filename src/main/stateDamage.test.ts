import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CostLog } from './costLog';
import { loadConfig } from './config';
import type { McpHub } from './mcpHub';
import { SessionManager } from './sessions';
import { dropFolder } from './testFolder';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Internal = any;
const never = () => new Promise<never>(() => undefined);

function hub(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'damage-'));
  const work = join(dir, 'work');
  const data = join(dir, 'data');
  mkdirSync(work);
  mkdirSync(data);
  const cfg = loadConfig(data, 'en');
  cfg.workspaces = [work];
  const said: unknown[] = [];
  const hubs: Internal[] = [];
  const open = (): Internal => {
    const m: Internal = new SessionManager({ cfg, dataDir: data, executable: () => '', codexExecutable: () => '', geminiExecutable: () => '', mcpHub: {} as McpHub,
      sessionEnv: () => ({ set: {}, unset: [] }), persist: () => undefined, costLog: { today: () => 0, mission: () => undefined } as unknown as CostLog, capabilities: async () => '',
      space: { removed: async () => undefined, check: async () => undefined, saving: (err) => void said.push(err === null ? 'saved' : (err as NodeJS.ErrnoException).code) } });
    m.launch = async () => undefined;
    hubs.push(m);
    return m;
  };
  t.after(() => {
    chmodSync(data, 0o700);
    for (const m of hubs) m.killAll();
    return dropFolder(dir);
  });
  const team = (m: Internal) => {
    m.create('master', 'master', 'hub-master', '', work, '', null);
    for (let i = 0; i < 20; i++) Object.assign(m.create(`w${i}`, 'worker', `hub-w${i}`, `MISSION ${i}`, work, '', null), { started: true, sessionId: `conversation-${i}`, activeAt: Date.now() });
  };
  return { file: join(data, 'state.json'), data, said, open, team };
}
const notices = (s: Internal): string => [...s.items.values()].filter((i: Internal) => i.kind === 'notice').map((i: Internal) => i.text).join('\n');

for (const [field, value] of [['procs', 'broken'], ['extraTrees', null], ['convOn', 7]] as const) test(`one damaged field (${field}): every session is back, that one with its conversation, and the user is told`, (t) => {
  const { file, open, team } = hub(t);
  const a = open();
  team(a);
  a.killAll();
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.sessions.find((x: Internal) => x.id === 'w7')[field] = value;
  writeFileSync(file, JSON.stringify(state));
  const b = open();
  assert.equal(b.sessions.size, 21);
  const w = b.sessions.get('w7');
  assert.deepEqual([w.sessionId, w.started, w.mission], ['conversation-7', true, 'MISSION 7']);
  b.startMaster();
  if (field === 'convOn') return; // Read as it is: nothing breaks on it.
  assert.match(notices(b.sessions.get('master')), /damaged: hub-w7\./);
  assert.match(readFileSync(`${file}.corrupt`, 'utf8'), /conversation-7/, 'as it was, kept aside');
});

test('a state that cannot be read gives way to the last one that could, at rest; without one, it says so', (t) => {
  const { file, open, team } = hub(t);
  const a = open();
  team(a);
  Object.assign(a.sessions.get('w3'), { deliveries: [{ id: 'x', value: { content: 'OLD' }, state: 'queued', createdAt: 1, updatedAt: 1 }] });
  a.killAll();
  open().killAll(); // A start that reads it well keeps a copy.
  writeFileSync(file, readFileSync(file, 'utf8').slice(0, 900));
  const b = open();
  assert.equal(b.sessions.size, 21);
  assert.equal(b.sessions.get('w3').deliveries[0].state, 'failed', 'a message that may have gone since is not sent again');
  b.startMaster();
  assert.match(notices(b.sessions.get('master')), /comes back as it was at/);
  b.killAll();
  rmSync(`${file}.bak`);
  writeFileSync(file, '\0\0\0');
  const c = open();
  c.startMaster();
  assert.match(notices(c.sessions.get('master')), /starts empty/);
});

test('a folder that cannot be written: the message goes all the same, the user is told once, then that it is saved again', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const { file, data, said, open } = hub(t);
  const m = open();
  const s = m.create('master', 'master', 'hub-master', '', data, '', null);
  const q = { close: () => undefined, context: never, totals: never, rateLimits: never };
  Object.assign(s, { started: true, status: 'idle', query: q, inbox: m.deliveryInbox(s) });
  const taken = s.inbox[Symbol.asyncIterator]().next();
  await new Promise((r) => setTimeout(r, 0));
  chmodSync(data, 0o500);
  m.send('master', 'WHILE_FULL');
  m.send('master', 'ANOTHER');
  assert.match(JSON.stringify((await taken).value), /WHILE_FULL/);
  assert.equal(s.deliveries.length, 2, 'kept in memory');
  assert.deepEqual(said, ['EACCES']);
  chmodSync(data, 0o700);
  m.saveChanges();
  await m.stateWriter.idle();
  assert.deepEqual(said, ['EACCES', 'saved']);
  assert.ok(existsSync(file) && readFileSync(file, 'utf8').includes('ANOTHER'));
});

test('a state gone from the disk comes back from its copy', (t) => {
  const { file, open, team } = hub(t);
  const a = open();
  team(a);
  a.killAll();
  open().killAll();
  rmSync(file);
  const b = open();
  assert.equal(b.sessions.size, 21);
  b.startMaster();
  assert.match(notices(b.sessions.get('master')), /comes back as it was at/);
});
