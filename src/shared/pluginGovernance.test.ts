import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  availableFor,
  changes,
  holds,
  isPluginRules,
  NOBODY,
  NOTHING,
  pruned,
  resolve,
  resolvedKey,
  switches,
  toggled,
  withAvailable,
  withPermanent,
  type Audience,
  type GovPlugin,
  type PluginRules,
  type RuleSubject,
} from './pluginGovernance';

const SHORT = 'short-answers@short-answers';
const BRAIN = 'brainstorm@brainstorm';
const STYLE = 'explanatory-output-style@claude-plugins-official';
const FRONT = 'r-aaaaaaaa';
const BACK = 'r-bbbbbbbb';

const installed: GovPlugin[] = [
  { id: SHORT, enabled: true, skills: ['short-answers'] },
  { id: BRAIN, enabled: true, skills: ['brainstorm'] },
  { id: STYLE, enabled: true, skills: [] },
];
const master: RuleSubject = { id: 'master', master: true, post: null };
const front: RuleSubject = { id: 'hub-front', master: false, post: FRONT };
const frontInstance: RuleSubject = { id: 'hub-front-login', master: false, post: FRONT };
const back: RuleSubject = { id: 'hub-back', master: false, post: BACK };
const oneOff: RuleSubject = { id: 'hub-fix-42', master: false, post: null };
const otherOneOff: RuleSubject = { id: 'hub-fix-43', master: false, post: null };
const only = (a: Partial<Audience>): Audience => ({ ...NOBODY, ...a });

test('no rule: nobody gets a switch or a permanent skill, the user settings decide as before', () => {
  for (const who of [master, front, oneOff]) assert.deepEqual(resolve({}, installed, who), NOTHING);
});

test('short-answers permanent on the master only', () => {
  const rules = withPermanent({}, SHORT, 'short-answers', only({ master: true }));
  assert.deepEqual(resolve(rules, installed, master), { plugins: {}, permanent: [{ plugin: SHORT, skill: 'short-answers' }] });
  // Still available to every other session, typed by hand: only the master has it from the start.
  for (const who of [front, back, oneOff]) assert.deepEqual(resolve(rules, installed, who), NOTHING);
});

test('permanent on two posts: their own worker and their instances, not the others', () => {
  const rules = withPermanent({}, SHORT, 'short-answers', only({ posts: [FRONT, BACK] }));
  for (const who of [front, frontInstance, back]) assert.equal(resolve(rules, installed, who).permanent.length, 1, who.id);
  for (const who of [master, oneOff]) assert.equal(resolve(rules, installed, who).permanent.length, 0, who.id);
});

test('one-offs cover every worker without a post; a named worker only itself', () => {
  const all = withPermanent({}, SHORT, 'short-answers', only({ oneOffs: true }));
  assert.equal(resolve(all, installed, oneOff).permanent.length, 1);
  assert.equal(resolve(all, installed, otherOneOff).permanent.length, 1);
  assert.equal(resolve(all, installed, front).permanent.length, 0);
  const one = withPermanent({}, SHORT, 'short-answers', only({ workers: [oneOff.id] }));
  assert.equal(resolve(one, installed, oneOff).permanent.length, 1);
  assert.equal(resolve(one, installed, otherOneOff).permanent.length, 0);
});

test('availability switches the plugin on for its audience and off for everyone else', () => {
  const rules = withAvailable({}, BRAIN, only({ master: true, posts: [FRONT] }));
  assert.deepEqual(resolve(rules, installed, master).plugins, { [BRAIN]: true });
  assert.deepEqual(resolve(rules, installed, frontInstance).plugins, { [BRAIN]: true });
  assert.deepEqual(resolve(rules, installed, back).plugins, { [BRAIN]: false });
  assert.deepEqual(resolve(rules, installed, oneOff).plugins, { [BRAIN]: false });
});

test('a permanent skill needs its plugin available to the session', () => {
  let rules = withPermanent({}, SHORT, 'short-answers', only({ master: true, posts: [FRONT] }));
  rules = withAvailable(rules, SHORT, only({ posts: [FRONT] }));
  assert.deepEqual(resolve(rules, installed, master), { plugins: { [SHORT]: false }, permanent: [] });
  assert.deepEqual(resolve(rules, installed, front), { plugins: { [SHORT]: true }, permanent: [{ plugin: SHORT, skill: 'short-answers' }] });
});

test('a plugin the user switched off: nobody has it, the rules give no switch and no permanent skill', () => {
  const off = installed.map((p) => (p.id === SHORT ? { ...p, enabled: false } : p));
  let rules = withPermanent({}, SHORT, 'short-answers', only({ master: true }));
  rules = withAvailable(rules, SHORT, only({ master: true }));
  assert.deepEqual(resolve(rules, off, master), NOTHING);
  assert.equal(availableFor(rules, off[0]!, master), false);
});

