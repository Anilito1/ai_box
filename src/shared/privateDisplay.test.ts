import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { freeDisplay } from '../../scripts/privateDisplay.mjs';

describe('private display for the app a check starts', () => {
  it('never picks a display below the one asked, and skips a number another server holds', () => {
    const held = 'ffff: 00000002 00000000 00010000 0001 01 21349 @/tmp/.X11-unix/X701\n';
    assert.equal(freeDisplay(701, held), 702);
    assert.ok(freeDisplay(100, '') >= 100);
  });

  it('does not keep a script running once nothing else does: a test whose app did not start ends', () => {
    const script = "import('./scripts/privateDisplay.mjs').then((m) => m.privateDisplay())";
    assert.equal(spawnSync(process.execPath, ['-e', script], { timeout: 20_000 }).status, 0);
  });
});
