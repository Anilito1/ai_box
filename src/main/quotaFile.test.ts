import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { usageFailed, usageRead } from '../shared/usage';
import { closedFigures, quotaFigures } from '../shared/quotaFile';
import { QuotaFile, quotaPath } from './quotaFile';

const minute = 60_000;
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = mkdtempSync(join(tmpdir(), 'quota-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'ai-box', 'quotas.json');
  const file = new QuotaFile(path);
  const read = () => JSON.parse(readFileSync(path, 'utf8'));
  const publish = (at: number, pct = 42, failed = false) => {
    const record = usageRead({ sevenDayPct: pct, sevenDayResetsAt: 86400, fiveHourPct: 0, fiveHourResetsAt: 3600 }, at);
    file.write(quotaFigures({ claude: failed ? usageFailed(record) : record }, at), at);
  };
  return { path, file, read, publish, flush: () => t.mock.timers.tick(5000) };
}

test('unchanged figures get a heartbeat after ten minutes of successful readings', (t) => {
  const { publish, read, flush } = setup(t);
  for (const n of [1, 10, 11]) {
    publish(n * minute);
    flush();
    assert.equal(read().updated_at, new Date((n === 11 ? 11 : 1) * minute).toISOString());
    assert.equal('measuredAt' in read(), false);
  }
});

test('failed and cached readings cannot refresh the file', (t) => {
  const { publish, read, flush, file } = setup(t);
  publish(minute);
  flush();
  publish(11 * minute, 42, true);
  flush();
  assert.equal(read().updated_at, new Date(minute).toISOString());
  file.write(quotaFigures({}, 12 * minute), 12 * minute);
  flush();
  assert.equal(read().updated_at, new Date(minute).toISOString());
});

test('startup batches publish the latest figures once and shutdown cancels a pending batch', (t) => {
  const { publish, path, read, flush, file } = setup(t);
  for (let i = 1; i <= 20; i++) publish(i, i);
  assert.equal(existsSync(path), false);
  flush();
  assert.equal(read().claude.pct, 20);
  publish(21);
  file.write(closedFigures(), 22);
  flush();
  assert.equal(read().claude.reason, 'ai box closed');
  assert.deepEqual(readdirSync(join(path, '..')), ['quotas.json']);
});

test('the path follows XDG_STATE_HOME when it is absolute', () => {
  // join(): on Windows the same path comes with backslashes.
  assert.equal(quotaPath({ XDG_STATE_HOME: '/x/state' }), join('/x/state', 'ai-box', 'quotas.json'));
  assert.match(quotaPath({ XDG_STATE_HOME: 'relative' }), /[\\/]\.local[\\/]state[\\/]ai-box[\\/]quotas\.json$/);
});
