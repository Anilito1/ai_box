import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALERT_DEFAULTS, alertFor } from './alerts';

const ON = { ...ALERT_DEFAULTS, enabled: true };

test('off by default: no sound and no notification, whatever the moment', () => {
  assert.equal(ALERT_DEFAULTS.enabled, false);
  for (const kind of ['permission', 'question', 'answer'] as const) {
    assert.deepEqual(alertFor(kind, ALERT_DEFAULTS, true), { sound: false, notify: false });
    assert.deepEqual(alertFor(kind, ALERT_DEFAULTS, false), { sound: false, notify: false });
  }
});

test('once on, each moment has its own sound switch', () => {
  const quietAnswers = { ...ON, answerSound: false };
  assert.equal(alertFor('permission', quietAnswers, true).sound, true);
  assert.equal(alertFor('question', quietAnswers, true).sound, true);
  assert.equal(alertFor('answer', quietAnswers, true).sound, false);
  assert.equal(alertFor('permission', { ...ON, permissionSound: false }, true).sound, false);
});

test('a notification only while the window is not in front, and only when switched on', () => {
  assert.equal(alertFor('answer', ON, true).notify, false);
  assert.equal(alertFor('answer', ON, false).notify, true);
  assert.equal(alertFor('permission', { ...ON, notifications: false }, false).notify, false);
});
