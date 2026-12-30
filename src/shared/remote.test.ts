import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepRemoteDue, KEEP_RETRY_MS, MASTER_RESTARTS, masterRestart, remoteAfter, remoteAppOf, remoteCapable, remoteChip, remoteKept, remoteLink } from './remote';
import type { RemoteView } from './types';

const view = (state: RemoteView['state'], connected = false): RemoteView => ({ state, connected, url: 'https://claude.ai/code/session_01abc', since: 1 });

test('remoteCapable: only Claude Code signed in to claude.ai', () => {
  assert.equal(remoteCapable('claude', 'api-key'), true);
  assert.equal(remoteCapable('default', 'claude-code'), true);
  assert.equal(remoteCapable('default', 'api-key'), false);
  for (const kind of ['anthropic-key', 'anthropic-compatible', 'openai', 'codex', 'gemini', 'gemini-key'] as const) assert.equal(remoteCapable(kind, 'claude-code'), false, kind);
});

test('remoteAppOf: Claude\'s app for Claude Code, ChatGPT\'s for a master signed in to it, none otherwise', () => {
  assert.equal(remoteAppOf('claude', 'api-key', false), 'claude');
  assert.equal(remoteAppOf('default', 'claude-code', true), 'claude');
  assert.equal(remoteAppOf('codex', 'claude-code', true), 'chatgpt');
  assert.equal(remoteAppOf('codex', 'claude-code', false), null, 'a worker');
  for (const kind of ['anthropic-key', 'anthropic-compatible', 'openai', 'gemini', 'gemini-key'] as const) assert.equal(remoteAppOf(kind, 'claude-code', true), null, kind);
});

test('remoteKept: one setting, which ChatGPT takes only once the user agreed to it there', () => {
  const cfg = (masterRemote: boolean, masterRemoteChatgpt: boolean) => ({ masterRemote, masterRemoteChatgpt });
  assert.equal(remoteKept(cfg(true, false), 'claude'), true);
  assert.equal(remoteKept(cfg(true, false), 'chatgpt'), false, 'chosen for Claude');
  assert.equal(remoteKept(cfg(true, true), 'chatgpt'), true);
  assert.equal(remoteKept(cfg(false, true), 'chatgpt'), false);
  assert.equal(remoteKept(cfg(true, true), null), false);
});

test('remoteChip: the button says what Claude Code said, and only where the session can have it', () => {
  assert.equal(remoteChip(false, null), 'hidden', 'a key, Codex, Gemini: no button');
  assert.equal(remoteChip(true, null), 'off', 'nothing asked: grey');
  assert.equal(remoteChip(true, view('starting')), 'starting', 'asked, not answered: not blue yet');
  assert.equal(remoteChip(true, view('on')), 'on');
  assert.equal(remoteChip(true, view('on', true)), 'on');
  assert.equal(remoteChip(true, view('reconnecting')), 'reconnecting');
  assert.equal(remoteChip(true, view('stopping')), 'stopping');
  assert.equal(remoteChip(false, view('on')), 'on', 'on whatever the account says now: it can still be turned off');
});

test('remoteLink keeps claude.ai pages only', () => {
  assert.equal(remoteLink('https://claude.ai/code/session_01AbC'), 'https://claude.ai/code/session_01AbC');
  assert.equal(remoteLink('https://staging.claude.ai/code/session_1'), 'https://staging.claude.ai/code/session_1');
  for (const bad of ['http://claude.ai/code/x', 'https://claude.ai.evil.com/x', 'https://evilclaude.ai/x', 'https://user:pw@claude.ai/x', 'https://claude.ai:8443/x', 'javascript:alert(1)', 'claude.ai/code', '', 42, null, `https://claude.ai/${'a'.repeat(600)}`]) {
    assert.equal(remoteLink(bad), '', String(bad));
  }
});

test('remoteAfter follows the connection while it is on', () => {
  assert.deepEqual(remoteAfter(view('on'), 'connected'), view('on', true));
  assert.deepEqual(remoteAfter(view('on', true), 'reconnecting'), view('reconnecting', false));
  assert.deepEqual(remoteAfter(view('reconnecting'), 'connected'), view('on', true));
  assert.deepEqual(remoteAfter(view('on', true), 'something_new'), view('on', true));
  assert.equal(remoteAfter(view('on', true), 'failed'), null);
  assert.equal(remoteAfter(view('reconnecting'), 'policy_disabled'), null);
});

test('remoteAfter leaves a request under way to its answer', () => {
  // Claude Code says "ready" (and "failed" for a refusal) before it answers the request that turns it on.
  assert.deepEqual(remoteAfter(view('starting'), 'ready'), view('starting'));
  assert.deepEqual(remoteAfter(view('starting'), 'failed'), view('starting'));
  assert.deepEqual(remoteAfter(view('starting'), 'connected'), view('starting', true));
  assert.deepEqual(remoteAfter(view('stopping', true), 'failed'), view('stopping', false));
});

test('keepRemoteDue: asked when wanted, possible, ready, off and not declined; a failure waits longer each time', () => {
  const k = { wanted: true, capable: true, ready: true, active: false, declined: false, failures: 0, lastTry: 0 };
  assert.equal(keepRemoteDue(k, 0), true);
  for (const off of ['wanted', 'capable', 'ready'] as const) assert.equal(keepRemoteDue({ ...k, [off]: false }, 0), false, off);
  for (const on of ['active', 'declined'] as const) assert.equal(keepRemoteDue({ ...k, [on]: true }, 0), false, on);
  assert.equal(keepRemoteDue({ ...k, failures: 1, lastTry: 0 }, KEEP_RETRY_MS[0] - 1), false);
  assert.equal(keepRemoteDue({ ...k, failures: 1, lastTry: 0 }, KEEP_RETRY_MS[0]), true);
  assert.equal(keepRemoteDue({ ...k, failures: 2, lastTry: 0 }, KEEP_RETRY_MS[0]), false);
  assert.equal(keepRemoteDue({ ...k, failures: 99, lastTry: 0 }, KEEP_RETRY_MS.at(-1)!), true);
});

test('masterRestart: 3 restarts in 10 minutes, then none until the oldest leaves the window', () => {
  let h: number[] = [];
  for (const at of [0, 1000, 2000]) h = masterRestart(h, at)!;
  assert.deepEqual(h, [0, 1000, 2000]);
  assert.equal(masterRestart(h, 3000), null);
  assert.deepEqual(masterRestart(h, MASTER_RESTARTS.windowMs), [1000, 2000, MASTER_RESTARTS.windowMs]);
});
