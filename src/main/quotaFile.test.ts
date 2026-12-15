import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { closedFigures, quotaFigures } from '../shared/quotaFile';
import { QuotaFile, quotaPath } from './quotaFile';

test('the file is written only when a figure changed, whole, and its date follows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-'));
  try {
    const path = join(dir, 'ai-box', 'quotas.json');
    const file = new QuotaFile(path);
    assert.equal(file.write(quotaFigures({}, 1), 1000), true);
    assert.equal(file.write(quotaFigures({}, 2), 2000), false, 'same figures: the widget is not woken');
    const first = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(first.updated_at, new Date(1000).toISOString());
    assert.equal(first.claude.ok, false);
    assert.equal(file.write(closedFigures(), 3000), true);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).claude.reason, 'ai box closed');
    assert.deepEqual(readdirSync(join(dir, 'ai-box')), ['quotas.json'], 'no temporary file left');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the path follows XDG_STATE_HOME when it is absolute', () => {
  // join(): on Windows the same path comes with backslashes.
  assert.equal(quotaPath({ XDG_STATE_HOME: '/x/state' }), join('/x/state', 'ai-box', 'quotas.json'));
  assert.match(quotaPath({ XDG_STATE_HOME: 'relative' }), /[\\/]\.local[\\/]state[\\/]ai-box[\\/]quotas\.json$/);
});
