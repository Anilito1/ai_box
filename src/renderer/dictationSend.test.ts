import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, test } from 'node:test';
import type { HubSnapshot, SessionView } from '../shared/types';
import { startApp, topic, type TestApp } from './testApp';

// Send asked during a dictation, in the built app, with a fake engine and microphone: what leaves the window is read
// where it arrives. The engine's events are sent by the test, so each case settles exactly when it says.

let ui: TestApp;
let sessions: SessionView[];
const worker = (id: string, name: string): SessionView => ({ ...sessions[0], id, name, role: 'worker', status: 'busy' });

before(async () => {
  ui = await startApp();
  sessions = await ui.page.evaluate(
    () =>
      new Promise<SessionView[]>((resolved) => {
        const { hub } = window as unknown as { hub: { onSnapshot(cb: (s: HubSnapshot) => void): void; ready(): void } };
        hub.onSnapshot((s) => resolved(s.sessions));
        hub.ready();
      }),
  );
  await ui.answer('dictation:support', { available: true, installed: true, streaming: true });
  await ui.answer('dictation:permission', { ok: true, error: '' });
  await ui.answer('dictation:start', { ok: true, error: '' });
  await ui.page.reload();
  await ui.page.waitForSelector('.composer-input', { state: 'attached' });
  await ui.page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
  await ui.record('session:send');
  await ui.record('dictation:stop');
  await ui.record('dictation:cancel');
});
after(() => ui?.quit());

const pane = '#pane-worker';
const field = () => ui.page.locator(`${pane} .composer-input`);
const mic = () => ui.page.locator(`${pane} .cbtn-mic`);
const send = () => ui.page.locator(`${pane} .send`);
const value = () => field().inputValue();
const hasText = (text: string) => ui.page.waitForFunction(([s, want]) => (document.querySelector(s) as HTMLTextAreaElement).value === want, [`${pane} .composer-input`, text] as const);
const released = () => ui.page.waitForFunction(() => document.querySelector('#pane-worker .cbtn-mic')?.getAttribute('aria-pressed') === 'false');
const note = () => ui.page.locator(`${pane} .attach-note`).textContent();
const engine = (event: unknown) => ui.send('dictation:event', event);
/** `[id, text, number of images, topic, number of files]` of each message that left. */
const sent = async () => {
  await ui.page.evaluate(() => (window as unknown as { hub: { getSettings(): Promise<unknown> } }).hub.getSettings());
  return ((await ui.recorded('session:send')) as [string, string, unknown[], string | null, unknown[]][]).map(([id, text, images, topic, files]) => [id, text, images.length, topic, files.length]);
};
const stops = async () => (await ui.recorded('dictation:stop')).length;

async function open(name: string): Promise<void> {
  await ui.page.click(`.card:has-text("${name}")`);
  await ui.page.waitForFunction((want) => document.querySelector('#pane-worker .pane-head')?.textContent?.includes(want), name);
}

/** A worker of its own, a draft in it, and a dictation that has said `partial`. */
let n = 0;
async function dictating(draft: string, partial: string): Promise<string> {
  const id = `w${++n}`;
  await ui.snapshot({ sessions: [sessions[0], worker(id, `poste-${n}`), worker(`${id}b`, `voisin-${n}`)] });
  await open(`poste-${n}`);
  await ui.record('session:send');
  await field().fill(draft);
  await mic().click();
  await ui.page.waitForSelector(`${pane} .cbtn-mic.recording`);
  if (partial) {
    await engine({ type: 'partial', text: partial });
    await hasText([draft, partial].filter(Boolean).join(' '));
  }
  return id;
}

/** The send button was pressed and the speech has ended: what is left is the engine's answer. */
async function asked(how: () => Promise<unknown> = () => send().click()): Promise<void> {
  const before = await stops();
  await how();
  const deadline = Date.now() + 10_000;
  while ((await stops()) === before) assert.ok(Date.now() < deadline, 'the recording never stopped');
}

afterEach(() => released());

test('send is on over an empty field while the turn runs, waits for the final words, and leaves once', async () => {
  const id = await dictating('', '');
  assert.equal(await send().isEnabled(), true);
  assert.equal(await send().getAttribute('class'), 'send', 'not the stop button');
  await asked(() => send().dblclick());
  assert.equal(await send().isDisabled(), true);
  assert.equal(await mic().getAttribute('class'), 'cbtn cbtn-icon cbtn-mic recording transcribing');
  await engine({ type: 'partial', text: 'lance les tes' });
  assert.deepEqual(await sent(), [], 'the words still being recognised never leave');
  await engine({ type: 'final', text: 'lance les tests' });
  await hasText('');
  assert.deepEqual(await sent(), [[id, 'lance les tests', 0, null, 0]]);
  assert.equal(await stops(), 1);
});

