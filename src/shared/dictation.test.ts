import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releasesHold } from './dictation';

const up = (code: string, key = '') => ({ code, key });

test('a hold ends with the release of the dictation key, its space or its modifier', () => {
  assert.equal(releasesHold(up('Space', ' '), 'Alt+Space', null), true);
  assert.equal(releasesHold(up('AltLeft', 'Alt'), 'Alt+Space', null), true);
  assert.equal(releasesHold(up('ControlLeft', 'Control'), 'Alt+Space', null), false);
  assert.equal(releasesHold(up('ControlRight', 'Control'), 'Ctrl+Space', null), true);
  assert.equal(releasesHold(up('F9', 'F9'), 'F9', null), true);
  assert.equal(releasesHold(up('Space', ' '), 'F9', null), false);
  assert.equal(releasesHold(up('KeyV', 'v'), 'Alt+Space', null), false);
});

test('a dictation started by another key (the queue’s V) ends with the release of that key alone', () => {
  assert.equal(releasesHold(up('KeyV', 'v'), 'Alt+Space', 'KeyV'), true);
  // By position: the same key on any layout, upper case or not.
  assert.equal(releasesHold(up('KeyV', 'V'), 'F9', 'KeyV'), true);
  assert.equal(releasesHold(up('Space', ' '), 'Alt+Space', 'KeyV'), false);
  assert.equal(releasesHold(up('AltLeft', 'Alt'), 'Alt+Space', 'KeyV'), false);
  assert.equal(releasesHold(up('F9', 'F9'), 'F9', 'KeyV'), false);
});
