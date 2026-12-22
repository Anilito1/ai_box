import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { atBeat, BEATS, CALM_BEATS, nextBeat, offBeat, onBeat, SLACK_MS, untilBeat } from './beat';

describe('the shared beat', () => {
  it('takes a timer that fires just before its beat as on it, so an image is never drawn twice', () => {
    const step = 1000 / CALM_BEATS;
    for (let n = 1; n < 200; n++) {
      const beat = n * step;
      for (const early of [0, 0.4, 1, SLACK_MS - 0.1]) {
        const next = nextBeat(beat - early, CALM_BEATS);
        assert.ok(Math.abs(next - (beat + step)) < 1e-6, `beat ${n}, ${early} ms early: ${next - beat}`);
      }
    }
  });

  it('comes back to the grid after a late timer instead of shifting it', () => {
    const step = 1000 / CALM_BEATS;
    assert.ok(Math.abs(nextBeat(10 * step + 30, CALM_BEATS) - 11 * step) < 1e-6);
    assert.ok(Math.abs(nextBeat(10 * step + 200, CALM_BEATS) - 13 * step) < 1e-6);
  });

  it('holds what is ready early for the beat, and lets through what just missed it', () => {
    const step = 1000 / BEATS;
    assert.ok(Math.abs(untilBeat(7 * step - 15) - 15) < 1e-6);
    assert.equal(untilBeat(7 * step + 5), 0);
    assert.ok(Math.abs(untilBeat(7 * step + step / 2) - step / 2) < 1e-6);
  });

  it('runs all that waits for a beat in one task, once, and not what was dropped meanwhile', async () => {
    const seen: string[] = [];
    const at = performance.now() + 20;
    const dropped = () => seen.push('dropped');
    const twice = () => seen.push('twice');
    atBeat(() => {
      seen.push('first');
      offBeat(dropped);
      queueMicrotask(() => seen.push('end of the task'));
    }, at);
    atBeat(dropped, at);
    atBeat(twice, at + 500);
    atBeat(twice, at + 1);
    atBeat(twice, at + 900);
    await new Promise((done) => setTimeout(done, 80));
    assert.deepEqual(seen, ['first', 'twice', 'end of the task']);
  });

  it('beats until stopped', async () => {
    let beats = 0;
    const stop = onBeat(BEATS, () => beats++);
    await new Promise((done) => setTimeout(done, 300));
    stop();
    const then = beats;
    assert.ok(then >= 4 && then <= 8, `${then} beats in 300 ms`);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(beats, then);
  });

  it('puts every slow beat on a fast one, so both share an image', () => {
    assert.equal(BEATS % CALM_BEATS, 0);
    for (let t = 0; t < 3000; t += 7.3) {
      const slow = nextBeat(t, CALM_BEATS);
      assert.ok(Math.abs(slow * BEATS / 1000 - Math.round((slow * BEATS) / 1000)) < 1e-6);
    }
  });
});