test('the typed text, the image and the file leave together with what was said', async () => {
  const id = await dictating('Regarde ça :', 'les deux');
  await ui.page.setInputFiles(`${pane} input[type=file]`, [
    { name: 'point.png', mimeType: 'image/png', buffer: readFileSync('assets/icon-macos.png') },
    { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('une note') },
  ]);
  await ui.page.waitForFunction(() => document.querySelectorAll('#pane-worker .attachments .attach').length === 2 && !(document.querySelector('#pane-worker .send') as HTMLButtonElement).disabled);
  await asked(() => field().press('Enter'));
  await field().press('Enter');
  await engine({ type: 'final', text: 'les deux fichiers' });
  await hasText('');
  assert.deepEqual(await sent(), [[id, 'Regarde ça : les deux fichiers', 1, null, 1]]);
});

test('nothing said over an empty field: nothing leaves and the microphone is free', async () => {
  await dictating('', '');
  await asked();
  await engine({ type: 'final', text: '' });
  await released();
  assert.deepEqual(await sent(), []);
  assert.equal(await value(), '');
});

test('the microphone button or Escape during the wait takes the send back, and the words still land', async () => {
  for (const takeBack of [() => mic().click(), () => ui.page.keyboard.press('Escape'), () => ui.page.keyboard.press('Alt+Space')]) {
    await dictating('Bonjour', 'à tous');
    await asked();
    await takeBack();
    await engine({ type: 'final', text: 'à toutes et à tous' });
    await hasText('Bonjour à toutes et à tous');
    assert.deepEqual(await sent(), []);
    await field().fill('');
  }
});

test('an engine error sends nothing, keeps what was heard and says so', async () => {
  await dictating('Bonjour', 'les premiers mots');
  await asked();
  await engine({ type: 'error', code: 'recognition', message: 'x' });
  await released();
  assert.equal(await value(), 'Bonjour les premiers mots');
  assert.deepEqual(await sent(), []);
  assert.match((await note()) ?? '', /La dictée s’est arrêtée.*Rien n’a été envoyé/);
  assert.equal(await field().evaluate((e) => (e as HTMLTextAreaElement).readOnly), false);
});

test('a recording cut short by the service sends nothing', async () => {
  await dictating('', 'le début');
  await asked();
  await engine({ type: 'final', text: 'le début seulement', cut: true });
  await hasText('le début seulement');
  assert.deepEqual(await sent(), []);
  assert.match((await note()) ?? '', /trop long.*Rien n’a été envoyé/);
});

test('a final text that never comes: the words so far stay, nothing leaves, the engine is dropped', async () => {
  await dictating('Bonjour', 'en cours');
  const cancels = (await ui.recorded('dictation:cancel')).length;
  await asked();
  await ui.page.waitForSelector(`${pane} .cbtn-mic[aria-pressed=false]`, { timeout: 20_000 });
  assert.equal(await value(), 'Bonjour en cours');
  assert.deepEqual(await sent(), []);
  assert.equal((await ui.recorded('dictation:cancel')).length, cancels + 1);
  assert.match((await note()) ?? '', /Rien n’a été envoyé/);
});

test('another worker is opened during the wait: the message leaves for the one it was spoken to', async () => {
  const id = await dictating('Pour le premier :', 'vas');
  await asked();
  await open(`voisin-${n}`);
  assert.equal(await value(), '');
  assert.equal(await field().evaluate((e) => (e as HTMLTextAreaElement).readOnly), false);
  await field().fill('pour le voisin');
  await field().press('Escape'); // Its own turn's: the send goes on.
  await mic().click();
  assert.equal(await note(), 'Transcription…');
  await engine({ type: 'final', text: 'vas-y' });
  assert.deepEqual(await sent(), [[id, 'Pour le premier : vas-y', 0, null, 0]]);
  assert.equal(await value(), 'pour le voisin');
  await open(`poste-${n}`);
  assert.equal(await value(), '');
});

test('back on it before the text is in: the field writes again, then sends', async () => {
  const id = await dictating('', 'un');
  await asked();
  await open(`voisin-${n}`);
  await open(`poste-${n}`);
  assert.equal(await value(), 'un');
  assert.equal(await send().isDisabled(), true);
  await engine({ type: 'final', text: 'un deux' });
  await hasText('');
  assert.deepEqual(await sent(), [[id, 'un deux', 0, null, 0]]);
});

test('a failure after leaving: nothing is sent, and the text waits in its own conversation', async () => {
  await dictating('Brouillon', 'dicté');
  await asked();
  await open(`voisin-${n}`);
  await engine({ type: 'error', code: 'network', message: 'x' });
  assert.match((await note()) ?? '', /dans l’autre conversation/);
  assert.equal(await value(), '');
  await open(`poste-${n}`);
  assert.equal(await value(), 'Brouillon dicté');
  assert.deepEqual(await sent(), []);
  await field().fill('');
});

test('a worker that is gone before the text is in gets nothing', async () => {
  await dictating('Salut', 'toi');
  await asked();
  const cancels = (await ui.recorded('dictation:cancel')).length;
  await ui.snapshot({ sessions: [sessions[0]] });
  await ui.page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
  await engine({ type: 'final', text: 'toi' });
  assert.deepEqual(await sent(), []);
  assert.equal((await ui.recorded('dictation:cancel')).length, cancels + 1);
});

