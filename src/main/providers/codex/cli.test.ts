import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signInLost } from './cli';

test('a revoked or refused Codex sign-in reads as signed out, other failures do not', () => {
  assert.ok(signInLost('failed to load workspace requirements: cloud config: authentication failed (HTTP 401)'));
  assert.ok(signInLost('Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.'));
  assert.ok(!signInLost('codex app-server exited'));
  assert.ok(!signInLost('timeout'));
});
