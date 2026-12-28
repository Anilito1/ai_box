import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clientDataRule } from '../shared/clientData';
import type { Lang } from '../shared/i18n';
import { normalizeRole } from '../shared/team';
import { applyPatch, loadConfig, saveConfig } from './config';
import { setLang } from './i18n';
import { clientDataVariant, masterPrompt, workerPrompt } from './prompts';

// With the rule on, client data never reaches Claude: every prompt carries it, and only the OpenAI workers get the
// reader's version. It is off on a new install, and stays on for the ones that had it without ever choosing.

const CODEX = 'a-cdx00001';
const GEMINI = 'a-gem00001';

function hub() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-client-data-'));
  const cfg = loadConfig(dir, 'en');
  cfg.clientDataRule = true;
  cfg.accounts = [
    { id: CODEX, kind: 'codex', name: 'OpenAI (ChatGPT)', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: true },
    { id: GEMINI, kind: 'gemini', name: 'Gemini', baseUrl: '', model: '', smallModel: '', slug: '', models: [], isolated: true },
  ];
  return { cfg, done: () => rmSync(dir, { recursive: true, force: true }) };
}

for (const l of ['fr', 'en'] as Lang[]) {
  test(`every prompt carries the client data rule (${l})`, () => {
    const { cfg, done } = hub();
    setLang(l);
    try {
      const guarded = clientDataRule('guarded', l);
      const reader = clientDataRule('reader', l);
      const post = normalizeRole({ name: 'Data', instructions: 'x' });
      const group = { leads: [{ name: 'lead', members: ['a'] }], member: null };
      const instance = { name: 'data-2', main: 'data', others: [], readOnly: false };
      const prompts = {
        master: masterPrompt(cfg),
        adHoc: workerPrompt(cfg),
        permanent: workerPrompt(cfg, post),
        instance: workerPrompt(cfg, post, instance),
        lead: workerPrompt(cfg, undefined, undefined, group),
      };
      for (const [kind, p] of Object.entries(prompts)) {
        assert.ok(p.includes(guarded), kind);
        assert.ok(!p.includes(reader), kind);
      }
      // A worker on OpenAI may read client data and anonymizes it; Gemini and Claude may not.
      for (const account of [CODEX, GEMINI, 'default']) {
        const variant = clientDataVariant(cfg, account);
        assert.equal(variant, account === CODEX ? 'reader' : 'guarded', account);
        const p = workerPrompt(cfg, post, undefined, undefined, variant);
        assert.ok(p.includes(variant === 'reader' ? reader : guarded), account);
        assert.ok(!p.includes(variant === 'reader' ? guarded : reader), account);
      }
    } finally {
      done();
    }
  });
}

test('Settings turn the client data rule off', () => {
  const { cfg, done } = hub();
  setLang('en');
  try {
    assert.equal(applyPatch(cfg, { clientDataRule: false }), null);
    assert.ok(!masterPrompt(cfg).includes('## Client data'));
    assert.ok(!workerPrompt(cfg, undefined, undefined, undefined, 'reader').includes('## Client data'));
    assert.equal(applyPatch(cfg, { clientDataRule: 'no' as never }), 'clientDataRule');
  } finally {
    done();
  }
});

test('the rule starts off on a new install; an existing one that never said keeps it, and has it written down', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-client-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  setLang('en');
  const file = join(dir, 'config.json');
  const write = (o: object | string) => writeFileSync(file, typeof o === 'string' ? o : JSON.stringify(o));
  assert.equal(loadConfig(dir, 'en').clientDataRule, false, 'new install');

  // Settings of the versions before the rule: the first format, then the numbered ones.
  for (const old of [{ mainRepos: [] }, { version: 2, onboarded: true }, { version: 3, onboarded: true }]) {
    write(old);
    const cfg = loadConfig(dir, 'en');
    assert.equal(cfg.clientDataRule, true, JSON.stringify(old));
    assert.ok(masterPrompt(cfg).includes(clientDataRule('guarded', 'en')));
    saveConfig(dir, cfg);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).clientDataRule, true);
  }

  for (const chosen of [true, false]) {
    write({ version: 3, onboarded: true, clientDataRule: chosen });
    assert.equal(loadConfig(dir, 'en').clientDataRule, chosen);
  }

  // Unreadable settings are set aside and the setup runs again: still not a new install, at this start and the next.
  write('{ broken');
  assert.equal(loadConfig(dir, 'en').clientDataRule, true);
  assert.equal(loadConfig(dir, 'en').clientDataRule, true);
});
