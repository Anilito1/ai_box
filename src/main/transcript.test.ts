import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTONOMY_PROMPTS } from '../shared/autonomy';
import { digest } from '../shared/passation';
import { setLang } from './i18n';
import { attachedFiles, capturedLine, fileLine, userTextItem, visibleText } from './transcript';

const PDF = 'C:\\data\\attachments\\u1\\Devis été [final].pdf';

test('attached files reach the model by their path; the user sees them by name, after a restart too', () => {
  for (const lang of ['fr', 'en'] as const) {
    setLang(lang);
    const text = ['Lis ce devis', capturedLine('C:\\data\\attachments\\capture-1.png'), fileLine(PDF), fileLine('/home/a/notes')].join('\n');
    assert.equal(visibleText(text), 'Lis ce devis');
    const files = [
      { name: 'Devis été [final].pdf', path: PDF },
      { name: 'notes', path: '/home/a/notes' },
    ];
    assert.deepEqual(attachedFiles(text), files);
    assert.deepEqual(userTextItem([{ type: 'text', text }], 'u'), { kind: 'user', id: 'u', text: 'Lis ce devis', images: [], files });
  }
});

test('a message of files alone still comes back', () => {
  setLang('fr');
  const item = userTextItem([{ type: 'text', text: fileLine('C:\\x\\data.zip') }], 'u');
  assert.deepEqual(item, { kind: 'user', id: 'u', text: '', images: [], files: [{ name: 'data.zip', path: 'C:\\x\\data.zip' }] });
});

test('a line the user writes that only starts like an attachment stays', () => {
  setLang('fr');
  assert.equal(visibleText('[Fichier joint : a] puis la suite'), '[Fichier joint : a] puis la suite');
});

test('the note carried to another account keeps the paths of the attached files', () => {
  const note = digest([{ kind: 'user', id: 'u', text: '', images: [], files: [{ name: 'Devis.pdf', path: PDF }] }]);
  assert.ok(note.includes(PDF), note);
});

test('a check round and the end of a background task are not the words of the user', () => {
  setLang('fr');
  const read = (text: string, round = '') => userTextItem([{ type: 'text', text }], 'u', round);
  const round = { kind: 'peer', id: 'u', from: 'hub', auto: 'round' };
  assert.deepEqual(read('[Ronde autonome] Regarde les workers.'), { ...round, text: 'Regarde les workers.' });
  assert.deepEqual(read(`[Hub] ${AUTONOMY_PROMPTS.fr}`), { ...round, text: AUTONOMY_PROMPTS.fr });
  assert.deepEqual(read('[Hub] Fais le tour des chantiers.', 'Fais le tour des chantiers.'), { ...round, text: 'Fais le tour des chantiers.' });
  assert.deepEqual(read('[Hub] Dépendances installées.', 'Fais le tour.'), { kind: 'peer', id: 'u', from: 'hub', text: 'Dépendances installées.' });
  assert.equal(read('Fais le tour des chantiers.', 'Fais le tour des chantiers.')?.kind, 'user');
  const task = (inner: string) => read(`<task-notification>\n<task-id>b1</task-id>\n${inner}\n</task-notification>`);
  assert.deepEqual(task('<status>failed</status>\n<summary>Essais : échec</summary>'), { kind: 'peer', id: 'u', from: 'hub', text: 'Essais : échec', auto: 'task' });
  assert.deepEqual(task(''), { kind: 'peer', id: 'u', from: 'hub', text: '', auto: 'task' });
});

test('the summary a compaction leaves for the model is not a message of the user', () => {
  const read = (text: string) => userTextItem([{ type: 'text', text }], 'u');
  assert.equal(read('This session is being continued from a previous conversation that ran out of context. The summary below covers…'), null);
  assert.equal(read('Reprends la session.')?.kind, 'user');
});
