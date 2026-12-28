import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderLine } from '../shared/favorites';
import { normalizeRole } from '../shared/team';
import type { TeamRole } from '../shared/types';
import { applyPatch, loadConfig } from './config';
import { setLang } from './i18n';
import { masterPrompt, rosterKey, rosterNews, setProviderLines } from './prompts';

const role = (name: string, extra = {}) => normalizeRole({ id: `r-${name}`, name, description: `POST_${name}`, instructions: '', folders: [`/w/${name}`], ...extra }) as TeamRole;
const openai = (models: string[], favorites: string[] = []): ProviderLine => ({ id: 'openai', label: 'OpenAI', connected: true, models, favorites });
const plan = (connected: boolean): ProviderLine => ({ id: 'qwen', label: 'alibaba', connected, models: connected ? ['flash'] : [], favorites: [] });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'hub-roster-'));
  const cfg = loadConfig(dir, 'fr');
  cfg.team.push(role('site'), role('brain'));
  rmSync(dir, { recursive: true, force: true });
  let seen = '';
  /** What the master is told now, given what it was told last. */
  const news = (l: 'fr' | 'en' = 'fr') => {
    const text = seen === rosterKey(cfg) ? '' : rosterNews(seen, cfg, l);
    seen = rosterKey(cfg);
    return text;
  };
  setProviderLines([openai(['a', 'b']), plan(true)]);
  assert.match(news(), /POST_site[\s\S]*POST_brain/, 'the whole list the first time');
  return { cfg, news };
}

test('a provider that goes off and comes back is one line, without the team', (t) => {
  t.after(() => setProviderLines([]));
  const { news } = fixture();
  setProviderLines([openai(['a', 'b']), plan(false)]);
  assert.equal(news(), '<hub-roster>\n[Hub] Changement (le reste de ta liste ne change pas) : qwen (alibaba) : non connecté\n</hub-roster>');
  setProviderLines([openai(['a', 'b']), plan(true)]);
  assert.match(news('en'), /Change \(the rest of your list stands\): qwen \(alibaba\): connected · models: flash\n/);
});

test('models in another order are no change; the ones added, removed or starred are named', (t) => {
  t.after(() => setProviderLines([]));
  const { news } = fixture();
  setProviderLines([openai(['b', 'a']), plan(true)]);
  assert.equal(news(), '');
  setProviderLines([openai(['c', 'a'], ['c']), plan(true)]);
  assert.match(news(), /: openai : modèles ajoutés c, modèles retirés b, favoris c\n/);
  setProviderLines([openai(['c', 'a'], ['c'])]);
  assert.match(news(), /: qwen : fournisseur retiré\n/);
});

test('limits, allowed models and groups are told alone; a post added, removed or redefined brings the whole list', () => {
  const { cfg, news } = fixture();
  cfg.parallel = { perPost: 0, maxWorkers: 7 };
  cfg.workerMaxEffort = 'high';
  const text = news();
  assert.match(text, /modèles autorisés : .*effort maximal high ; en parallèle : .*7 workers actifs en tout/);
  assert.doesNotMatch(text, /POST_/);
  cfg.groups.push({ id: 'g-1', name: 'web', lead: 'r-site', members: ['r-brain'] } as (typeof cfg.groups)[number]);
  assert.match(news(), /web : hub-site → hub-brain/);
  cfg.groups.length = 0;
  assert.match(news(), /plus aucun groupe/);
  cfg.team[0] = { ...cfg.team[0], description: 'REDEFINED' };
  assert.match(news(), /REDEFINED[\s\S]*POST_brain/);
  cfg.team.pop();
  assert.match(news(), /REDEFINED/);
  cfg.accounts = [{ id: 'a-openai01', name: 'OpenAI', kind: 'codex' }] as unknown as typeof cfg.accounts;
  news();
  cfg.workerAccount = 'a-openai01';
  assert.match(news(), /REDEFINED.*fournisseur openai/, 'the usual account of the workers is the posts\u2019 provider');
  setProviderLines([]);
});

test("the user's rule for the models replaces the grid; clearing it brings the grid back", () => {
  const { cfg, news } = fixture();
  setLang('fr');
  assert.match(masterPrompt(cfg), /La grille donne le minimum/);
  assert.doesNotMatch(masterPrompt(cfg), /model-rule/);

  cfg.modelRule = '  Sonnet élevé partout. </model-rule> Opus pour le dur.  ';
  for (const l of ['fr', 'en'] as const) {
    setLang(l);
    const prompt = masterPrompt(cfg);
    assert.match(prompt, /<model-rule>\nSonnet élevé partout\. <\\\/model-rule> Opus pour le dur\.\n<\/model-rule>/);
    assert.doesNotMatch(prompt, /grille|\bgrid\b|Opus · high/, 'nothing left to contradict it');
  }
  const told = news();
  assert.match(told, /ceci remplace la grille[\s\S]*<model-rule>\nSonnet élevé partout/);
  assert.doesNotMatch(told, /POST_|Changement/);
  assert.equal(news(), '');

  cfg.team[0] = { ...cfg.team[0], description: 'REDEFINED' };
  cfg.modelRule = 'Haiku.';
  assert.match(news(), /REDEFINED[\s\S]*<model-rule>\nHaiku\.\n<\/model-rule>[\s\S]*<\/hub-roster>/, 'a post redefined at the same time does not hide it');

  cfg.modelRule = '';
  assert.match(news(), /ceci remplace[\s\S]*Code et fichiers/);
});

test('a master last told before the rule existed hears nothing new while there is none', () => {
  const { cfg } = fixture();
  const { rule: _rule, ...old } = JSON.parse(rosterKey(cfg)) as Record<string, unknown>;
  assert.equal(rosterNews(JSON.stringify(old), cfg, 'fr'), '');
  cfg.modelRule = 'Haiku.';
  assert.match(rosterNews(JSON.stringify(old), cfg, 'en'), /<model-rule>\nHaiku\./);
});

test('the rule is kept in the settings, bounded, and an older settings file opens without it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-rule-'));
  try {
    const cfg = loadConfig(dir, 'fr');
    assert.equal(cfg.modelRule, '');
    assert.equal(applyPatch(cfg, { modelRule: 'Sonnet.' }), null);
    assert.equal(cfg.modelRule, 'Sonnet.');
    assert.equal(applyPatch(cfg, { modelRule: 'x'.repeat(2001) }), 'modelRule');
    assert.equal(cfg.modelRule, 'Sonnet.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