test('an uninstalled plugin or a skill gone from it is ignored, its rule kept', () => {
  const rules = withPermanent(withPermanent({}, 'gone@market', 'x', only({ master: true })), SHORT, 'renamed', only({ master: true }));
  assert.deepEqual(resolve(rules, installed, master), NOTHING);
  assert.ok(rules['gone@market']);
});

test('the key changes with what the session gets, not with rules that do not concern it', () => {
  const before = withPermanent({}, SHORT, 'short-answers', only({ master: true }));
  const after = withPermanent(before, SHORT, 'short-answers', only({ master: true, posts: [BACK] }));
  assert.equal(resolvedKey(resolve(before, installed, master)), resolvedKey(resolve(after, installed, master)));
  assert.notEqual(resolvedKey(resolve(before, installed, back)), resolvedKey(resolve(after, installed, back)));
});

test('changes between two resolutions: switched plugins, skills added and removed', () => {
  const a = resolve(withPermanent({}, SHORT, 'short-answers', only({ master: true })), installed, master);
  const b = resolve(withAvailable(withPermanent({}, BRAIN, 'brainstorm', only({ master: true })), STYLE, NOBODY), installed, master);
  assert.deepEqual(changes(a, b), { plugins: true, added: [{ plugin: BRAIN, skill: 'brainstorm' }], removed: [{ plugin: SHORT, skill: 'short-answers' }] });
  assert.deepEqual(changes(b, b), { plugins: false, added: [], removed: [] });
});

test('a plugin whose audience is removed gets the user setting back in the open session', () => {
  const before = resolve(withAvailable({}, BRAIN, NOBODY), installed, master);
  const after = resolve({}, installed, master);
  assert.deepEqual(switches(before, after, installed), { [BRAIN]: true });
});

test('editing: "everyone" is no rule, an empty permanent audience removes the skill, a default rule disappears', () => {
  let rules = withAvailable({}, BRAIN, only({ master: true }));
  rules = withAvailable(rules, BRAIN, null);
  assert.deepEqual(rules, {});
  rules = withPermanent({}, SHORT, 'short-answers', only({ master: true }));
  rules = withPermanent(rules, SHORT, 'short-answers', toggled(rules[SHORT]!.permanent['short-answers']!, { kind: 'master', id: '' }));
  assert.deepEqual(rules, {});
  // "Nobody" is kept: it is a choice, not the default.
  assert.deepEqual(withAvailable({}, BRAIN, NOBODY), { [BRAIN]: { available: NOBODY, permanent: {} } });
});

test('toggling and reading targets', () => {
  let a = toggled(NOBODY, { kind: 'post', id: FRONT });
  a = toggled(a, { kind: 'worker', id: 'hub-fix-42' });
  a = toggled(a, { kind: 'oneOffs', id: '' });
  assert.deepEqual(a, { master: false, oneOffs: true, posts: [FRONT], workers: ['hub-fix-42'] });
  assert.equal(holds(a, { kind: 'post', id: FRONT }), true);
  assert.equal(holds(toggled(a, { kind: 'post', id: FRONT }), { kind: 'post', id: FRONT }), false);
  assert.equal(holds(null, { kind: 'master', id: '' }), true);
});

test('pruning forgets deleted posts and closed workers, keeps uninstalled plugins and "nobody"', () => {
  const rules: PluginRules = {
    [SHORT]: { available: null, permanent: { 'short-answers': only({ posts: [FRONT, 'r-deleted0'], workers: ['hub-closed'] }) } },
    [BRAIN]: { available: only({ workers: ['hub-closed'] }), permanent: {} },
    'gone@market': { available: null, permanent: { x: only({ master: true }) } },
    'old@market': { available: null, permanent: { y: only({ workers: ['hub-closed'] }) } },
  };
  assert.deepEqual(pruned(rules, [FRONT, BACK], ['hub-fix-42']), {
    [SHORT]: { available: null, permanent: { 'short-answers': only({ posts: [FRONT] }) } },
    [BRAIN]: { available: NOBODY, permanent: {} },
    'gone@market': { available: null, permanent: { x: only({ master: true }) } },
  });
});

test('validation: what a hand edit broke is refused', () => {
  assert.ok(isPluginRules({}));
  assert.ok(isPluginRules({ [SHORT]: { available: null, permanent: { 'short-answers': only({ master: true }) } } }));
  assert.ok(!isPluginRules({ 'no-marketplace': { available: null, permanent: {} } }));
  assert.ok(!isPluginRules({ [SHORT]: { available: 'all', permanent: {} } }));
  assert.ok(!isPluginRules({ [SHORT]: { available: null, permanent: { x: { master: true } } } }));
  assert.ok(!isPluginRules({ [SHORT]: { available: only({ posts: [''] }), permanent: {} } }));
  assert.ok(!isPluginRules([]));
});