test('a microphone refused while send is asked: nothing leaves, the draft stays, the refusal is said', async () => {
  await ui.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dictation:permission');
    ipcMain.handle('dictation:permission', () => new Promise((r) => setTimeout(() => r({ ok: false, error: 'denied' }), 1500)));
  });
  await ui.snapshot({ sessions: [sessions[0], worker('r', 'refus')] });
  await open('refus');
  await ui.record('session:send');
  await field().fill('Brouillon');
  await mic().click();
  await send().click();
  await released();
  assert.equal(await value(), 'Brouillon');
  assert.match((await note()) ?? '', /refusé.*Rien n’a été envoyé/);
  assert.deepEqual(await sent(), []);
  await field().fill('');
  await ui.answer('dictation:permission', { ok: true, error: '' });
});

test('a microphone that is unplugged: the speech ends, its words stay, nothing leaves', async () => {
  await ui.page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = new AudioContext().createMediaStreamDestination().stream;
      (window as unknown as { unplug(): void }).unplug = () => void stream.getAudioTracks()[0].dispatchEvent(new Event('ended'));
      return stream;
    };
  });
  await dictating('', 'avant la coupure');
  await asked(() => ui.page.evaluate(() => (window as unknown as { unplug(): void }).unplug()));
  assert.match((await note()) ?? '', /micro a été coupé/);
  await send().click();
  assert.match((await note()) ?? '', /micro a été coupé.*Rien n’a été envoyé/);
  await engine({ type: 'final', text: 'avant la coupure' });
  await hasText('avant la coupure');
  assert.deepEqual(await sent(), []);
  await field().fill('');
});

test('in the master, another topic is opened during the wait: the message leaves under the one it was spoken in', async () => {
  await ui.snapshot({ sessions: [sessions[0]], topics: [topic('export', 'Export'), topic('entretien', 'Entretien')] });
  const master = '#pane-master';
  const input = ui.page.locator(`${master} .composer-input`);
  const speak = async () => {
    await ui.page.click('.topic[data-topic="export"]');
    await ui.record('session:send');
    await ui.page.locator(`${master} .cbtn-mic`).click();
    await ui.page.waitForSelector(`${master} .cbtn-mic.recording`);
    await asked(() => ui.page.locator(`${master} .send`).click());
  };
  await speak();
  await ui.page.click('.topic[data-topic="entretien"]');
  assert.equal(await input.inputValue(), '');
  await engine({ type: 'final', text: 'le sujet export' });
  assert.deepEqual(await sent(), [['master', 'le sujet export', 0, 'export', 0]]);
  assert.equal(await input.inputValue(), '');
  // Its topic removed meanwhile: nothing leaves, and the words join the field of the whole conversation.
  await speak();
  await ui.page.click('.topic[data-topic="entretien"]');
  await ui.snapshot({ topics: [topic('entretien', 'Entretien')] });
  await engine({ type: 'final', text: 'des mots à garder' });
  assert.deepEqual(await sent(), []);
  await ui.page.click('.topic-all');
  await ui.page.waitForFunction(() => (document.querySelector('#pane-master .composer-input') as HTMLTextAreaElement).value === 'des mots à garder');
  await input.fill('');
});

test('send taken back, then another worker opened: the words still wait in their own conversation', async () => {
  await dictating('Brouillon', 'gardé');
  await asked();
  await ui.page.keyboard.press('Escape');
  await open(`voisin-${n}`);
  await engine({ type: 'final', text: 'gardé jusqu’au bout' });
  assert.equal(await value(), '');
  await open(`poste-${n}`);
  assert.equal(await value(), 'Brouillon gardé jusqu’au bout');
  assert.deepEqual(await sent(), []);
  await field().fill('');
});

test('another topic removed during the wait: its draft is not sent with the message, and is kept', async () => {
  await ui.snapshot({ sessions: [sessions[0]], topics: [topic('export', 'Export'), topic('entretien', 'Entretien')] });
  const input = ui.page.locator('#pane-master .composer-input');
  await ui.page.click('.topic[data-topic="export"]');
  await input.fill('brouillon du sujet export');
  await ui.page.click('.topic-all');
  await input.fill('');
  await ui.record('session:send');
  await ui.page.locator('#pane-master .cbtn-mic').click();
  await ui.page.waitForSelector('#pane-master .cbtn-mic.recording');
  await asked(() => ui.page.locator('#pane-master .send').click());
  await ui.snapshot({ topics: [topic('entretien', 'Entretien')] });
  await engine({ type: 'final', text: 'pour tous les sujets' });
  assert.deepEqual(await sent(), [['master', 'pour tous les sujets', 0, null, 0]]);
  await ui.page.waitForFunction(() => (document.querySelector('#pane-master .composer-input') as HTMLTextAreaElement).value === 'brouillon du sujet export');
  await input.fill('');
});
