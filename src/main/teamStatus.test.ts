import assert from 'node:assert/strict';
import { test } from 'node:test';
import { teamStatus } from './teamStatus';

test('teamStatus: what waits on the user first, the sleepers counted, the topics waiting listed', () => {
  const text = teamStatus(
    [
      { name: 'hub-api', state: 'working', minutes: 12, error: '' },
      { name: 'hub-seo', state: 'approval', minutes: 3, error: '' },
      { name: 'hub-shop', state: 'error', minutes: null, error: 'Rate limit\nreached' },
      { name: 'hub-docs', state: 'asleep', minutes: null, error: '' },
      { name: 'hub-web', state: 'asleep', minutes: null, error: '' },
      { name: 'hub-ui', state: 'ready', minutes: null, error: '' },
    ],
    [{ title: 'Payments', question: 'Merge now?' }],
  );
  assert.deepEqual(text.split('\n'), [
    'Awaiting your approval in the AI Box (1): hub-seo',
    'Stopped on an error (1): hub-shop (Rate limit reached)',
    'Working (1): hub-api (12 min)',
    'Ready, nothing to do (1): hub-ui',
    'Asleep or closed: 2',
    'Questions waiting for your answer (1):',
    '- Payments : Merge now?',
  ]);
});

test('teamStatus: no worker, nothing waiting', () => {
  assert.equal(teamStatus([], []), 'No worker.');
});
