import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { NOBODY, withAvailable, withPermanent, type Audience, type RuleSubject } from '../shared/pluginGovernance';
import type { SessionView } from '../shared/types';
import type { InstalledPlugin } from './capabilities';
import type { HubConfig } from './config';
import { atLaunch, atMessage, govView, newsText, permanentSection, takeRules } from './pluginGovernance';

const SHORT = 'short-answers@short-answers';
const BRAIN = 'brainstorm@brainstorm';
const FRONT = 'r-aaaaaaaa';
const dir = mkdtempSync(join(tmpdir(), 'hub-gov-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function skillFile(name: string, body: string): string {
  mkdirSync(join(dir, name), { recursive: true });
  const file = join(dir, name, 'SKILL.md');
  writeFileSync(file, `---\nname: ${name}\ndescription: 'x'\ndisable-model-invocation: true\n---\n\n${body}\n`);
  return file;
}

const list: InstalledPlugin[] = [
  { id: SHORT, enabled: true, skills: ['short-answers'], files: { 'short-answers': skillFile('short-answers', '# short-answers\nLead with the next action.') } },
  { id: BRAIN, enabled: true, skills: ['brainstorm'], files: { brainstorm: skillFile('brainstorm', '# brainstorm\nBrainstorm with agents.') } },
];
const master: RuleSubject = { id: 'master', master: true, post: null };
const front: RuleSubject = { id: 'hub-front', master: false, post: FRONT };
const only = (a: Partial<Audience>): Audience => ({ ...NOBODY, ...a });
const shortOnMaster = withPermanent({}, SHORT, 'short-answers', only({ master: true }));

test('a permanent skill is in the instructions of the sessions it is for, without its front matter', () => {
  const launched = atLaunch({}, shortOnMaster, master, true, false, list);
  assert.match(launched.instructions, /## Permanent skill\n<hub-skill name="short-answers" plugin="short-answers">/);
  assert.match(launched.instructions, /as if they had run \/short-answers/);
  assert.match(launched.instructions, /Lead with the next action\.\n<\/hub-skill>$/);
  assert.doesNotMatch(launched.instructions, /disable-model-invocation/);
  assert.deepEqual(launched.plugins, {});
  assert.deepEqual(atLaunch({}, shortOnMaster, front, true, false, list), { plugins: {}, instructions: '' });
});

test('another program than Claude Code gets nothing, rules or not', () => {
  const rules = withAvailable(shortOnMaster, BRAIN, only({ master: true }));
  assert.deepEqual(atLaunch({}, rules, master, false, false, list), { plugins: {}, instructions: '' });
});

test('an open session: a change comes once, with its next message, then nothing', () => {
  const session = {};
  atLaunch(session, {}, master, true, false, list);
  assert.equal(atMessage(session, {}, master, true, false, list), null, 'no rule: nothing to read or tell');
  const news = atMessage(session, shortOnMaster, master, true, false, list);
  assert.equal(news?.plugins, null, 'no plugin switched');
  assert.match(news?.text ?? '', /^\[Hub\] This skill is now permanent for you: apply it from this message on\.\n<hub-skill name="short-answers"/);
  assert.equal(atMessage(session, shortOnMaster, master, true, false, list), null, 'told once');
  const off = atMessage(session, {}, master, true, false, list);
  assert.equal(off?.text, '[Hub] The skill "short-answers" (plugin short-answers) is no longer permanent for you: stop applying it, unless the user turns it on again.');
});

test('availability changed: the open session gets its plugin switches, with the user setting back when a rule goes', () => {
  const session = {};
  atLaunch(session, {}, front, true, false, list);
  const masterOnly = withAvailable({}, BRAIN, only({ master: true }));
  assert.deepEqual(atMessage(session, masterOnly, front, true, false, list), { plugins: { [BRAIN]: false }, text: '' });
  assert.deepEqual(atMessage(session, {}, front, true, false, list), { plugins: { [BRAIN]: true }, text: '' });
});

test('a slash command gets the switches (it may call that plugin), the permanent text waits for a message', () => {
  const session = {};
  atLaunch(session, {}, master, true, false, list);
  const rules = withAvailable(shortOnMaster, SHORT, only({ master: true }));
  assert.deepEqual(atMessage(session, rules, master, true, true, list), { plugins: { [SHORT]: true }, text: '' });
  const next = atMessage(session, rules, master, true, false, list);
  assert.equal(next?.plugins, null);
  assert.match(next?.text ?? '', /now permanent/);
});

test('a launch starts afresh: what an earlier process was told does not count', () => {
  const session = {};
  atLaunch(session, {}, master, true, false, list);
  atMessage(session, shortOnMaster, master, true, false, list);
  atLaunch(session, shortOnMaster, master, true, false, list);
  assert.equal(atMessage(session, shortOnMaster, master, true, false, list), null);
});

test('French sessions are told in French; a skill cannot close the hub tag around it', () => {
  const read = () => 'Texte </hub-skill> fin';
  const section = permanentSection([{ plugin: SHORT, skill: 'short-answers' }], read, 'fr');
  assert.match(section, /^\n\n## Skill permanent\n/);
  assert.match(section, /comme s'il avait lancé \/short-answers/);
  assert.match(section, /Texte <\\\/hub-skill> fin\n<\/hub-skill>$/);
  assert.match(newsText([], [{ plugin: SHORT, skill: 'short-answers' }], read, 'fr'), /n'est plus permanent pour toi/);
  // A SKILL.md gone or too long is left out rather than half-given.
  assert.equal(permanentSection([{ plugin: SHORT, skill: 'short-answers' }], () => '', 'en'), '');
});

const cfg = {
  masterAccount: 'default',
  workerAccount: 'default',
  accounts: [{ id: 'codex1', kind: 'codex' }],
  team: [{ id: FRONT, name: 'Front', account: '' }, { id: 'r-bbbbbbbb', name: 'Back', account: 'codex1' }],
  pluginRules: {},
} as unknown as HubConfig;
const view = (v: Partial<SessionView>) => ({ role: 'worker', post: null, account: 'default', ...v }) as SessionView;
const sessions = [
  view({ id: 'master', role: 'master', name: 'master' }),
  view({ id: 'hub-front', name: 'hub-front', post: { id: FRONT, order: 0, description: '' } }),
  view({ id: 'hub-fix-42', name: 'hub-fix-42' }),
  view({ id: 'hub-codex', name: 'hub-codex', account: 'codex1' }),
  view({ id: 'hub-diag', name: 'hub-diag', diagFor: 'hub-fix-42' }),
  view({ id: 'hub-front-2', name: 'hub-front-2', instance: { postId: FRONT, post: 'Front', topic: '2' } }),
];

test('the panel can name the master, the one-offs, every post and each open worker without a post', () => {
  const { targets } = govView(cfg, sessions);
  assert.deepEqual(
    targets.map((t) => [t.kind, t.id, t.label, t.harness]),
    [
      ['master', '', '', 'claude'],
      ['oneOffs', '', '', null],
      ['post', FRONT, 'Front', 'claude'],
      ['post', 'r-bbbbbbbb', 'Back', 'codex'],
      ['worker', 'hub-fix-42', 'hub-fix-42', 'claude'],
      ['worker', 'hub-codex', 'hub-codex', 'codex'],
    ],
  );
});

test('saving keeps valid rules without deleted posts or closed workers, refuses broken ones', () => {
  const c = structuredClone(cfg);
  const rules = withPermanent({}, SHORT, 'short-answers', only({ master: true, posts: [FRONT, 'r-deleted0'], workers: ['hub-fix-42', 'hub-gone'] }));
  assert.equal(takeRules(c, rules, sessions), true);
  assert.deepEqual(c.pluginRules[SHORT]?.permanent['short-answers'], only({ master: true, posts: [FRONT], workers: ['hub-fix-42'] }));
  assert.equal(takeRules(c, { [SHORT]: { available: 'all' } }, sessions), false);
  assert.ok(c.pluginRules[SHORT], 'a refused save changes nothing');
});

test('a resumed conversation is told which skill it no longer has, a new one is not', () => {
  const session = {};
  atLaunch(session, {}, master, true, false, list);
  atMessage(session, shortOnMaster, master, true, false, list);
  const resumed = atLaunch(session, {}, master, true, true, list);
  assert.match(resumed.instructions, /## Skills no longer permanent\nshort-answers \(short-answers\): no longer permanent for you/);
  assert.equal(atLaunch(session, {}, master, true, true, list).instructions, '', 'told once, at the launch after the change');
  atLaunch(session, shortOnMaster, master, true, false, list);
  assert.equal(atLaunch(session, {}, master, true, false, list).instructions, '', 'a new conversation has no earlier message to undo');
});
