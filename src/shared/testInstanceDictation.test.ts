import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { carryDictation } from '../../scripts/testInstanceDictation.mjs';

const b64 = (s: string) => Buffer.from(s, 'latin1').toString('base64');
const REAL_KEY = b64('DPAPI\x01\x00\x00\x00real-sealed-key');
const TEST_KEY = b64('DPAPI\x01\x00\x00\x00test-sealed-key');
const STT = b64('v10 groq key blob');
const ACCOUNT = b64('v10 another account key');
const DICTATION = { enabled: true, language: 'fr-FR', key: 'Alt+Space', engine: 'api', preset: 'groq', model: 'whisper-large-v3-turbo', baseUrl: '' };

const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const write = (dir: string, file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value));

/** A real folder and a test one, as the two instances leave them; `test` gets its fixtures' config.json. */
function folders(over: { real?: Record<string, unknown>; test?: Record<string, unknown> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'carry-dictation-'));
  const real = join(root, 'real');
  const testDir = join(root, 'test');
  mkdirSync(real);
  mkdirSync(testDir);
  const files = {
    real: { 'config.json': { version: 2, dictation: DICTATION }, 'secrets.json': { 'stt:groq': STT, 'account:a-0000aaaa': ACCOUNT }, 'Local State': { os_crypt: { audit_enabled: true, encrypted_key: REAL_KEY } }, ...over.real },
    test: { 'config.json': { version: 2, speedrun: true }, 'Local State': { os_crypt: { audit_enabled: true, encrypted_key: TEST_KEY }, other: 1 }, ...over.test },
  };
  for (const [side, dir] of [['real', real], ['test', testDir]] as const) for (const [file, value] of Object.entries(files[side])) if (value !== undefined) write(dir, file, value);
  return { root, real, test: testDir, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('the dictation key and settings go to the test folder, with the real folder’s sealed key, and nothing else', () => {
  const f = folders({ test: { 'secrets.json': { forumToken: b64('v10 test token') } } });
  try {
    const before = ['config.json', 'secrets.json', 'Local State'].map((file) => readFileSync(join(f.real, file), 'utf8'));
    const said = carryDictation(f.real, f.test, 'win32');
    assert.deepEqual(read(f.test, 'secrets.json'), { 'stt:groq': STT });
    assert.deepEqual(read(f.test, 'Local State'), { os_crypt: { audit_enabled: true, encrypted_key: REAL_KEY }, other: 1 });
    assert.deepEqual(read(f.test, 'config.json'), { version: 2, speedrun: true, dictation: DICTATION });
    // The real folder is only read.
    assert.deepEqual(['config.json', 'secrets.json', 'Local State'].map((file) => readFileSync(join(f.real, file), 'utf8')), before);
    // What is said holds no value, and says what went.
    for (const secret of [STT, ACCOUNT, REAL_KEY]) assert.ok(!said.includes(secret));
    assert.match(said, /"groq".*1 other secret/);
  } finally {
    f.done();
  }
});

test('a test folder already under the real key keeps its own secrets', () => {
  const token = b64('v10 test token');
  const f = folders({ test: { 'Local State': { os_crypt: { encrypted_key: REAL_KEY } }, 'secrets.json': { forumToken: token } } });
  try {
    carryDictation(f.real, f.test, 'win32');
    assert.deepEqual(read(f.test, 'secrets.json'), { forumToken: token, 'stt:groq': STT });
  } finally {
    f.done();
  }
});

test('a fresh test folder (no Local State yet) gets one with the key alone', () => {
  const f = folders({ test: { 'Local State': undefined } });
  try {
    carryDictation(f.real, f.test, 'win32');
    assert.deepEqual(read(f.test, 'Local State'), { os_crypt: { encrypted_key: REAL_KEY } });
  } finally {
    f.done();
  }
});

test('nothing is written when it cannot be done', () => {
  const cases: [string, Parameters<typeof folders>[0], RegExp][] = [
    ['open test instance', {}, /close its window/],
    ['no key', { real: { 'secrets.json': { 'account:a-0000aaaa': ACCOUNT } } }, /no dictation key for "groq"/],
    ['no settings', { real: { 'config.json': { version: 2 } } }, /no dictation settings/],
    ['key not sealed for a Windows user', { real: { 'Local State': { os_crypt: { encrypted_key: b64('v10 not dpapi') } } } }, /not sealed/],
  ];
  for (const [what, over, error] of cases) {
    const f = folders(over);
    try {
      if (what === 'open test instance') writeFileSync(join(f.test, 'lockfile'), '');
      const before = readFileSync(join(f.test, 'Local State'), 'utf8');
      assert.throws(() => carryDictation(f.real, f.test, 'win32'), error, what);
      assert.equal(existsSync(join(f.test, 'secrets.json')), false, what);
      assert.equal(readFileSync(join(f.test, 'Local State'), 'utf8'), before, what);
      assert.equal(read(f.test, 'config.json').dictation, undefined, what);
    } finally {
      f.done();
    }
  }
});

test('away from Windows, the keychain’s key is the app’s: the blob alone travels', () => {
  const f = folders();
  try {
    carryDictation(f.real, f.test, 'darwin');
    assert.deepEqual(read(f.test, 'secrets.json'), { 'stt:groq': STT });
    assert.equal(read(f.test, 'Local State').os_crypt.encrypted_key, TEST_KEY);
  } finally {
    f.done();
  }
});
