import assert from 'node:assert/strict';
import { test } from 'node:test';
import { admit, GB, heavyThreads, isLocalUrl, nameOf, portOfUrl, ROOM, SETTLE_MS, shownMachine, threadEnv, type MachineView, type ServiceView } from './services';

const machine = (over: Partial<MachineView> = {}): MachineView => ({ at: 0, cpu: 0.2, cores: 16, ramUsed: 8 * GB, ramTotal: 32 * GB, gpus: [{ name: 'GTX 1070', load: 0.1, vramUsed: 1 * GB, vramTotal: 8 * GB }], ...over });
const running = (over: Partial<ServiceView>): ServiceView => ({
  id: 'a1', name: 'model-test', owner: 'hub-a', command: 'python test.py', cwd: '/x', kind: 'job', heavy: null, long: false, low: false, threads: null,
  needRamGb: null, needVramGb: null, port: null, url: null, pid: 1, createdAt: 0, startedAt: 0, endsAt: null, keep: false, state: 'running', ...over,
});
const job = (heavy: 'gpu' | 'cpu' | null, needRamGb: number | null = null, needVramGb: number | null = null) => ({ heavy, needRamGb, needVramGb });

test('a light service always starts; a heavy one waits for the job of its kind that runs', () => {
  assert.equal(admit(job(null), [running({ heavy: 'gpu' })], machine({ ramUsed: 31 * GB })), null);
  assert.deepEqual(admit(job('gpu'), [running({ heavy: 'gpu' })], machine()), { why: 'gpu-lock', detail: 'model-test (hub-a)' });
  assert.equal(admit(job('cpu'), [running({ heavy: 'gpu', startedAt: -SETTLE_MS })], machine(), ROOM, 0), null, 'the other kind is another lock');
  assert.equal(admit(job('gpu'), [running({ heavy: 'gpu', state: 'ended' })], machine()), null);
});

test('a heavy job waits for its RAM and VRAM beside the reserve, and for the cores', () => {
  // 32 GB: the reserve is 12 % (3.84 GB), above the 3 GB floor.
  assert.equal(admit(job('cpu', 20), [], machine()), null);
  assert.equal(admit(job('cpu', 21), [], machine())?.why, 'ram');
  assert.equal(admit(job('gpu', null, 6), [], machine()), null);
  assert.deepEqual(admit(job('gpu', null, 6.5), [], machine()), { why: 'vram', detail: '7.5' });
  assert.deepEqual(admit(job('cpu'), [], machine({ cpu: 0.9 })), { why: 'cpu', detail: '85%' });
  assert.equal(admit(job('gpu'), [], machine({ cpu: 0.9 })), null, 'a GPU job does not wait on the cores');
  assert.equal(admit(job('gpu', null, 50), [], machine({ gpus: null })), null, 'without a GPU reading, only the lock holds');
  assert.equal(admit(job('gpu'), [], null), null);
});

test('a heavy job that just started counts what it said it needs, until its memory shows', () => {
  const now = 10 * SETTLE_MS;
  const fresh = running({ heavy: 'gpu', needRamGb: 16, startedAt: now - 1000 });
  assert.equal(admit(job('cpu', 8), [fresh], machine(), ROOM, now)?.why, 'ram');
  assert.equal(admit(job('cpu', 8), [{ ...fresh, startedAt: now - SETTLE_MS }], machine(), ROOM, now), null);
});

test('what a job waits on says what it needs, never the figure of the moment', () => {
  for (const [used, more] of [[20, 21.3], [25, 30.1]]) assert.deepEqual(admit(job('cpu', 16), [], machine({ ramUsed: used * GB })), admit(job('cpu', 16), [], machine({ ramUsed: more * GB })));
  assert.deepEqual(admit(job('cpu'), [], machine({ cpu: 0.87 })), admit(job('cpu'), [], machine({ cpu: 0.99 })));
});

test('two readings the gauges would show alike are the same', () => {
  const [a, b] = [machine({ at: 1, cpu: 0.2011, ramUsed: 8.01 * GB }), machine({ at: 2, cpu: 0.2049, ramUsed: 8.04 * GB })];
  assert.deepEqual(shownMachine(a), shownMachine(b));
  assert.equal(shownMachine(a).cpu, 0.2);
  assert.notDeepEqual(shownMachine(a), shownMachine(machine({ ramUsed: 8.2 * GB, cpu: 0.2011 })));
  assert.equal(shownMachine(machine({ cpu: null, gpus: null })).gpus, null);
});

test('threads, names and links', () => {
  assert.equal(threadEnv(4).OMP_NUM_THREADS, '4');
  assert.equal(threadEnv(4).MKL_NUM_THREADS, '4');
  assert.equal(heavyThreads(16), 8);
  assert.equal(heavyThreads(1), 1);
  assert.equal(nameOf('"C:\\Program Files\\nodejs\\node.exe" server.js --port 5173'), 'node.exe server.js --port');
  assert.equal(nameOf('npm run dev'), 'npm run dev');
  assert.equal(portOfUrl('http://localhost:5173/app'), 5173);
  assert.equal(portOfUrl('http://localhost/'), 80);
  assert.equal(portOfUrl('file:///x'), null);
  assert.equal(isLocalUrl('http://127.0.0.1:8000'), true);
  assert.equal(isLocalUrl('https://example.com'), false);
});
