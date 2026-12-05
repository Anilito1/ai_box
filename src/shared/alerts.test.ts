import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALERT_DEFAULTS, alertFor } from './alerts';

test('each moment has its own sound switch', () => {
  const quietAnswers = { ...ALERT_DEFAULTS, answerSound: false };
  assert.equal(alertFor('permission', quietAnswers, true).sound, true);
  assert.equal(alertFor('answer', quietAnswers, true).sound, false);
  assert.equal(alertFor('permission', { ...ALERT_DEFAULTS, permissionSound: false }, true).sound, false);
});

test('a notification only while the window is not in front, and only when switched on', () => {
  assert.equal(alertFor('answer', ALERT_DEFAULTS, true).notify, false);
  assert.equal(alertFor('answer', ALERT_DEFAULTS, false).notify, true);
  assert.equal(alertFor('permission', { ...ALERT_DEFAULTS, notifications: false }, false).notify, false);
});
