import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CALM_BEATS } from '../beat';
import { columnsOf, frameAt, leaving, momentOf, reelOf, SHELF_PX } from './reel';
import { CLIPS, REST, type Clip } from './state';

const loops = (Object.keys(CLIPS) as Clip[]).filter((clip) => CLIPS[clip].loop && !REST.has(clip) && clip !== 'sweat_overlay');
// Every pace a session may draw (Mind.speed).
const speeds = Array.from({ length: 21 }, (_, i) => 0.9 + i / 100);
const every = loops.flatMap((clip) => speeds.flatMap((speed) => [true, false].map((sweat) => ({ clip, speed, sweat }))));
const label = (o: object) => JSON.stringify(o);

describe('mascot reels', () => {
  it('holds every loop at work, at every pace, with or without the sweat drop', () => {
    for (const { clip, speed, sweat } of every) {
      const reel = reelOf(clip, speed, sweat);
      assert.ok(reel, `drawn live for as long as it works: ${label({ clip, speed, sweat })}`);
      const pace = reel.seconds / (reel.frames / CALM_BEATS);
      assert.ok(Math.abs(pace / speed - 1) < 0.05, `${label({ clip, speed, sweat })} plays at ${pace}`);
      assert.ok(Math.abs((reel.seconds / CLIPS[clip].duration) % 1) < 1e-6, 'ends in the middle of a loop');
      assert.equal(reel.drops > 0, sweat);
    }
  });

  it('goes from its last frame to its first as from any frame to the next', () => {
    for (const { clip, speed, sweat } of every) {
      const reel = reelOf(clip, speed, sweat)!;
      const step = reel.seconds / reel.frames;
      const { duration } = CLIPS[clip];
      const last = momentOf(reel, clip, reel.frames - 1).clip;
      const over = (last + step) % duration;
      assert.ok(Math.min(over, duration - over) < 1e-3, label({ clip, speed, over }));
    }
  });

  it('takes over from the live loop, and gives back, on the frame it is on', () => {
    for (const { clip, speed, sweat } of every) {
      const reel = reelOf(clip, speed, sweat)!;
      const { duration } = CLIPS[clip];
      for (let frame = 0; frame < reel.frames; frame++) assert.equal(momentOf(reel, clip, frameAt(reel, clip, momentOf(reel, clip, frame))).clip.toFixed(3), momentOf(reel, clip, frame).clip.toFixed(3), label({ clip, speed, sweat, frame }));
      for (let at = 0; at < duration; at += duration / 37) {
        const apart = Math.abs(momentOf(reel, clip, frameAt(reel, clip, { clip: at, sweat: 0.4 })).clip - at);
        assert.ok(Math.min(apart, duration - apart) <= reel.seconds / reel.frames / 2 + 1e-3, label({ clip, speed, at, apart }));
      }
    }
  });

  it('keeps the sweat drop where it was when the reel has a loop for it', () => {
    const reel = reelOf('work_type', 1, true)!;
    for (let frame = 0; frame < reel.frames; frame++) assert.equal(frameAt(reel, 'work_type', momentOf(reel, 'work_type', frame)), frame);
  });

  it('lays the frames in a sheet about square, and refuses one too large', () => {
    assert.equal(columnsOf(24, 48, 48), 5);
    assert.equal(columnsOf(3, 400, 20), 1);
    assert.equal(columnsOf(60, 400, 400), null);
  });

  it('makes room with the sheets unused for longest, never with one in use', () => {
    const third = SHELF_PX / 3;
    const [a, b, c] = [{ pixels: third, used: false }, { pixels: third, used: true }, { pixels: third, used: false }];
    assert.deepEqual(leaving([a, b], third), []);
    assert.deepEqual(leaving([a, b, c], third), [a]);
    assert.deepEqual(leaving([b, a, c], 2 * third), [a, c]);
    assert.equal(leaving([a, b, c], SHELF_PX), null);
  });
});
