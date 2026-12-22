import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { BEATS } from '../beat';
import { CLIPS, frameRate, MAX_STEP_S, type Clip } from './state';

const clips = Object.keys(CLIPS) as Clip[];

const either = [true, false];
const views = clips.flatMap((clip) => either.flatMap((large) => either.map((reacting) => ({ clip, large, reacting }))));

describe('mascot frame rates', () => {
  it('keeps every view on the shared beat, so views at different paces share the window frames', () => {
    for (const { clip, large, reacting } of views) {
      for (const onBattery of either) assert.equal(BEATS % frameRate(clip, large, reacting, onBattery), 0, `${clip} ${large} ${onBattery}`);
    }
  });

  it('keeps every loop at 12 fps however long the work, and the rig rate for the large mascot\'s reactions', () => {
    for (const { clip, large } of views) assert.equal(frameRate(clip, large, false, false), 12, clip);
    assert.equal(frameRate('done_celebrate', true, true, false), 24);
    assert.equal(frameRate('done_celebrate', false, true, false), 12);
    assert.equal(frameRate('idle_hop', true, true, false), 12);
  });

  it('halves every pace on battery', () => {
    for (const { clip, large, reacting } of views) assert.equal(frameRate(clip, large, reacting, true) * 2, frameRate(clip, large, reacting, false), clip);
  });

  it('never cuts a frame short: the slowest step is still played in full', () => {
    for (const { clip, large, reacting } of views) {
      for (const onBattery of either) assert.ok(1 / frameRate(clip, large, reacting, onBattery) < MAX_STEP_S, `${clip} ${large} ${onBattery}`);
    }
  });
});
