import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolLabel } from '../main/transcript';
import { GAP_MS, hiddenStep, madeFiles, STEP_MS, stepWait } from './quietView';
import type { ChatItem } from './types';

const tool = (over: object = {}) => ({ kind: 'tool', id: 't', name: 'Commande', summary: 'npm test', detail: '', diff: false, result: 'ok', isError: false, ...over }) as ChatItem;
const peer = (over: object = {}) => ({ kind: 'peer', id: 'p', from: 'hub-export', text: 'Fait.', ...over }) as ChatItem;
const hidden = (item: ChatItem) => [hiddenStep(item, 'master'), hiddenStep(item, 'worker')];

test('without the steps: tools, failed or not, thinking and check rounds go', () => {
  for (const item of [tool(), tool({ result: null }), tool({ isError: true }), { kind: 'thinking', id: 'r', text: '…' } as ChatItem, peer({ from: 'hub', auto: 'round' }), peer({ from: 'hub', auto: 'task' })])
    assert.deepEqual(hidden(item), [true, true], JSON.stringify(item));
});

test('messages, answers, approvals, notices, plans and questions stay', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'Bonjour', images: [] },
    { kind: 'assistant', id: 'a', text: 'Oui', live: true },
    { kind: 'permission', id: 'k', tool: 'Commande', summary: '', detail: '', diff: false, reason: '', canAlways: false, state: 'pending' },
    { kind: 'notice', id: 'n', text: 'Quota atteint', tone: 'error', action: 'accounts-settings' },
    tool({ apart: true }),
    peer({ from: 'hub', text: 'hub-export s’est arrêté : quota atteint' }),
  ] as ChatItem[];
  for (const item of items) assert.deepEqual(hidden(item), [false, false], item.kind);
});

test('a report is told by the master\'s answer; in a worker\'s conversation, what it was asked stays', () => {
  assert.deepEqual(hidden(peer()), [true, false]);
});

test('a video made for the user stays, not the one of a call that failed, nor a link another tool read', () => {
  const result = 'Vidéo prête : [demo.mp4](</tmp/demo/demo.mp4>) et encore [demo.mp4](</tmp/demo/demo.mp4>), notes [a.txt](</tmp/a.txt>)';
  assert.deepEqual(madeFiles(tool({ result })), ['/tmp/demo/demo.mp4']);
  assert.deepEqual(hidden(tool({ name: toolLabel('mcp__hub__generate_video'), result })), [false, false]);
  assert.deepEqual(hidden(tool({ name: 'hub · generate_video', result, isError: true })), [true, true]);
  assert.deepEqual(hidden(tool({ name: 'Lecture', result })), [true, true]);
});

test('a step stays long enough to be read, and longer when nothing follows it', () => {
  const shown = { text: 'Lecture : a.ts', at: 1000 };
  assert.equal(stepWait(shown, 'Commande : npm test', 1200), STEP_MS - 200);
  assert.equal(stepWait(shown, 'Commande : npm test', 1000 + STEP_MS), 0);
  assert.equal(stepWait(shown, '', 1000 + STEP_MS), GAP_MS - STEP_MS);
  assert.equal(stepWait(shown, shown.text, 1100), 0);
  assert.equal(stepWait({ text: '', at: 1000 }, 'Lecture : a.ts', 1001), 0);
});
