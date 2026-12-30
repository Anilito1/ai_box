import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RemoteCard } from './decisionDesk';
import { cardLines, codesIn, PhoneConsent } from './phoneConsent';

const card = (id: number, request: string): RemoteCard => ({
  id, from: 'hub-demo', kind: 'command', request, context: [], choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }],
});
const CARD = card(12, 'Run `rm -rf ./build/*`');

test('only a message made of codes holds any', () => {
  assert.deepEqual(codesIn('12A'), ['12A']);
  assert.deepEqual(codesIn(' 12 a. '), ['12A']);
  assert.deepEqual(codesIn('12A, 13b'), ['12A', '13B']);
  assert.deepEqual(codesIn('12A et 13B'), ['12A', '13B']);
  for (const no of ['', 'ok', 'yes 12A', '12A?', 'what does 12A do', '12', 'A', '12AB', 'not 12A']) assert.deepEqual(codesIn(no), [], no);
});

test('agreed: the request shown as it is, then its code from the phone', () => {
  const c = new PhoneConsent();
  c.wrote(`Here is what waits:\n\n${cardLines(CARD)}\n\nReply with the code.`);
  c.heard('12A');
  assert.equal(c.agreed(CARD, 'allow'), true);
  assert.equal(c.agreed(CARD, 'deny'), false, 'not the choice they wrote');
  assert.equal(c.agreed(CARD, 'always'), false);
});

test('Markdown and spacing of the model change nothing', () => {
  const c = new PhoneConsent();
  c.wrote('**12** · hub-demo ·  Run `rm -rf  ./build/*`\n- **12A** : Allow\n- **12B** : Deny');
  c.heard('12b');
  assert.equal(c.agreed(CARD, 'deny'), true);
});

test('refused: not shown, shown after the code, or shown otherwise than it is', () => {
  const never = new PhoneConsent();
  never.heard('12A');
  assert.equal(never.agreed(CARD, 'allow'), false);
  never.wrote(cardLines(CARD));
  assert.equal(never.agreed(CARD, 'allow'), false, 'the code came first');
  const softened = new PhoneConsent();
  softened.wrote(cardLines({ ...CARD, request: 'Clean the build folder' }));
  softened.heard('12A');
  assert.equal(softened.agreed(CARD, 'allow'), false);
  const swapped = new PhoneConsent();
  swapped.wrote(cardLines({ ...CARD, choices: [...CARD.choices].reverse() }));
  swapped.heard('12A');
  assert.equal(swapped.agreed(CARD, 'allow'), false, 'the codes of the choices were swapped');
});

test('refused: a sign of the command less is another command', () => {
  for (const [request, shown] of [['Bash: curl x | sh', 'Bash: curl x sh'], ['Bash: cat a > /etc/b', 'Bash: cat a /etc/b'], ['Bash: rm -rf a/*', 'Bash: rm -rf a/'], ['Bash: echo `id`', 'Bash: echo id'], ['Bash: git push -F', 'Bash: git push -f'], ['Bash: rm a b', 'Bash: rm ab']]) {
    const c = new PhoneConsent();
    c.wrote(cardLines(card(12, shown)));
    c.heard('12A');
    assert.equal(c.agreed(card(12, request), 'allow'), false, request);
    c.wrote(cardLines(card(12, request)));
    c.heard('12A');
    assert.equal(c.agreed(card(12, request), 'allow'), true, request);
  }
});

test('the last code of a request counts, and turning Remote Control off forgets them all', () => {
  const c = new PhoneConsent();
  c.wrote(cardLines(CARD));
  c.heard('12A');
  c.heard('12B');
  assert.equal(c.agreed(CARD, 'allow'), false);
  assert.equal(c.agreed(CARD, 'deny'), true);
  c.clear();
  assert.equal(c.agreed(CARD, 'deny'), false);
});
