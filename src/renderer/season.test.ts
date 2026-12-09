import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { FLURRY_EVERY, HEAD, SIDE, flurryLength, isDecember, nextLook, seasonOn, untilTomorrow } from './seasonDate';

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

  it('lets snow fall in short flurries, the window still most of the time, with fifteen flakes at most', () => {
    const flakes = [...SIDE, ...HEAD];
    assert.ok(flakes.length <= 15);
    assert.ok(flakes.every(([, fall, delay]) => fall > 0 && delay >= 0));
    assert.equal(flurryLength(flakes), 14_000);
    assert.ok(flurryLength(flakes) / FLURRY_EVERY < 0.17, 'a flurry takes a sixth of the time at most');
  });
});
