import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { HEAD, SIDE, SNOW_FPS, flakeAt, flakeSize, isDecember, nextLook, seasonOn, untilTomorrow } from './seasonDate';

describe('season decoration', () => {
  it('shows from the first to the last of December, in local time, and never the other months', () => {
    assert.equal(isDecember(new Date(2026, 11, 1, 0, 0)), true);
    assert.equal(isDecember(new Date(2026, 11, 31, 23, 59)), true);
    assert.equal(isDecember(new Date(2026, 10, 30, 23, 59)), false);
    assert.equal(isDecember(new Date(2027, 0, 1, 0, 0)), false);
    for (let month = 0; month < 11; month++) assert.equal(isDecember(new Date(2026, month, 15)), false, `month ${month}`);
  });

  it('follows the settings switch: off, nothing even in December', () => {
    const dec = new Date(2026, 11, 9, 14);
    assert.equal(seasonOn(true, dec), true);
    assert.equal(seasonOn(false, dec), false);
    assert.equal(seasonOn(true, new Date(2026, 6, 9)), false);
  });

  it('looks again at the next local midnight', () => {
    assert.equal(untilTomorrow(new Date(2026, 10, 30, 23, 0)), 3_600_000);
    assert.equal(untilTomorrow(new Date(2026, 11, 31, 0, 0)), 86_400_000);
    const late = new Date(2026, 11, 31, 23, 59, 30);
    assert.equal(isDecember(new Date(late.getTime() + nextLook(late))), false, 'the 1st of January hides it');
  });

  it('looks again within the hour, so a machine that slept past midnight does not keep the snow for a day', () => {
    assert.equal(nextLook(new Date(2026, 11, 31, 9, 0)), 3_600_000);
    assert.equal(nextLook(new Date(2026, 11, 31, 23, 30)), 1_801_000);
  });

  it('lets snow fall without a break, fifteen flakes at most, each image moving a flake less than half a pixel', () => {
    const flakes = [...SIDE, ...HEAD];
    assert.ok(flakes.length <= 15);
    assert.ok(SNOW_FPS >= 15 && SNOW_FPS <= 24, 'smooth to the eye, far below the screen\'s own rate');
    for (const flake of flakes) {
      for (let t = 0; t < 120; t += 0.05) {
        const now = flakeAt(flake, t, 1000);
        const next = flakeAt(flake, t + 1 / SNOW_FPS, 1000);
        const wrapped = next.y < now.y;
        if (!wrapped) assert.ok(Math.hypot(next.x - now.x, next.y - now.y) < 0.5, `${flake.join()} at ${t.toFixed(2)} s`);
        assert.ok(now.alpha >= 0 && now.alpha <= 0.8);
      }
    }
  });

  it('starts a flake above the band and takes it out below, invisible at both ends, so it never pops in or out', () => {
    for (const flake of [...SIDE, ...HEAD]) {
      const [, fall, start] = flake;
      const half = flakeSize(flake) / 2;
      const top = flakeAt(flake, fall - start, 1000);
      assert.equal(top.y, -12 + half);
      assert.equal(top.alpha, 0);
      const bottom = flakeAt(flake, 2 * fall - start - 0.001, 1000);
      assert.ok(bottom.y > 40 && bottom.alpha < 0.001);
    }
  });

  it('spreads the flakes over their fall from the first image, not all at the top', () => {
    const heights = HEAD.map((flake) => flakeAt(flake, 0, 1000).y);
    assert.ok(Math.max(...heights) - Math.min(...heights) > 35);
  });
});
