import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBatch, dayText, emptyDay } from '../shared/uiUsage';
import { clickId, isUserClick, UsageCounter, type ElementNames } from './usageCount';

/** An element as the page has them, its text included: reading the text, the title, the link or the value fails the test. */
function el(tag: string, attrs: Record<string, string> = {}, parent: ElementNames | null = null): ElementNames {
  const secret = (name: string) => ({ get: () => assert.fail(`${name} was read`) });
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id ?? '',
    parentElement: parent,
    getAttribute(name: string) {
      assert.ok(['data-track', 'data-view', 'class', 'role', 'type'].includes(name), `${name} was read`);
      return attrs[name] ?? null;
    },
  };
  return Object.defineProperties(node, { textContent: secret('textContent'), innerText: secret('innerText'), innerHTML: secret('innerHTML'), title: secret('title'), value: secret('value'), href: secret('href'), dataset: secret('dataset') });
}

test('a click counts under the name its control was given, from anything inside it', () => {
  const button = el('button', { 'data-track': 'nav.ideas', class: 'btn' });
  assert.equal(clickId(button), 'nav.ideas');
  assert.equal(clickId(el('path', {}, el('svg', { class: 'ico' }, button))), 'nav.ideas');
  // A button of its own inside a named card is that button.
  const card = el('div', { 'data-track': 'side.worker', class: 'card' });
  assert.equal(clickId(el('button', { 'data-track': 'side.worker-stop' }, card)), 'side.worker-stop');
});

test('without a name, its zone, what it is and its class', () => {
  const caps = el('div', { id: 'caps', class: 'setup', 'data-view': 'skills' }, el('body'));
  assert.equal(clickId(el('button', { class: 'btn small caps-chip active' }, caps)), 'skills:button:caps-chip');
  assert.equal(clickId(el('a', { class: 'link' }, el('div', { class: 'composer' }))), 'composer:link:link');
  assert.equal(clickId(el('input', { type: 'checkbox' }, el('div', { 'data-view': 'settings.general' }))), 'settings:checkbox');
  assert.equal(clickId(el('button', { class: 'btn primary' })), 'app:button');
  assert.equal(clickId(el('div', { role: 'menuitem', class: 'menu-item' }, el('div', { id: 'menu' }))), 'menu:menuitem:menu-item');
});

test('a click in a message is in the conversation, whatever the message says it is', () => {
  const message = el('div', { class: 'md' }, el('div', { class: 'msg msg-assistant' }, el('div', { class: 'pane', id: 'pane-master' }, el('body'))));
  for (const id of ['caps', 'setup', 'menu']) assert.equal(clickId(el('a', {}, el('div', { id }, message))), 'chat:link');
  assert.equal(clickId(el('a', { id: 'repos' }, message)), 'chat:link');
  // Shown by a panel, a message is in that panel.
  assert.equal(clickId(el('a', {}, el('p', { id: 'caps' }, el('div', { class: 'md' }, el('div', { 'data-view': 'subagent' }))))), 'subagent:link');
});

test('a key held counts once', () => {
  const c = new UsageCounter();
  for (const repeat of [false, true, true]) c.use('key.decisions', { repeat });
  c.use('key.decisions', { repeat: false });
  assert.deepEqual(c.take(0), { uses: { 'key.decisions': 2 }, views: {} });
});

test('a click counts when it is the user who makes it, once for a key held down', () => {
  const mouse = { isTrusted: true, detail: 1 };
  const key = { isTrusted: true, detail: 0 };
  assert.ok(isUserClick(mouse, false));
  assert.ok(isUserClick(key, false));
  assert.ok(!isUserClick(key, true), 'Enter held on a button: a click each time it repeats');
  assert.ok(isUserClick(mouse, true), 'the mouse, a key being held');
  assert.ok(!isUserClick({ isTrusted: false, detail: 0 }, false), 'made by the code');
});

test('a click on no control counts for nothing, nor one in a text field', () => {
  assert.equal(clickId(el('p', {}, el('div', { class: 'msg' }, el('div', { id: 'pane-master' })))), null);
  assert.equal(clickId(el('textarea', {}, el('div', { class: 'composer' }))), null);
  assert.equal(clickId(el('input', { type: 'text' })), null);
  assert.equal(clickId(null), null);
});

test('whatever an element says, none of it is counted', () => {
  const said = 'Refund Alice Martin, see /home/user/shop';
  const named = { id: 'shop-website', 'aria-label': said, title: said, 'data-id': said };
  const targets = [
    el('button', { ...named, class: `btn ${said}`, 'data-track': said }),
    el('button', { ...named, 'data-track': 'side.alice-martin', role: said }),
    el('a', { ...named, href: 'https://example.com/alice', 'data-view': said }),
    el('button', { class: 'btn' }, el('div', { ...named, 'data-view': said, class: said })),
  ];
  const counter = new UsageCounter();
  for (const target of targets) {
    const id = clickId(target);
    assert.ok(id);
    counter.use(id);
  }
  counter.show([said, 'purge'], [said, 'purge'], 0);
  const batch = counter.take(10);
  const d = emptyDay('2027-01-31');
  assert.equal(addBatch(d, batch), true);
  for (const text of [JSON.stringify(batch), dayText(d)]) assert.doesNotMatch(text, /alice|martin|refund|shop|example/i);
});

test('time counts for what is in front, while someone watches', () => {
  const c = new UsageCounter();
  c.show(['master'], ['master'], 0);
  c.watch(true, 1_000);
  // A panel over the conversation: the conversation stays open, its time stops.
  c.show(['master', 'purge'], ['purge'], 4_000);
  c.show(['master'], ['master'], 9_000);
  c.watch(false, 10_000);
  c.watch(true, 60_000);
  assert.deepEqual(c.take(61_000), { uses: {}, views: { master: { opens: 1, ms: 5_000 }, purge: { opens: 1, ms: 5_000 } } });
  // Nothing twice: the next report starts where this one stopped.
  assert.deepEqual(c.take(63_000), { uses: {}, views: { master: { opens: 0, ms: 2_000 } } });
  c.watch(false, 63_000);
  assert.equal(c.take(99_000), null);
});

test('the computer asleep is not time in front of the app', () => {
  const c = new UsageCounter();
  c.show(['master'], ['master'], 0);
  c.watch(true, 0);
  c.take(60_000);
  // Eight hours on the clock, and nobody there.
  const woken = 60_000 + 8 * 3_600_000;
  assert.equal(c.take(woken), null);
  assert.deepEqual(c.take(woken + 30_000), { uses: {}, views: { master: { opens: 0, ms: 30_000 } } });
});
