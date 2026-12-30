import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { ChatItem } from '../shared/types';
import { startApp, type TestApp } from './testApp';

// The conversation follows its end as text comes, also on a machine slow to draw it, and never pulls down one who went
// up to read, by however little.

let ui: TestApp;
const CHAT = '#pane-master .chat';
const JUMP = '#pane-master .chat-jump';
const said = (i: number): ChatItem => ({ kind: 'assistant', id: `a${i}`, text: `Réponse ${i}. ${'Une phrase de plus. '.repeat(12)}`, live: false });
const talk = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => said(from + i));

before(async () => {
  ui = await startApp();
});
after(() => ui.quit());

const frames = (n = 3) => ui.page.evaluate(async (count) => { for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
/** Where the view is, what is left below it, and whether it is offered to go to the end. */
const view = () =>
  ui.page.evaluate((s) => {
    const chat = document.querySelector(s) as HTMLElement;
    return { top: Math.round(chat.scrollTop), left: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight), jump: (document.querySelector('#pane-master .chat-jump') as HTMLElement).checkVisibility() };
  }, CHAT);
const atEnd = async (when: string) => {
  const now = await view();
  assert.ok(now.left <= 1 && !now.jump, `${when}: ${JSON.stringify(now)}`);
};

beforeEach(async () => {
  await ui.items('master', talk(0, 30), true);
  if ((await view()).jump) await ui.page.click(JUMP);
  await frames();
  await atEnd('at first');
});

/** A reply that grows at every frame, in the page itself: nothing of it waits for the test. */
const streaming = async (during: () => Promise<void>, by = 6) => {
  await ui.page.evaluate(([s, more]) => {
    const text = document.createElement('div');
    document.querySelector(`${s} .chat-inner`)?.append(text);
    let height = 0;
    const grow = () => {
      if (!text.isConnected) return;
      text.style.height = `${(height += more)}px`;
      requestAnimationFrame(grow);
    };
    text.className = 'test-growing';
    grow();
  }, [CHAT, by] as const);
  await frames();
  await during();
  await frames(20);
  const now = await view();
  await ui.page.evaluate(() => document.querySelector('.test-growing')?.remove());
  return now;
};

test('text that comes between a move to the end and the word of it is followed', async () => {
  const lost = await ui.page.evaluate(async (s) => {
    const inner = document.querySelector(`${s} .chat-inner`) as HTMLElement;
    const jump = document.querySelector('#pane-master .chat-jump') as HTMLElement;
    const added: HTMLElement[] = [];
    const add = () => {
      const el = document.createElement('div');
      el.style.height = '60px';
      inner.append(el);
      added.push(el);
    };
    let count = 0;
    for (let i = 0; i < 10; i++) {
      add();
      // The view goes to its end as this frame is drawn; the page hears of it at the next one, longer again.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      add();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!jump.hidden) count++;
    }
    for (const el of added) el.remove();
    return count;
  }, CHAT);
  assert.equal(lost, 0);
});

test('messages that come one upon another are followed, and a conversation sent again', async () => {
  for (let i = 30; i < 60; i++) await ui.send('hub:items', 'master', [said(i)], false);
  await frames();
  await atEnd('after the messages');
  for (let i = 0; i < 6; i++) {
    await ui.send('hub:items', 'master', [], true);
    await ui.send('hub:items', 'master', talk(0, 40), true);
    await frames();
    await atEnd(`sent again, ${i}`);
  }
});

/** The view once the browser, which scrolls smoothly, has brought it where one asked. */
const stopped = async () => {
  await ui.page.waitForSelector(JUMP, { state: 'visible' });
  for (let was = await view(); ; ) {
    await ui.page.waitForTimeout(150);
    const now = await view();
    if (now.top === was.top || !now.jump) return now;
    was = now;
  }
};
/** The keys scroll what was last clicked. */
const press = (key: string) => async () => {
  await ui.page.locator(CHAT).evaluate((chat) => {
    (chat as HTMLElement).tabIndex = -1;
    (chat as HTMLElement).focus();
  });
  await ui.page.keyboard.press(key);
};
const over = async (x: number, fromEnd: number) => {
  const box = await ui.page.locator(CHAT).boundingBox();
  assert.ok(box);
  await ui.page.mouse.move(x < 0 ? box.x + box.width + x : box.x + x, box.y + box.height - fromEnd);
};
const wheel = (by: number) => async () => {
  await over(8, 200); // Beside the messages: an open step scrolls by itself.
  await ui.page.mouse.wheel(0, by);
};
const up: Record<string, () => Promise<void>> = {
  'a notch of the wheel': wheel(-120),
  'a hair on the touchpad': wheel(-4),
  'a crawl on the touchpad': async () => {
    await over(200, 200);
    for (let i = 0; i < 12; i++) {
      await ui.page.mouse.wheel(0, -1);
      await frames(1);
    }
  },
  'the up key': press('ArrowUp'),
  'a page': press('PageUp'),
  'the scroll bar': async () => {
    await over(-4, 20);
    await ui.page.mouse.down();
    for (const fromEnd of [30, 45, 60]) {
      await frames();
      await over(-4, fromEnd);
    }
    await frames();
    await ui.page.mouse.up();
  },
};
for (const [how, go] of Object.entries(up))
  test(`one who goes up by ${how} while a reply comes stays there`, async () => {
    let then = await view();
    const now = await streaming(async () => {
      await go();
      await ui.page.waitForTimeout(400);
      then = await stopped();
    });
    assert.ok(then.jump && now.jump, `it still follows: ${JSON.stringify([then, now])}`);
    assert.equal(now.top, then.top);
    assert.ok(now.left > then.left, 'the reply went on');
  });

test('one who goes up while nothing comes is not taken down by what comes next, and follows again once back near the end', async () => {
  await wheel(-20)();
  const { top } = await stopped();
  for (let i = 30; i < 34; i++) await ui.items('master', [said(i)]);
  const now = await view();
  assert.ok(now.jump && now.left > 100, JSON.stringify(now));
  assert.equal(now.top, top);
  await wheel(now.left - 30)();
  await ui.page.waitForSelector(JUMP, { state: 'hidden' });
  await ui.items('master', [said(34)]);
  await frames();
  await atEnd('back near the end');
});

test('a conversation made shorter by a draft or its window keeps the end in view, and the place of one who reads higher up', async () => {
  await ui.items('master', talk(0, 200), true);
  await frames();
  const draft = (text: string) => ui.page.locator('#pane-master .composer-input').fill(text);
  const tall = (height: number) => ui.app.evaluate(({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1300, h), height);
  const drawn = async (what: Promise<void>) => {
    await what;
    await ui.page.waitForTimeout(100);
    return view();
  };
  for (const change of [() => draft('a\nb\nc\nd\ne\nf'), () => draft(''), () => tall(500), () => tall(800)]) {
    await drawn(change());
    await atEnd(String(change));
  }
  await wheel(-600)();
  const { top } = await drawn(frames());
  for (const change of [() => draft('a\nb\nc\nd\ne\nf'), () => draft(''), () => tall(500), () => tall(800)]) assert.equal((await drawn(change())).top, top, String(change));
  assert.ok((await view()).jump);
});

test('one who comes back down by the keys while a reply comes follows it again', async () => {
  await press('PageUp')();
  assert.ok((await stopped()).jump);
  const now = await streaming(async () => {
    await press('End')();
    await ui.page.waitForTimeout(600);
  }, 1);
  assert.ok(now.left <= 6 && !now.jump, JSON.stringify(now));
});

test('steps that fold under a reader near the end do not take the view down with what comes next', async () => {
  await ui.page.evaluate((s) => {
    const steps = document.createElement('div');
    steps.className = 'test-steps';
    steps.style.height = '300px';
    document.querySelector(`${s} .chat-inner`)?.append(steps);
  }, CHAT);
  await frames();
  await atEnd('the steps');
  await wheel(-120)();
  const then = await stopped();
  await ui.page.evaluate(() => document.querySelector('.test-steps')?.remove());
  await frames(6);
  assert.ok((await view()).left <= 1, 'the end came to the reader');
  // As there is room again, the browser puts back what one was reading where it was: no further down.
  const now = await streaming(() => frames(60));
  assert.ok(now.jump && now.top <= then.top && now.left > 100, JSON.stringify([then, now]));
  await frames();
  assert.ok((await view()).left <= 1);
  await wheel(60)();
  await frames();
  await atEnd('asked for by going down, with nothing left below');
});

test('steps that fold until all is in view leave one who went up where they are; a wheel turned sideways too', async () => {
  await ui.items('master', talk(0, 5), true);
  await ui.page.evaluate((s) => {
    const steps = document.createElement('div');
    steps.className = 'test-steps';
    steps.style.height = '500px';
    document.querySelector(`${s} .chat-inner`)?.append(steps);
  }, CHAT);
  await frames();
  await wheel(-120)();
  const then = await stopped();
  assert.ok(then.jump);
  await ui.page.evaluate(() => document.querySelector('.test-steps')?.remove());
  await frames(6);
  assert.deepEqual(await view(), { top: 0, left: 0, jump: true });
  await ui.page.mouse.wheel(40, 0);
  const now = await streaming(() => frames(80));
  assert.ok(now.jump && now.top <= then.top && now.left > 0, JSON.stringify([then, now]));
});

test('steps that fold above as text comes, right after a click, leave the conversation following it', async () => {
  await ui.page.evaluate((s) => {
    const steps = document.createElement('div');
    steps.className = 'test-steps';
    steps.style.height = '200px';
    document.querySelector(`${s} .chat-inner`)?.prepend(steps);
  }, CHAT);
  await frames();
  await over(200, 200);
  await ui.page.mouse.down();
  const now = await streaming(async () => {
    await ui.page.evaluate(() => document.querySelector('.test-steps')?.remove());
    await ui.page.mouse.up();
    await ui.page.waitForTimeout(400);
    await frames();
  });
  assert.ok(now.left <= 6 && !now.jump, JSON.stringify(now));
});

test('a conversation emptied while one reads higher up, then sent anew, is shown at its end', async () => {
  await wheel(-300)();
  assert.ok((await stopped()).jump);
  await ui.items('master', [], true);
  await ui.items('master', talk(0, 40), true);
  await atEnd('sent anew');
});

test('a step opened, read then closed at the end leaves the conversation following it', async () => {
  const step: ChatItem = { kind: 'tool', id: 't1', name: 'Commande', summary: 'ls', detail: Array.from({ length: 80 }, (_, i) => `ligne ${i}`).join('\n'), diff: false, result: 'ok', isError: false };
  await ui.items('master', [step]);
  const toggle = () => ui.page.locator(`${CHAT} .step summary`).last().evaluate((el) => (el as HTMLElement).click());
  await toggle();
  await frames();
  await wheel(-60)();
  await stopped();
  await toggle();
  await frames(5);
  await atEnd('closed again');
  assert.ok((await streaming(() => frames(10))).left <= 6);
});

test('a conversation hidden then shown again is where it was: at its end, or where one was reading', async () => {
  const away = async () => {
    const show = (value: string) => ui.page.evaluate(([s, v]) => void ((document.querySelector(s) as HTMLElement).style.display = v), [CHAT, value] as const);
    await show('none');
    await frames();
    await show('');
    await frames();
  };
  await away();
  await atEnd('following');
  await wheel(-300)();
  const then = await stopped();
  await away();
  assert.deepEqual(await view(), then);
});

test('a gesture that moves nothing leaves it following', async () => {
  const now = await streaming(async () => {
    await over(200, 200);
    await ui.page.mouse.down();
    await ui.page.mouse.up();
    await ui.page.locator('#pane-master .composer-input').press('ArrowUp');
    await ui.page.waitForTimeout(400);
    await frames();
  });
  assert.ok(now.left <= 6 && !now.jump, JSON.stringify(now));
});

test('a conversation emptied then sent anew right after a gesture is shown at its end at once', async () => {
  await over(200, 200);
  await ui.page.mouse.down();
  await ui.page.mouse.up();
  await ui.items('master', [], true);
  await ui.items('master', talk(0, 40), true);
  await atEnd('sent anew');
});
