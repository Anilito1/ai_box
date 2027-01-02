import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { ChatView } from './chat';

// What a capture leaves in the drafts when something happens while its picture is being read: the message field's own
// code, without a window. The same steps in the built app are in capture.test.ts.

interface Draft {
  text: string;
  attachments: { name: string }[];
}
interface Field {
  input: { value: string };
  attachments: Draft['attachments'];
  drafts: Map<string, Draft>;
  topic: { id: string } | null;
  said: string[];
  addCapture: ChatView['addCapture'];
  topicGone: ChatView['topicGone'];
  addFiles(files: File[], closed?: () => boolean): Promise<string | null>;
  keepDraft(): void;
  openDraft(): void;
}

let Chat: typeof ChatView;
/** Ends the reading of the picture, which then joins as a file: there is nothing here to decode it. */
let release: (() => void) | null = null;
const read = async () => {
  while (!release) await new Promise((r) => setImmediate(r));
  release();
  release = null;
};
before(async () => {
  const nothing = () => undefined;
  const page = { documentElement: { classList: { toggle: nothing } }, hasFocus: () => true, addEventListener: nothing };
  const createImageBitmap = () => new Promise((_, reject) => (release = () => reject(new Error('unreadable'))));
  // What the modules ask of the page as they load.
  Object.assign(globalThis, {
    window: globalThis,
    location: { search: '' },
    document: page,
    localStorage: { getItem: () => null, setItem: nothing },
    addEventListener: nothing,
    matchMedia: () => ({ matches: false, addEventListener: nothing }),
    IntersectionObserver: class {},
    hub: { onFocus: nothing },
    createImageBitmap,
  });
  // The watch for an untouched window is a minute long: it must not hold the test.
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((...args: Parameters<typeof real>) => real(...args).unref()) as typeof real;
  Chat = (await import('./chat')).ChatView;
  globalThis.setTimeout = real;
});

/** The message field of the master, on its topic "devis". */
function field(text = ''): Field {
  const nothing = () => undefined;
  const said: string[] = [];
  const own = {
    session: { id: 'master' },
    topic: { id: 'devis' },
    input: { value: text, focus: nothing, setSelectionRange: nothing },
    attachments: [],
    drafts: new Map(),
    preparing: 0,
    spoken: null,
    hub: { pathOf: () => '' },
    slash: { close: nothing, reset: nothing },
    history: { reset: nothing },
    said,
    attachError: (why: string) => void said.push(why),
    renderAttachments: nothing,
    syncSend: nothing,
  };
  const made = Object.create(Chat.prototype) as object;
  for (const [name, value] of Object.entries(own)) Object.defineProperty(made, name, { value, writable: true });
  return made as Field;
}
/** As the app does when another topic is opened. */
function show(f: Field, topic: string): void {
  f.keepDraft();
  f.topic = { id: topic };
  f.openDraft();
}
const picture = () => new File(['synthetic'], 'capture.png', { type: 'image/png' });
const names = (list: Draft['attachments']) => list.map((a) => a.name);

test('a capture and its words join what the draft holds', async () => {
  const f = field('Bonjour');
  const added = f.addCapture(picture(), 'Regarde', () => false);
  await read();
  assert.equal(await added, null);
  assert.equal(f.input.value, 'Bonjour\nRegarde');
  assert.deepEqual(names(f.attachments), ['capture.png']);
});

test('closed while its picture is read, a capture leaves the draft as it was', async () => {
  const f = field('Bonjour');
  let closed = false;
  const added = f.addCapture(picture(), 'Regarde', () => closed);
  closed = true;
  await read();
  assert.equal(await added, null);
  assert.equal(f.input.value, 'Bonjour');
  assert.deepEqual(f.attachments, []);
  assert.deepEqual(f.said, []);
  // A plain sketch takes the same way, without words; a pasted picture has no window to close.
  const sketch = f.addFiles([picture()], () => closed);
  await read();
  assert.equal(await sketch, null);
  assert.deepEqual(f.attachments, []);
  const pasted = f.addFiles([picture()]);
  await read();
  await pasted;
  assert.deepEqual(names(f.attachments), ['capture.png']);
});

test('another topic shown while its picture is read: the words go with it, in the draft it was for', async () => {
  const f = field('Bonjour');
  const added = f.addCapture(picture(), 'Pour le devis', () => false);
  show(f, 'logo');
  f.input.value = 'Le logo';
  await read();
  assert.equal(await added, null);
  assert.equal(f.input.value, 'Le logo');
  assert.deepEqual(f.attachments, []);
  show(f, 'devis');
  assert.equal(f.input.value, 'Bonjour\nPour le devis');
  assert.deepEqual(names(f.attachments), ['capture.png']);
});

test('its topic deleted while its picture is read: it is said, and the capture waits in its window', async () => {
  const f = field('Bonjour');
  const added = f.addCapture(picture(), 'Pour le devis', () => false);
  show(f, 'logo');
  f.topicGone('devis');
  await read();
  assert.match((await added) ?? '', /./);
  assert.deepEqual([...f.drafts].map(([key, d]) => [key, d.text, d.attachments]), [['master', 'Bonjour', []]]);
  assert.equal(f.input.value, '');
  assert.deepEqual(f.attachments, []);
});
