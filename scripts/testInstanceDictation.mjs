// The real AI Box's dictation carried into a test instance's data folder (docs/test-instance.md): its settings and the
// key of its transcription service, still encrypted. Nothing is decrypted here, and nothing but names is said.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const writeJson = (file, value, options) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, options?.pretty ? 2 : undefined), options?.mode ? { mode: options.mode } : undefined);
  renameSync(`${file}.tmp`, file);
};

/**
 * Carries the dictation of the real instance (`real`, its data folder) into the test one (`test`): the `dictation`
 * block of config.json, and the one key it uses (`stt:<preset>` of secrets.json), as the real folder holds it.
 *
 * On Windows, Electron encrypts the secrets with a key of the data folder (`os_crypt.encrypted_key` of its Local State,
 * itself sealed by DPAPI for the Windows user): the test folder takes that key too, so the blob decrypts there as in
 * the real one, for the same Windows user only. Under that key the test folder's own secrets would no longer decrypt
 * (and one that fails makes the app drop them all): they go. Elsewhere the key is the system keychain's, the app's own,
 * and the blob alone travels.
 *
 * Returns what was done, without any value; throws when it cannot be done, before writing anything.
 */
export function carryDictation(real, test, platform = process.platform) {
  // Open, the test instance would write its own key back into its Local State when it quits.
  if (existsSync(join(test, 'lockfile'))) throw new Error('the test instance is open: close its window first');
  const dictation = readJson(join(real, 'config.json'))?.dictation;
  if (!dictation || typeof dictation.preset !== 'string') throw new Error('the real AI Box has no dictation settings');
  const name = `stt:${dictation.preset}`;
  const blob = readJson(join(real, 'secrets.json'))?.[name];
  if (typeof blob !== 'string' || !blob) throw new Error(`the real AI Box has no dictation key for "${dictation.preset}" (Settings › Providers)`);
  const config = readJson(join(test, 'config.json'));
  if (!config) throw new Error(`no config.json in ${test}`);

  let secrets = readJson(join(test, 'secrets.json')) ?? {};
  let dropped = 0;
  if (platform === 'win32') {
    const key = readJson(join(real, 'Local State'))?.os_crypt?.encrypted_key;
    const sealed = typeof key === 'string' && Buffer.from(key, 'base64').subarray(0, 5).toString('latin1') === 'DPAPI';
    if (!sealed) throw new Error("the real AI Box's encryption key is not sealed for a Windows user (Local State)");
    const state = readJson(join(test, 'Local State')) ?? {};
    if (state.os_crypt?.encrypted_key !== key) {
      dropped = Object.keys(secrets).filter((k) => k !== name).length;
      secrets = {};
      state.os_crypt = { ...state.os_crypt, encrypted_key: key };
      writeJson(join(test, 'Local State'), state);
    }
  }
  writeJson(join(test, 'secrets.json'), { ...secrets, [name]: blob }, { mode: 0o600 });
  writeJson(join(test, 'config.json'), { ...config, dictation }, { pretty: true });
  return `dictation: "${dictation.preset}" settings and key carried from the real AI Box${dropped > 0 ? ` (${dropped} other secret(s) of the test folder dropped)` : ''}`;
}
