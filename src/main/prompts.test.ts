import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Lang } from '../shared/i18n';
import { normalizeRole } from '../shared/team';
import type { TeamRole } from '../shared/types';
import { claudeModels, loadConfig } from './config';
import { setLang } from './i18n';
import { conversationPrompt, masterPrompt, workerPrompt } from './prompts';

// The hub's instructions are reread on every request of every session: each section keeps a size budget, and the two
// languages say the same things (same sections, same rules). A change past a budget is a choice, made here on purpose.

const BUDGET = { master: 18_000, worker: 6_600, section: 4_000 };

function prompts(l: Lang) {
  setLang(l);
  const dir = mkdtempSync(join(tmpdir(), 'hub-prompts-'));
  const cfg = loadConfig(dir, l);
  for (const name of ['backoffice', 'database', 'ai-box', 'guides']) {
    cfg.team.push(normalizeRole({ id: `r-${name}`, name, description: `Post ${name}, a description of average length.`, instructions: 'Standing rule.', folders: [join(dir, name)] }) as TeamRole);
  }
  const out = { master: masterPrompt(cfg), worker: workerPrompt(cfg, cfg.team[0]) };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

/** Sections of a prompt: [size, rules (lines starting with "- ")]. */
const sections = (text: string) => text.split(/\n(?=## )/).map((s) => ({ title: s.split('\n')[0], size: s.length, rules: s.split('\n').filter((l) => l.startsWith('- ')).length }));

test('every section of the master and worker prompts stays within its budget', () => {
  for (const l of ['fr', 'en'] as Lang[]) {
    const p = prompts(l);
    assert.ok(p.master.length <= BUDGET.master, `${l} master: ${p.master.length} > ${BUDGET.master}`);
    assert.ok(p.worker.length <= BUDGET.worker, `${l} worker: ${p.worker.length} > ${BUDGET.worker}`);
    for (const s of [...sections(p.master), ...sections(p.worker)]) assert.ok(s.size <= BUDGET.section, `${l} ${s.title}: ${s.size} > ${BUDGET.section}`);
  }
});

test('French and English prompts have the same sections and the same number of rules', () => {
  const fr = prompts('fr');
  const en = prompts('en');
  for (const kind of ['master', 'worker'] as const) {
    const a = sections(fr[kind]);
    const b = sections(en[kind]);
    assert.equal(a.length, b.length, `${kind}: ${a.length} sections in French, ${b.length} in English`);
    a.forEach((s, i) => assert.equal(s.rules, b[i].rules, `${kind} "${s.title}" / "${b[i].title}": ${s.rules} rules in French, ${b[i].rules} in English`));
  }
});

test('speedrun mode adds the rules of the decisions queue to the master prompt, the same in both languages', () => {
  const rules: number[] = [];
  for (const l of ['fr', 'en'] as Lang[]) {
    setLang(l);
    const dir = mkdtempSync(join(tmpdir(), 'hub-prompts-'));
    const cfg = loadConfig(dir, l);
    const off = masterPrompt(cfg);
    cfg.speedrun = true;
    const on = masterPrompt(cfg);
    rmSync(dir, { recursive: true, force: true });
    assert.ok(!off.includes('ask_decision'), `${l}: the queue is named out of speedrun mode`);
    assert.ok(on.length <= BUDGET.master, `${l} master in speedrun mode: ${on.length} > ${BUDGET.master}`);
    assert.equal(sections(on).length, sections(off).length + 1);
    const section = sections(on).find((s) => s.title.includes('speedrun'));
    assert.ok(section && section.size <= BUDGET.section && section.rules > 0);
    rules.push(section.rules);
  }
  assert.equal(rules[0], rules[1]);
});

test("another provider's model saved among the allowed ones is no Claude model the master may pick", () => {
  setLang('en');
  const dir = mkdtempSync(join(tmpdir(), 'hub-prompts-'));
  const cfg = loadConfig(dir, 'en');
  rmSync(dir, { recursive: true, force: true });
  // An older settings screen offered every connected provider's models there: Alibaba's got saved beside Claude's.
  cfg.workerModels = ['opus', 'claude-fable-5-2[1m]', 'sonnet', 'qwen3.8-max', 'qwen4-max'];
  cfg.favoriteModels = { anthropic: ['haiku'] };
  assert.deepEqual(claudeModels(cfg), ['opus', 'claude-fable-5-2[1m]', 'sonnet', 'haiku']);
  assert.match(masterPrompt(cfg), /Allowed models: opus, claude-fable-5-2\[1m\], sonnet, haiku;/);
  // Bedrock's and Vertex's names are Claude's; with none of Claude's left, the usual ones.
  cfg.workerModels = ['us.anthropic.claude-opus-4-1-v1:0', 'arn:aws:bedrock:us-east-1:0:application-inference-profile/x', 'qwen4-max'];
  cfg.favoriteModels = {};
  assert.deepEqual(claudeModels(cfg), ['us.anthropic.claude-opus-4-1-v1:0', 'arn:aws:bedrock:us-east-1:0:application-inference-profile/x']);
  cfg.workerModels = ['qwen4-max'];
  assert.deepEqual(claudeModels(cfg), ['opus', 'sonnet']);
});

test('a worker that does not run in Claude Code is never told to use a tool it does not have', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-prompts-'));
  for (const l of ['fr', 'en'] as Lang[]) {
    setLang(l);
    const cfg = loadConfig(dir, l);
    for (const harness of ['codex', 'gemini'] as const) {
      for (const text of [workerPrompt(cfg, undefined, undefined, undefined, 'guarded', harness), conversationPrompt(cfg, 'talk', '', 'guarded', harness)]) {
        assert.doesNotMatch(text, /`Agent`|`explore`|haiku|Sonnet|head_limit|\bRead\b|\bGrep\b|skill/, `${l} ${harness}`);
        assert.match(text, l === 'fr' ? /fais-les toi-même/ : /do them yourself/);
      }
    }
    assert.match(workerPrompt(cfg), /`explore`/);
  }
  rmSync(dir, { recursive: true, force: true });
});
