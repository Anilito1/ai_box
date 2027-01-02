import type { ChatItem, HubApi, HubSnapshot, SessionView, UsageState } from '../shared/types';
import type { AccountSpend } from '../shared/costs';
import './background';
import { Avatar, clawdEvent, forgetClawd, noteFleet } from './avatar';
import { CapsView } from './capabilities';
import { ChatView, providerName } from './chat';
import { ForumView } from './forum';
import { SeasonDecor } from './season';
import { SpeedrunView } from './speedrun';
import { toggleCostPanel } from './cost';
import { atBeat, BEATS, CALM_BEATS, nextBeat, offBeat } from './beat';
import { asleep, displayName, failed, fmtCost, fmtPct, fmtTokens, h, icon, ICONS, level, mark, oneLine, setClass, setHidden, setText, setTitle, statusDot, statusLabel } from './dom';
import { taskView } from '../shared/backgroundTask';
import { dayOf, tokenCount } from '../shared/costs';
import { arrangeTeam, type Arranged } from '../shared/teamFolders';
import { usageGauges, type UsageGauge } from '../shared/usage';
import { syncList, TeamFolders, type Block } from './folders';
import { effortLabel, LANG, PLATFORM, t, tn, translateDom } from './i18n';
import { sessionMascot } from './mascot';
import { isMod, paletteOpen, shortcut, showPalette, type Command } from './palette';
import { RepoPanel } from './repo';
import { PurgeView } from './purge';
import { PastView } from './past';
import { ServicesView, serviceLink, serviceOwner, serviceState, stopButton } from './services';
import { SetupView } from './setup';
import { TopicsView } from './topics';
import './tooltip';
import { initDictation } from './dictation';
import { canCapture, captureKeys, initCapture, startCapture } from './capture';
import { sketchOpen } from './sketch';
import { initNews } from './news';
import { initSpace } from './space';
import { initSounds } from './sounds';
import { StepLine } from './stepLine';
import { initCliUpdates } from './cliUpdate';
import { showReleaseNotes } from './releaseNotes';
import { checkForUpdates, initUpdates } from './update';
import { activityOf, lastOf, stepOf } from './working';
import { fileActionsOpen } from './fileActions';
import { newConversationOpen, openNewConversation } from './newConversation';
import { openSubagent, refreshSubagent, renderSubagentRows, setSubagentSource } from './subagents';
import { onPresence, presence, sinceActed } from './presence';
import { initUsage, noteKey, noteUse } from './track';
import { Unshown } from './unshown';
import { SnapshotReceiver } from '../shared/snapshotWire';
import { splitBackground } from '../shared/subagentList';
import { draftSession, readViewState, viewStateKeeper } from './viewState';

declare global {
  interface Window {
    hub: HubApi;
  }
}

const hub = window.hub;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const workspace = $('workspace');
const masterSlot = $('master-slot');
const activeList = $('active-list');
const closedList = $('closed-list');
const closedGroup = $<HTMLDetailsElement>('closed-group');
const teamList = $('team-list');
const teamGroup = $('team-group');
const folders = new TeamFolders(window.hub, teamList, teamGroup.querySelector('.side-label') as HTMLElement, () => render());
const reposRoot = $('repos');
const servicesGroup = $('services-group');
const servicesList = $('services-list');

translateDom();
initDictation(hub);
document.body.classList.add(`platform-${PLATFORM}`);

// Settings open from the end of the master's header, where its folder chip was (the folder is in its name's tooltip); an update on offer sits to their left.
const settingsButton = h('button', 'ph-settings');
settingsButton.id = 'open-settings';
settingsButton.title = `${t('side.settings')} · ${shortcut(',')}`;
settingsButton.setAttribute('aria-haspopup', 'dialog');
mark(settingsButton, 'nav.settings');
settingsButton.append(icon(ICONS.gear), h('span', '', t('side.settings')));
const capButton = (label: string, path: string): HTMLButtonElement => {
  const b = h('button', 'ph-settings ph-cap');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.setAttribute('aria-haspopup', 'dialog');
  b.append(icon(path), h('span', '', label));
  return b;
};
const forumButton = capButton(t('side.forum'), ICONS.bulb);
const mcpButton = capButton(t('side.mcp'), ICONS.plug);
const skillsButton = capButton(t('side.skills'), ICONS.sparkle);
const purgeButton = capButton(t('side.purge'), ICONS.broom);
purgeButton.title = t('purge.title');
purgeButton.classList.add('ph-purge');
const servicesButton = capButton(t('svc.button'), ICONS.pulse);
servicesButton.title = t('svc.title');
const updateSlot = h('div', 'ph-update');
const headActions = h('div', 'ph-actions');
mark(forumButton, 'nav.ideas');
mark(mcpButton, 'nav.mcp');
mark(skillsButton, 'nav.skills');
mark(purgeButton, 'nav.purge');
mark(servicesButton, 'nav.services');
headActions.append(updateSlot, forumButton, mcpButton, skillsButton, purgeButton, servicesButton, settingsButton);
const masterView = new ChatView($('pane-master'), hub, `${t('master.empty')}\n${t('palette.hint', { key: shortcut('K') })}`, undefined, false, headActions, (['master.example.explain', 'master.example.fix', 'master.example.page'] as const).map((key) => t(key)));
const workerView = new ChatView($('pane-worker'), hub, t('worker.empty'), () => openWorker(null), true);
// The master's header is the window's top bar: it spans the open worker too, which opens under it.
workspace.prepend($('pane-master').querySelector('.pane-head') as HTMLElement);
const setup = new SetupView(hub, () => snapshot.models, (account) => snapshot.catalogs[account] ?? null, (account) => snapshot.accounts.find((a) => a.id === account)?.limitedUntil ?? null, () => snapshot.providers, () => snapshot.sessions);
const topicsView = new TopicsView($('pane-master'), masterView, hub);
/** Any dialog in view. */
const dialogShown = () => [...document.querySelectorAll('[aria-modal="true"]')].some((el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
// The speedrun mode: the decisions queue in the master's pane, switched from the left of its header (docs/speedrun.md).
const speedrun = new SpeedrunView($('pane-master'), hub, {
  openWorker: (name) => {
    const worker = snapshot.sessions.find((s) => s.role === 'worker' && s.name === name);
    if (worker) openWorker(worker.id);
    return !!worker;
  },
  openUrl: (url) => hub.openExternal(url),
  back: () => masterView.focus(),
  past: () => void pastView.open(),
  save: (patch) => void hub.saveSettings(patch),
  // Any dialog in view (the release notes, a subagent's detail, an update): its letters are not answers to a card.
  blocked: () =>
    setup.isOpen ||
    capsView.isOpen ||
    forumView.isOpen ||
    purgeView.isOpen ||
    servicesView.isOpen ||
    pastView.isOpen ||
    paletteOpen() ||
    newConversationOpen() ||
    !$('menu').hidden ||
    document.querySelector('.lightbox') !== null ||
    dialogShown(),
});
workspace.querySelector(':scope > .pane-head .ph-status')?.after(speedrun.button);
masterView.onAnswer = (id) => speedrun.show(id);
void hub.getSettings().then((v) => speedrun.restore(v.settings.speedrun));
const season = new SeasonDecor({ brand: document.querySelector<HTMLElement>('.brand')!, head: workspace.querySelector<HTMLElement>(':scope > .pane-head'), master: $('pane-master') });
const seasonFromSettings = () => void hub.getSettings().then((v) => season.set(v.settings.seasonDecor));
seasonFromSettings();
window.addEventListener('hub-settings', seasonFromSettings);
const capsView = new CapsView(hub);
const forumView = new ForumView(hub, (text, made) => newConversation(text, made));
const purgeView = new PurgeView(hub);
const servicesView = new ServicesView(hub);
const pastView = new PastView(hub, { hasTopic: (id) => snapshot.topics.some((x) => x.id === id), openTopic });
forumButton.addEventListener('click', () => void forumView.open());
settingsButton.addEventListener('click', () => void setup.open('settings'));
mcpButton.addEventListener('click', () => void capsView.open('mcp'));
skillsButton.addEventListener('click', () => void capsView.open('skills'));
purgeButton.addEventListener('click', () => void purgeView.open());
servicesButton.addEventListener('click', () => servicesView.open());

interface Card {
  root: HTMLDivElement;
  avatar: Avatar;
  /** Branch mark of a worker in its own worktree. */
  tree: HTMLSpanElement;
  /** Mark of a conversation the user opened. */
  mine: HTMLSpanElement;
  /** Mark of a session driven from claude.ai or the Claude app too (Remote Control). */
  remote: HTMLSpanElement;
  name: HTMLSpanElement;
  model: HTMLSpanElement;
  pct: HTMLSpanElement;
  fill: HTMLDivElement;
  sub: HTMLDivElement;
  /** Writes the step under way on `sub`, while the conversations hide them. */
  step: StepLine;
  /** Its subagents, one indented row each. */
  subs: HTMLDivElement;
  actions: HTMLDivElement;
  actionsKey: string;
}

const cards = new Map<string, Card>();
const repoPanel = new RepoPanel(hub);
const store = new Map<string, Map<string, ChatItem>>();
/** The hub sent its state: before it, an empty queue only means that nothing is known yet. */
let known = false;
let snapshot: HubSnapshot = { sessions: [], costToday: { day: 0, cost: 0 }, models: [], catalogs: {}, usage: null, spend: null, topics: [], accounts: [], providers: [], decisions: [], closedDecisions: [], services: [], autonomy: { enabled: false, minutes: 20, nextAt: null, pending: false, latest: false }, showSteps: true };
// Worker whose conversation is open beside the master; null = the master alone.
let opened: string | null = null;
/** A conversation the user just opened: shown beside the master as soon as a snapshot has it. */
let pendingOpen: string | null = null;

// "New conversation", under the master's card: the user opens a worker conversation of their own.
const newButton = h('button', 'side-new');
newButton.type = 'button';
newButton.id = 'new-conversation';
mark(newButton, 'side.new-conversation');
newButton.title = `${t('side.newConversation')} · ${shortcut('N')}`;
newButton.append(icon(ICONS.plus), h('span', '', t('side.newConversation')));
masterSlot.after(newButton);
newButton.addEventListener('click', () => newConversation());

/** `text`: a first message already written; `made`: gets what shows the conversation once it exists, to call in its time. */
function newConversation(text = '', made: (show: () => void) => void = (show) => show()): void {
  void openNewConversation(
    hub,
    (id) =>
      made(() => {
        pendingOpen = id;
        openPending();
      }),
    text,
  );
}

function openPending(): void {
  if (!pendingOpen || !snapshot.sessions.some((s) => s.id === pendingOpen)) return;
  const id = pendingOpen;
  pendingOpen = null;
  openWorker(id);
}

const shown = readViewState();
pendingOpen = shown.opened;
/** The topic shown before: known from the first snapshot only, and anything may draw the window before it. */
let pendingTopic = shown.topic;
const draftsOf = (master: boolean) => Object.fromEntries(Object.entries(shown.drafts).filter(([key]) => (draftSession(key) === 'master') === master));
masterView.restoreDrafts(draftsOf(true));
workerView.restoreDrafts(draftsOf(false));
const keepView = viewStateKeeper(() => ({ opened: opened ?? pendingOpen, topic: pendingTopic ?? topicsView.shown, drafts: { ...workerView.draftTexts(), ...masterView.draftTexts() } }));
document.addEventListener('input', keepView);

setSubagentSource((id) => snapshot.sessions.find((s) => s.id === id));

const viewFor = (id: string) => (masterView.sessionId === id ? masterView : workerView.sessionId === id ? workerView : null);
const isClosed = (s: SessionView) => s.status === 'exited';
/** Workers at work: the master's Clawd conducts them. */
const workersBusy = () => snapshot.sessions.filter((s) => s.role === 'worker' && s.status === 'busy').length;

function actionButton(label: string, path: string, run: () => void): HTMLButtonElement {
  const btn = h('button', 'icon-btn');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.append(icon(path));
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    run();
  });
  return btn;
}

/**
 * Closed for good: its worktree was removed, or it is an instance of a post now off or deleted. Its conversation
 * stays readable.
 */
const ended = (s: SessionView) =>
  isClosed(s) && (s.tree?.state === 'removed' || (!!s.instance && !snapshot.sessions.some((p) => p.post?.id === s.instance?.postId)));

function renderActions(c: Card, s: SessionView): void {
  const key = `${s.role}:${isClosed(s)}:${s.post !== null}:${ended(s)}:${!!s.userOpened}`;
  if (c.actionsKey === key) return;
  c.actionsKey = key;
  c.actions.replaceChildren();
  // A permanent worker sleeps and wakes; it goes away with its post, in the settings.
  if (s.post) {
    c.actions.append(isClosed(s) ? mark(actionButton(t('card.wake'), ICONS.resume, () => hub.resume(s.id)), 'side.worker-wake') : mark(actionButton(t('card.sleep'), ICONS.moon, () => hub.stop(s.id)), 'side.worker-sleep'));
    return;
  }
  // The user's own conversation sleeps and wakes too (its worktree stays); removing it is what ends it.
  if (s.userOpened) {
    if (!isClosed(s)) c.actions.append(mark(actionButton(t('card.sleepConversation'), ICONS.moon, () => hub.stop(s.id)), 'side.worker-sleep'));
    else if (!ended(s)) c.actions.append(mark(actionButton(t('card.wake'), ICONS.resume, () => hub.resume(s.id)), 'side.worker-wake'));
    if (isClosed(s)) c.actions.append(mark(actionButton(t('card.remove'), ICONS.remove, () => hub.remove([s.id])), 'side.worker-remove'));
    return;
  }
  if (!isClosed(s) && s.role === 'worker') c.actions.append(mark(actionButton(t('card.close'), ICONS.stop, () => hub.stop(s.id)), 'side.worker-stop'));
  if (isClosed(s) && !ended(s)) c.actions.append(mark(actionButton(t('card.resume'), ICONS.resume, () => hub.resume(s.id)), 'side.worker-wake'));
  if (isClosed(s) && s.role === 'worker') c.actions.append(mark(actionButton(t('card.remove'), ICONS.remove, () => hub.remove([s.id])), 'side.worker-remove'));
}

interface Layout {
  /** In the sidebar's order, folded folders included. */
  team: SessionView[];
  /** In a folded folder: no shortcut. */
  folded: Set<SessionView>;
  tree: Arranged<Block>;
  extra: Block[];
  active: SessionView[];
  closed: SessionView[];
}

/**
 * Who goes where in the sidebar: each post with its instances at work, the posts of its groups under a lead, in the
 * user's folders or not; the other active workers, the closed ones.
 */
function layout(sessions: SessionView[]): Layout {
  const posts = sessions.filter((s) => s.post).sort((a, b) => (a.post?.order ?? 0) - (b.post?.order ?? 0));
  const under = (p: SessionView) => sessions.filter((s) => s.instance && s.instance.postId === p.post?.id && !isClosed(s));
  const placed = new Set<SessionView>();
  const block = (p: SessionView): SessionView[] => {
    if (placed.has(p)) return [];
    placed.add(p);
    return [p, ...under(p), ...posts.filter((m) => m.group?.leadId === p.id).flatMap(block)];
  };
  // A lead that is itself a member goes with its own lead; what a loop would leave out comes last.
  const blocks = posts.filter((p) => !inGroup(p)).map(block);
  const extra = posts.map(block).filter((b) => b.length > 0);
  const tree = arrangeTeam(blocks, (b) => b[0]?.id ?? '', folders.current);
  const team = [...tree.folders.flatMap((f) => f.posts.flat()), ...tree.root.flat(), ...extra.flat()];
  const folded = new Set(tree.folders.filter((f) => f.folder.collapsed).flatMap((f) => f.posts.flat()));
  const rest = sessions.filter((s) => s.role === 'worker' && !team.includes(s));
  // The user's own conversations stay among the active ones while they sleep: a message wakes them.
  const shown = (s: SessionView) => !isClosed(s) || (!!s.userOpened && !ended(s));
  // Newest first: the latest missions are the ones worth a look.
  return { team, folded, tree, extra, active: rest.filter(shown), closed: rest.filter((s) => !shown(s)).reverse() };
}

/** A post shown under its group's lead, when the lead is a post too. */
const inGroup = (s: SessionView) => !!s.post && !!s.group && snapshot.sessions.some((l) => l.id === s.group?.leadId && l.post && l.id !== s.id);

/** Nested under its post: an instance at work, its card in the team list. */
const nested = (s: SessionView) => !!s.instance && !isClosed(s) && snapshot.sessions.some((p) => p.post?.id === s.instance?.postId);

/** Shows a worker's conversation beside the master (a closed one is read from its transcript), or hides it. */
function openWorker(id: string | null): void {
  opened = id;
  if (id) hub.open(id);
  render();
  if (id) workerView.focus();
  else masterView.focus();
}

// ---------- sidebar ----------

function ensureCard(s: SessionView): Card {
  const existing = cards.get(s.id);
  if (existing) return existing;
  const root = mark(h('div', s.role === 'master' ? 'card master' : 'card'), s.role === 'master' ? 'side.master' : 'side.worker');
  const row = h('div', 'card-row');
  const avatar = new Avatar('card');
  const tree = h('span', 'card-tree');
  tree.append(icon(ICONS.branch));
  tree.setAttribute('aria-hidden', 'true');
  tree.hidden = true;
  const mine = h('span', 'card-tree card-mine');
  mine.append(icon(ICONS.user));
  mine.setAttribute('aria-hidden', 'true');
  mine.hidden = true;
  const remote = h('span', 'card-tree card-remote');
  remote.append(icon(ICONS.phone));
  remote.hidden = true;
  const name = h('span', 'card-name');
  row.append(remote, mine, tree, name);
  const meta = h('div', 'card-meta');
  const model = h('span');
  const pct = h('span', 'card-pct');
  meta.append(model, pct);
  const meter = h('div', 'meter');
  const fill = h('div', 'meter-fill');
  meter.append(fill);
  const sub = h('div', 'card-sub');
  const subs = h('div', 'card-subs');
  subs.hidden = true;
  const actions = h('div', 'card-actions');
  root.append(avatar.root, row, meta, meter, sub, subs, actions);
  root.addEventListener('click', () => {
    if (s.role === 'master') masterView.focus();
    else openWorker(opened === s.id ? null : s.id);
  });
  if (s.role === 'master') masterSlot.append(root);
  const card = { root, avatar, tree, mine, remote, name, model, pct, fill, sub, step: new StepLine(sub), subs, actions, actionsKey: '' };
  cards.set(s.id, card);
  return card;
}

/** What the card says under the meter: live activity while working, else the latest news. */
/** The first background task for the compact card: its summary and, for a server, its address. */
function cardTask(s: SessionView, label: string): string {
  const task = taskView(label, s.backgroundPorts?.[label]);
  return oneLine(task.port === null ? task.summary : `${task.summary} · localhost:${task.port}`);
}

/** "En arrière-plan : …" without the subagents its rows already show; their count when they are all there is. */
function cardBackground(s: SessionView): string {
  const { tasks, linked } = splitBackground(s.background, s.subagents);
  if (tasks.length === 0) return tn('card.subagents', linked.length);
  return t('card.background', { text: [cardTask(s, tasks[0]), tasks.length > 1 ? `+${tasks.length - 1}` : ''].filter(Boolean).join(' · ') });
}

/** A subagent's row opens its worker's view (the master's is always open) and its activity over it. */
function openSub(s: SessionView, id: string): void {
  if (s.role === 'worker' && opened !== s.id) openWorker(s.id);
  openSubagent(s.id, id);
}

/** Far more than a card's line shows, of a text that may be pages long: every card is written again at each change. */
const cardLine = (text: string): string => oneLine(text.slice(0, 600)).slice(0, 300);

function cardSub(s: SessionView, last: ChatItem | undefined): { text: string; cls: string } {
  if (s.status === 'attention') return { text: t('card.attention'), cls: 'warn' };
  if (s.tree?.install === 'running' && !isClosed(s)) return { text: t('card.installing'), cls: 'live' };
  if (s.tree?.state === 'kept' && isClosed(s)) return { text: t('card.treeKept', { reasons: s.tree.kept.map((k) => t(`tree.why.${k}`)).join(' · ') }), cls: 'warn' };
  if (s.compacting && !isClosed(s)) return { text: `▸ ${t('slash.compacting')}`, cls: 'live' };
  if (s.status === 'busy') {
    const activity = activityOf(last);
    return { text: activity ? `▸ ${activity}` : t('card.working'), cls: 'live' };
  }
  if (s.background.length > 0 && !isClosed(s)) return { text: cardBackground(s), cls: 'live' };
  if (failed(s)) return { text: t('card.failed', { error: s.error }), cls: 'error' };
  if (s.post && asleep(s)) return { text: cardLine(s.post.description), cls: '' };
  if (s.lastMessage) return { text: cardLine(s.lastMessage), cls: '' };
  if (s.mission) return { text: cardLine(s.mission), cls: '' };
  return { text: s.role === 'master' ? t('master.yourConversation') : t(`status.${s.status}`), cls: '' };
}

function renderCard(s: SessionView): void {
  const c = ensureCard(s);
  const m = s.metrics;
  const last = lastOf(store.get(s.id));
  c.root.classList.toggle('selected', s.id === opened);
  // A resting permanent worker (or the user's own conversation) gets the compact card of a closed one, without its faded look.
  const resting = isClosed(s) && (s.post !== null || asleep(s));
  c.root.classList.toggle('closed', isClosed(s) && s.role === 'worker' && !resting);
  c.root.classList.toggle('asleep', resting);
  // Under its post the job is enough ("agenda"); elsewhere the post goes with it ("crm · agenda").
  const inTeam = nested(s);
  c.root.classList.toggle('instance', inTeam);
  c.root.classList.toggle('member', inGroup(s));
  c.avatar.update(s, last, sessionMascot(s, snapshot.accounts), s.role === 'master' ? workersBusy() : 0);
  setHidden(c.tree, s.tree?.state !== 'active');
  setHidden(c.mine, !s.userOpened);
  setHidden(c.remote, !s.remote);
  c.remote.title = t(s.remoteApp === 'chatgpt' ? 'remote.card.chatgpt' : 'remote.card');
  setText(c.name, inTeam && s.instance ? s.instance.topic : displayName(s));
  setText(c.model, [s.modelLabel, s.effort ? effortLabel(s.effort) : ''].filter(Boolean).join(' · '));
  setText(c.pct, fmtPct(m?.contextPct, m?.estimated));
  // A scale on the compositor rather than a width: the meter moves without a layout.
  c.fill.style.transform = `scaleX(${Math.min(100, m?.contextPct ?? 0) / 100})`;
  setClass(c.fill, `meter-fill ${level(m?.contextPct)}`);
  // The conversations do not show the steps: the master's card says the one under way, a worker's view its own.
  const step = snapshot.showSteps || s.role !== 'master' ? null : stepOf(s, last);
  if (step !== null) {
    setClass(c.sub, 'card-sub step-line');
    c.step.show(step);
  } else {
    if (c.sub.classList.contains('step-line')) c.step.clear();
    const sub = cardSub(s, last);
    setText(c.sub, sub.text);
    setClass(c.sub, `card-sub ${sub.cls}`);
  }
  c.root.classList.toggle('quiet', !snapshot.showSteps);
  // A closed card stays compact: what its subagents did is in its view.
  if (isClosed(s)) setHidden(c.subs, true);
  else renderSubagentRows(c.subs, s, 'card', openSub);
  // A worktree is named by its branch, never by its path.
  const where = s.instance && s.tree ? t('card.instanceTip', { post: s.instance.post, branch: s.tree.branch }) : s.tree ? t('card.treeTip', { branch: s.tree.branch }) : s.cwd;
  const groups = [s.userOpened ? t('card.userOpened') : '', s.leads?.length > 0 ? t('card.leadOf', { list: s.leads.join(', ') }) : '', s.group ? t('card.memberOf', { name: s.group.name }) : ''].filter(Boolean);
  const tip = groups.length > 0 ? `${groups.join(' · ')}\n${where}` : where;
  setTitle(c.root, tip);
  renderActions(c, s);
}

try {
  closedGroup.open = localStorage.getItem('closedOpen') === '1';
} catch {
  // Storage unavailable: collapsed.
}
// Clearing the whole "Done" group: the header asks first, with the count, in place of its title.
const closedSummary = closedGroup.querySelector('summary') as HTMLElement;
const closedConfirm = h('span', 'closed-confirm');
const closedClear = actionButton(t('side.clearClosed'), ICONS.remove, () => {
  askClearClosed(closedIds);
  // Enter right after the click must not clear them all.
  (closedConfirm.querySelector('button') as HTMLButtonElement).focus();
});
closedClear.classList.add('closed-clear');
mark(closedClear, 'side.closed-clear');
closedSummary.append(closedClear, closedConfirm);
/** The closed sessions the group shows; those the question named, while it is asked. */
let closedIds: string[] = [];
let clearing: string[] | null = null;

function askClearClosed(ids: string[] | null): void {
  clearing = ids;
  closedSummary.classList.toggle('confirming', ids !== null);
  if (!ids) {
    closedConfirm.replaceChildren();
    return;
  }
  const no = actionLabel(t('side.clearClosedCancel'), 'btn small', () => {
    askClearClosed(null);
    closedClear.focus();
  });
  const yes = actionLabel(t('side.clearClosedYes'), 'btn small danger', () => {
    hub.remove(ids);
    askClearClosed(null);
  });
  closedConfirm.replaceChildren(h('span', 'closed-confirm-text', tn('side.clearClosedAsk', ids.length)), no, yes);
}

function actionLabel(label: string, cls: string, run: () => void): HTMLButtonElement {
  const btn = h('button', cls, label);
  btn.type = 'button';
  btn.addEventListener('click', run);
  return btn;
}

// Inside the header, a click on a button or on the question must not fold the group (captured: the buttons stop it).
closedSummary.addEventListener(
  'click',
  (e) => {
    if (clearing || (e.target as HTMLElement).closest('button')) e.preventDefault();
  },
  true,
);
// Asked, then left for something else: the header comes back.
closedSummary.addEventListener('focusout', (e) => {
  if (clearing && !closedSummary.contains(e.relatedTarget as Node | null)) askClearClosed(null);
});
closedConfirm.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  askClearClosed(null);
  closedClear.focus();
});

closedGroup.addEventListener('toggle', () => {
  try {
    localStorage.setItem('closedOpen', closedGroup.open ? '1' : '0');
  } catch {
    // Not persisted: fine.
  }
});

let servicesKey = '';
/** The services running or queued (servers, long and heavy jobs): the link or the name, who asked and where it stands,
 * a button to stop it; the panel (the label's button) has the machine, the log and the ended ones. */
function renderServices(): void {
  servicesView.update(snapshot.services);
  const active = snapshot.services.filter((v) => v.state !== 'ended');
  setHidden(servicesGroup, active.length === 0);
  setText($('services-count'), active.length ? String(active.length) : '');
  const now = Date.now();
  const key = [Math.floor(now / 60_000), ...active.map((v) => `${v.id}\t${v.state}\t${v.waiting?.detail ?? ''}\t${v.ownerClosed ?? ''}`)].join('\n');
  if (key === servicesKey) return;
  servicesKey = key;
  servicesList.replaceChildren(
    ...active.map((v) => {
      const row = h('div', 'serve-row');
      row.title = `${v.command}\n${v.cwd}\n${serviceOwner(v)}`;
      const head = (v.state === 'running' && serviceLink(v, (url) => hub.openExternal(url))) || h('span', 'serve-name', v.name);
      row.append(head, h('span', 'serve-what', `${serviceState(v, now, true)} · ${serviceOwner(v)}`), stopButton(v, hub));
      return row;
    }),
  );
}
$('services-open').addEventListener('click', () => servicesView.open());

function renderRepos(): void {
  repoPanel.setWorkers(snapshot.sessions);
  repoPanel.setFocus(snapshot.sessions.find((s) => s.id === opened)?.cwd ?? null);
}

// ---------- status bar ----------

function sbItem(label: string, value: string, cls = '', title = ''): HTMLDivElement {
  const item = h('div', 'sb-item');
  item.title = title;
  if (label) item.append(h('span', '', label));
  item.append(h('span', `sb-num ${cls}`, value));
  return item;
}

function resetTime(epochSeconds: number | null, withDay: boolean): string {
  if (!epochSeconds) return '';
  const opts: Intl.DateTimeFormatOptions = withDay ? { weekday: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' };
  return t('sb.reset', { date: new Date(epochSeconds * 1000).toLocaleString(LANG, opts) });
}

/** When the plan limits were last read, and whether the last attempt failed. */
function usageWhen(usage: UsageState): string {
  const when = usage.measuredAt ? t('sb.measured', { date: new Date(usage.measuredAt).toLocaleString(LANG, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }) : t('sb.neverMeasured');
  return [when, usage.failed ? t('sb.readFailed') : ''].filter(Boolean).join('\n');
}

const GAUGE_LABEL = { fiveHour: 'sb.5h', sevenDay: 'sb.7d', fable: 'sb.fable' } as const satisfies Record<UsageGauge['window'], string>;

/** A plan-limit figure that can be claimed, with its reset time. */
function usageItem(usage: UsageState, gauge: UsageGauge): HTMLDivElement {
  return sbItem(t(GAUGE_LABEL[gauge.window]), fmtPct(gauge.pct), level(gauge.pct), [resetTime(gauge.resetsAt, gauge.window !== 'fiveHour'), usageWhen(usage)].filter(Boolean).join('\n'));
}

/**
 * The month's real consumption of a bridged account (Qwen on Alibaba's Token Plan, say), whose plan exposes no quota
 * the hub can read: tokens and turns from the log, the cost only when every token has a known price. With a reading
 * the user pasted from the plan's console, that percent shows — dated, marked as the console's, never derived from
 * the tokens; a click opens the console page for the exact figure, or the settings to paste one.
 */
function spendItem(spend: AccountSpend): HTMLButtonElement {
  const item = mark(h('button', 'sb-item sb-cost sb-spend'), 'status.cost');
  const date = (ms: number) => new Date(ms).toLocaleDateString(LANG, { day: 'numeric', month: 'short' });
  const when = (ms: number) => new Date(ms).toLocaleString(LANG, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const parts = [
    t('sb.spendTip', { name: spend.name }),
    t('sb.spendWindow', { from: date(spend.from), to: date(spend.to) }),
    tn('cost.turns', spend.turns, { n: String(spend.turns) }),
    t('cost.tokens', { n: fmtTokens(tokenCount(spend.usage)) }),
    t('sb.spendCache', { n: fmtTokens(spend.usage.cacheRead) }),
  ];
  if (spend.priced) parts.push(`${t('sb.cost')}: ${fmtCost(spend.usage.cost)}`);
  else parts.push(t('sb.spendNoPrice'));
  if (spend.anchor) {
    const pct = spend.anchor.pct.toLocaleString(LANG, { maximumFractionDigits: 2 });
    parts.push('', spend.anchorStale ? t('sb.spendAnchorStale', { pct, date: when(spend.anchor.at) }) : t('sb.spendAnchor', { pct, date: when(spend.anchor.at) }));
    parts.push(t('sb.spendSince', { n: fmtTokens(spend.sinceTokens ?? 0) }));
    if (spend.resetAt) parts.push(t('sb.spendReset', { date: when(spend.resetAt) }));
    parts.push(spend.consoleUrl ? t('sb.spendOpenConsole') : t('sb.spendNoConsole'), t('cost.open'));
    item.title = parts.join('\n');
    item.setAttribute('aria-haspopup', spend.consoleUrl ? 'false' : 'dialog');
    item.append(h('span', '', t('sb.month')), h('span', 'sb-num', `${pct}%`));
    if (spend.anchorStale) item.append(h('span', 'sb-unpriced', t('sb.spendStaleMark')));
    // With a console link the click goes there for the exact figure; without one, the cost breakdown as before.
    item.addEventListener('click', () => (spend.consoleUrl ? hub.openExternal(spend.consoleUrl) : toggleCostPanel(hub, item, () => snapshot.providers)));
    return item;
  }
  parts.push(t('sb.spendConsole'), t('cost.open'));
  item.title = parts.join('\n');
  item.setAttribute('aria-haspopup', 'dialog');
  const tokens = tokenCount(spend.usage);
  item.append(h('span', '', t('sb.month')), h('span', 'sb-num', tokens > 0 ? fmtTokens(tokens) : '0'));
  if (spend.priced && tokens > 0) item.append(h('span', 'sb-num', fmtCost(spend.usage.cost)));
  else if (spend.unpricedTokens > 0) item.append(h('span', 'sb-unpriced', '+?'));
  item.addEventListener('click', () => toggleCostPanel(hub, item, () => snapshot.providers));
  return item;
}

/** Changes every 30 s: a figure turns "unknown" on its own when its reading gets old, without waiting for a new snapshot. */
const usageClock = () => Math.floor(Date.now() / 30_000);

/** The first worker that waits for an approval, then the one after it at each click. */
function openWaiting(): void {
  const waiting = snapshot.sessions.filter((s) => s.role === 'worker' && s.status === 'attention');
  const next = waiting[waiting.findIndex((s) => s.id === opened) + 1] ?? waiting[0];
  if (next) openWorker(next.id);
}

let statusKey = '';

function renderStatusbar(usage: UsageState | null): void {
  const workers = snapshot.sessions.filter((s) => s.role === 'worker' && !isClosed(s));
  const running = workers.filter((s) => s.status === 'busy').length;
  const attention = workers.filter((s) => s.status === 'attention').length;
  const master = snapshot.sessions.find((s) => s.role === 'master');
  // From midnight on, today's figure is 0 until a turn brings a new snapshot.
  const sameDay = snapshot.costToday.day === dayOf(Date.now());
  const today = sameDay ? snapshot.costToday.cost : 0;
  const unpriced = sameDay ? (snapshot.costToday.unpriced ?? 0) : 0;
  // Never out of sight while it is on: the sessions claude.ai or the Claude app can drive.
  const driven = snapshot.sessions.filter((s) => s.remote);
  const remote = driven.map(displayName);
  const phone = driven.some((s) => s.remoteApp === 'chatgpt');
  const key = JSON.stringify([master && statusDot(master), master && statusLabel(master), workers.length, running, attention, remote, phone, fmtCost(today), unpriced, usage, snapshot.spend, usageClock()]);
  if (key === statusKey) return;
  statusKey = key;

  const left: HTMLElement[] = [];
  if (master) {
    const item = h('div', 'sb-item');
    item.append(h('span', statusDot(master)), h('span', failed(master) ? 'sb-failed' : '', t('sb.master', { status: statusLabel(master) })));
    left.push(item);
  }
  left.push(h('span', 'sb-sep'), sbItem(t('sb.active'), String(workers.length)));
  if (running) left.push(sbItem(t('sb.running'), String(running)));
  if (attention) {
    const item = mark(h('button', 'sb-item sb-button'), 'status.to-approve');
    item.title = t('sb.toApproveHint');
    item.append(...sbItem(t('sb.toApprove'), String(attention), 'warn').childNodes);
    item.addEventListener('click', openWaiting);
    left.push(item);
  }
  if (remote.length) left.push(sbItem(t('sb.remote'), String(remote.length), 'sb-remote', t(phone ? 'sb.remoteTip.chatgpt' : 'sb.remoteTip', { names: remote.join(', ') })));
  $('sb-left').replaceChildren(...left);

  // Today's cost; a click opens the cost by provider and by repo. Turns without a known price are not in it: "+?" says so.
  const cost = mark(h('button', 'sb-item sb-button sb-cost'), 'status.cost');
  cost.title = [t('sb.costHint'), ...(unpriced > 0 ? [tn('sb.costUnpriced', unpriced, { n: unpriced })] : []), t('cost.open')].join('\n');
  cost.setAttribute('aria-haspopup', 'dialog');
  cost.append(h('span', '', t('sb.cost')), h('span', 'sb-num', fmtCost(today)));
  if (unpriced > 0) cost.append(h('span', 'sb-unpriced', '+?'));
  cost.addEventListener('click', () => toggleCostPanel(hub, cost, () => snapshot.providers));
  const right: HTMLElement[] = [cost];
  // Only the windows that apply to the account and hold a figure; none: the cost item tells why in its hint.
  const gauges = usage ? usageGauges(usage, Date.now()) : [];
  if (gauges.length) right.push(h('span', 'sb-sep'), ...gauges.map((g) => usageItem(usage!, g)));
  else if (usage) cost.title += `\n\n${t('sb.noLimits')}\n${usageWhen(usage)}`;
  // A bridged account has no plan figures to read: its real month consumption stands where the gauges would.
  if (snapshot.spend) right.push(h('span', 'sb-sep'), spendItem(snapshot.spend));
  $('sb-right').replaceChildren(...right);
}

window.setInterval(() => renderStatusbar(snapshot.usage), 30_000);

// ---------- render ----------

function render(): void {
  const { sessions, models } = snapshot;
  const ids = new Set(sessions.map((s) => s.id));
  for (const [id, card] of cards) {
    if (ids.has(id)) continue;
    card.root.remove();
    card.avatar.dispose();
    cards.delete(id);
    store.delete(id);
    workerView.forget(id);
    forgetClawd(id);
  }
  noteFleet(sessions);
  for (const view of [masterView, workerView]) view.setShowSteps(snapshot.showSteps);
  if (opened && !ids.has(opened)) opened = null;

  for (const s of sessions) renderCard(s);
  const { team, tree, extra, active, closed } = layout(sessions);
  const posts = team.filter((s) => s.post).length;
  const nodeOf = (s: SessionView) => (cards.get(s.id) as Card).root;
  folders.render(tree, extra, nodeOf);
  setHidden(teamGroup, posts === 0);
  setText($('team-count'), posts ? String(posts) : '');
  syncList(activeList, active.map(nodeOf));
  syncList(closedList, closed.map(nodeOf));
  setHidden(closedGroup, closed.length === 0);
  closedIds = closed.map((s) => s.id);
  // The question names what the group holds now: one resumed or closed meanwhile changes the count.
  if (clearing && clearing.join() !== closedIds.join()) askClearClosed(closed.length ? closedIds : null);
  setText($('closed-count'), String(closed.length));
  // Instances at work under their post count as active workers: "no active worker" would be wrong.
  setHidden($('worker-empty'), active.length > 0 || team.length > posts);
  setText($('worker-count'), active.length ? String(active.length) : '');

  if (workerView.sessionId !== opened) workerView.keepPlace(); // Read before its panel closes.
  workspace.classList.toggle('expanded', opened !== null);
  const master = sessions.find((s) => s.role === 'master');
  masterView.show(master, master && store.get(master.id), models, snapshot.accounts, snapshot.catalogs, snapshot.providers);
  masterView.setAutonomy(snapshot.autonomy);
  topicsView.update(snapshot.topics, snapshot.decisions);
  masterView.setCards(snapshot.decisions);
  if (known) speedrun.update(snapshot.decisions, snapshot.closedDecisions);
  const worker = sessions.find((s) => s.id === opened);
  workerView.show(worker, worker && store.get(worker.id), models, snapshot.accounts, snapshot.catalogs, snapshot.providers);
  renderStatusbar(snapshot.usage);
  renderServices();
  renderRepos();
  refreshSubagent();
  keepView();
}

// ---------- splitter (master | open worker) ----------

const splitter = $('splitter');
// The width is set on the only pane that uses it: a custom property on the workspace would restyle all that is in it.
const workerPane = $('pane-worker');
try {
  const saved = localStorage.getItem('dockWidth');
  if (saved) setDock(parseFloat(saved) || 42);
} catch {
  // Storage unavailable: default split.
}
/** The master always keeps at least half of the workspace. */
function setDock(pct: number): void {
  const width = Math.min(50, Math.max(28, pct));
  workerPane.style.setProperty('--dock-width', `${width.toFixed(1)}%`);
  splitter.setAttribute('aria-valuenow', width.toFixed(0));
}
function keepDock(): void {
  try {
    localStorage.setItem('dockWidth', workerPane.style.getPropertyValue('--dock-width'));
  } catch {
    // Not persisted: fine.
  }
}
splitter.setAttribute('aria-label', t('split.label'));
splitter.addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowLeft' ? 2 : e.key === 'ArrowRight' ? -2 : 0;
  if (!step) return;
  e.preventDefault();
  // From the width shown: a small window may give less than the one kept.
  setDock((workerPane.getBoundingClientRect().width / workspace.getBoundingClientRect().width) * 100 + step);
  keepDock();
});
splitter.addEventListener('pointerdown', (e) => {
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add('dragging');
  workspace.classList.add('resizing');
  const rect = workspace.getBoundingClientRect();
  const move = (ev: PointerEvent) => setDock(((rect.right - ev.clientX) / rect.width) * 100);
  const up = () => {
    splitter.classList.remove('dragging');
    workspace.classList.remove('resizing');
    splitter.removeEventListener('pointermove', move);
    splitter.removeEventListener('pointerup', up);
    splitter.removeEventListener('pointercancel', up);
    keepDock();
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('pointerup', up);
  splitter.addEventListener('pointercancel', up);
});

// ---------- keyboard ----------

/**
 * The team (posts and their instances), then the active workers, as the sidebar shows them: Ctrl/Cmd+2 to 9 open them
 * in that order. A folded folder's posts are not shown: they come last, without a shortcut.
 */
function sidebarOrder(): { shown: SessionView[]; folded: SessionView[] } {
  const { team, folded, active } = layout(snapshot.sessions);
  return { shown: [...team.filter((s) => !folded.has(s)), ...active], folded: team.filter((s) => folded.has(s)) };
}

/** The master's conversation, on a topic. */
function openTopic(id: string | null): void {
  openWorker(null);
  topicsView.show(id);
  masterView.focus();
}

/** Counted as the button is: the same capture, by another way. */
function captureFromPalette(): void {
  noteUse('capture.start');
  void startCapture(null, 200);
}

/** Everything the hub can do from the keyboard, with its shortcut when it has one. */
function commands(): Command[] {
  const list: Command[] = [{ title: t('palette.master'), keys: shortcut('1'), run: () => openWorker(null) }];
  const { shown, folded } = sidebarOrder();
  shown.forEach((s, i) => list.push({ title: t('palette.openWorker', { name: displayName(s) }), hint: statusLabel(s), keys: i < 8 ? shortcut(String(i + 2)) : undefined, run: () => openWorker(s.id) }));
  for (const s of folded) list.push({ title: t('palette.openWorker', { name: displayName(s) }), hint: statusLabel(s), run: () => openWorker(s.id) });
  if (topicsView.shown) list.push({ title: t('palette.topic', { title: t('topics.all') }), run: () => openTopic(null) });
  for (const x of snapshot.topics) if (x.id !== topicsView.shown) list.push({ title: t('palette.topic', { title: x.title }), run: () => openTopic(x.id) });
  if (opened) list.push({ title: t('palette.hideWorker'), run: () => openWorker(null) });
  list.push({ title: t('side.newConversation'), keys: shortcut('N'), run: () => newConversation() });
  list.push(
    { title: t('side.settings'), keys: shortcut(','), run: () => void setup.open('settings') },
    { title: t('ideas.palette'), run: () => void forumView.open('notebook') },
    { title: t('forum.title'), run: () => void forumView.open('forum') },
    { title: t('caps.mcp'), run: () => void capsView.open('mcp') },
    { title: t('caps.skills'), run: () => void capsView.open('skills') },
    { title: t('purge.title'), run: () => void purgeView.open() },
    { title: t('palette.services'), run: () => servicesView.open() },
    { title: t('palette.cost'), run: () => document.querySelector<HTMLElement>('.sb-cost')?.click() },
    { title: t('find.title'), keys: shortcut('F'), run: openFind },
    { title: t('palette.speedrun'), run: () => speedrun.toggle() },
    { title: t('past.title'), run: () => void pastView.open() },
    { title: t('palette.sketch'), run: () => inConversation((view) => view.use('sketch')) },
    ...(canCapture() ? [{ title: t('palette.capture'), keys: captureKeys() || undefined, run: captureFromPalette }] : []),
    { title: t('palette.dictation'), run: () => inConversation((view) => view.use('dictation')) },
    { title: t('palette.git'), keys: shortcut('G', true), run: () => repoPanel.toggle() },
    { title: t('palette.favorites'), keys: shortcut('M', true), run: openFavorites },
    { title: t('palette.repos'), run: () => void setup.open('settings', 'repos') },
    { title: t('update.check'), run: checkForUpdates },
  );
  for (const s of layout(snapshot.sessions).closed) list.push({ title: t('palette.openWorker', { name: displayName(s) }), hint: t('palette.closedWorker'), run: () => openWorker(s.id) });
  return list;
}

/** Does it in the conversation the focus is in, else the worker's beside the master, else the master's; `run`: false when it cannot. */
function inConversation(run: (view: ChatView) => boolean): void {
  const focus = document.activeElement;
  const first = $('pane-worker').contains(focus) ? workerView : $('pane-master').contains(focus) ? masterView : opened ? workerView : masterView;
  if (!run(first)) run(first === masterView ? workerView : masterView);
}

function openFavorites(): void {
  // Already open, its field typed in: it stays where it is.
  if (!$('menu').contains(document.activeElement)) inConversation((view) => view.openFavorites());
}

const openFind = () => inConversation((view) => view.openFind());

initCapture({
  hub,
  targets: () => {
    const { team, active } = layout(snapshot.sessions);
    return [...snapshot.sessions.filter((s) => s.role === 'master'), ...team, ...active];
  },
  // The pane the focus is in (kept while another application is in front), else the open worker's, else the master's.
  shown: () => [$('pane-master').contains(document.activeElement) ? masterView.sessionId : opened, masterView.sessionId],
  topic: () => snapshot.topics.find((x) => x.id === topicsView.shown) ?? null,
  hasTopic: (id) => snapshot.topics.some((x) => x.id === id),
  provider: (s) => providerName(s, snapshot.accounts, snapshot.providers),
  open: (id, toWrite, topic) => {
    if (!viewFor(id)) openWorker(id);
    if (id === masterView.sessionId) {
      if (topicsView.shown !== topic) topicsView.show(topic);
      if (toWrite) speedrun.uncover();
    }
    return viewFor(id);
  },
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || setup.isOpen || capsView.isOpen || forumView.isOpen || purgeView.isOpen || servicesView.isOpen || pastView.isOpen) return;
  if (isMod(e) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    noteKey(e, 'key.palette');
    showPalette(commands());
  } else if (paletteOpen()) {
    return;
  } else if (speedrun.key(e)) {
    noteKey(e, 'key.decisions');
  } else if (isMod(e) && e.key === ',') {
    e.preventDefault();
    noteKey(e, 'key.settings');
    void setup.open('settings');
  } else if (isMod(e) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    noteKey(e, 'key.find');
    openFind();
  } else if (isMod(e, true) && e.code === 'KeyG') {
    e.preventDefault();
    noteKey(e, 'key.git');
    repoPanel.toggle();
  } else if (isMod(e, true) && e.key.toLowerCase() === 'm') {
    // The letter, wherever it is: on an AZERTY keyboard M is not on the key QWERTY calls M.
    e.preventDefault();
    noteKey(e, 'key.favorites');
    openFavorites();
  } else if (isMod(e) && e.code === 'KeyN') {
    e.preventDefault();
    noteKey(e, 'key.new-conversation');
    newConversation();
  } else if (isMod(e) && /^(Digit|Numpad)[1-9]$/.test(e.code)) {
    // 1: the master; 2 to 9: the team and the active workers, in the sidebar's order. Physical keys: on an AZERTY
    // keyboard the digits are shifted.
    e.preventDefault();
    noteKey(e, 'key.switch');
    const n = Number(e.code.slice(-1));
    const target = n === 1 ? null : sidebarOrder().shown[n - 2];
    if (n === 1 || target) openWorker(target ? target.id : null);
  }
});

// ---------- boot ----------

// While nobody watches (out of focus), the screen follows once a second.
const AWAY_MS = 1000;
/** After a click or a key, what it changed shows at once rather than on the next beat. */
const ACTING_MS = 1000;
let renderDue = false;
let renderedAt = -Infinity;

function renderNow(): void {
  offBeat(renderNow);
  renderDue = false;
  renderedAt = performance.now();
  render();
  openPending();
}

// Sessions at work send a snapshot up to 12 times a second: they show on the beat the mascots move on (beat.ts).
const received = new SnapshotReceiver();
hub.onSnapshot((wire) => {
  const next = received.take(wire);
  if (!next) return hub.ready(); // Never expected: all of it again rather than a sidebar with holes.
  snapshot = next;
  known = true;
  setup.accountsChanged();
  if (pendingTopic) topicsView.restore(pendingTopic);
  pendingTopic = null;
  const now = performance.now();
  if (now - renderedAt >= AWAY_MS || (presence.focused && sinceActed() < ACTING_MS)) return renderNow();
  renderDue = true;
  atBeat(renderNow, presence.focused ? nextBeat(now, CALM_BEATS) : renderedAt + AWAY_MS);
});
// A streaming reply sends its items up to 25 times a second per session. The store takes them at once; the screen
// shows every session's together: text being written on the beat, a card alone on the slow one, anything else in an
// open conversation (a message, a step) at the next frame. A new conversation or an approval asked shows at once.
const unshown = new Unshown();
let showFrame = 0;

function showItems(): void {
  offBeat(showItems);
  window.cancelAnimationFrame(showFrame);
  showFrame = 0;
  for (const [id, changed] of unshown.take()) {
    const map = store.get(id);
    if (!map) continue;
    const view = viewFor(id);
    if (changed === 'reset') view?.reset(map);
    else view?.upsert(changed);
    // The card's activity line follows the latest step.
    const s = snapshot.sessions.find((x) => x.id === id);
    if (s) renderCard(s);
  }
}

hub.onItems((id, items, reset) => {
  let map = store.get(id);
  const fresh = !map || reset;
  if (reset) for (const view of [masterView, workerView]) view.startsOver(id);
  if (!map || reset) store.set(id, (map = new Map()));
  for (const item of items) map.set(item.id, item);
  unshown.add(id, items, fresh);
  if (fresh || items.some((i) => i.kind === 'permission')) return showItems();
  const now = performance.now();
  if (!presence.focused) return atBeat(showItems, now + AWAY_MS);
  if (!viewFor(id)) return atBeat(showItems, nextBeat(now, CALM_BEATS));
  const writing = items.every((i) => i.kind === 'thinking' || (i.kind === 'assistant' && i.live));
  if (writing) atBeat(showItems, nextBeat(now, BEATS));
  else showFrame ||= window.requestAnimationFrame(showItems);
});
hub.onItemsGone((id, ids, oldest) => {
  showItems();
  // Not in view, what was read before them ends too early now.
  for (const view of [masterView, workerView]) if (view.sessionId !== id) view.startsOver(id);
  const map = store.get(id);
  if (!map) return;
  const gone = ids.flatMap((item) => map.get(item) ?? []);
  for (const item of gone) map.delete(item.id);
  viewFor(id)?.remove(gone, oldest);
});
onPresence(() => {
  if (!presence.focused) return;
  if (renderDue) renderNow();
  if (unshown.size > 0) showItems();
});
// No render: the working line reads its session's pulse at its next tick.
hub.onPulse((pulses) => {
  for (const [id, pulse] of pulses) {
    const s = snapshot.sessions.find((x) => x.id === id);
    if (s) s.pulse = pulse;
  }
});
hub.onEvent((id, kind) => clawdEvent(id, kind));
// A click on a system notification: the master's conversation, on the topic it is about, or the worker's beside it.
hub.onOpenSession((id, topic) => {
  const worker = snapshot.sessions.find((s) => s.id === id)?.role === 'worker';
  openWorker(worker ? id : null);
  if (!worker) topicsView.show(topic);
});
reposRoot.append(repoPanel.root);
hub.onRepo((status) => repoPanel.update(status));
// The master changed the team: an open Team section shows it, the folders forget a post it deleted.
hub.onTeam(() => {
  setup.teamChanged();
  folders.reload();
});
// A notice that points to a section of the settings (a provider's program missing, for one).
window.addEventListener('hub:open-settings', (e) => {
  const section = (e as CustomEvent<unknown>).detail;
  void setup.open('settings', section === 'accounts' ? 'accounts' : 'general');
});
// The composer's /mcp and /skills.
window.addEventListener('hub:open-caps', (e) => void capsView.open((e as CustomEvent<unknown>).detail === 'skills' ? 'skills' : 'mcp'));
// The git panel's own buttons to follow another repo or stop following one.
window.addEventListener('hub:add-repo', () => void setup.open('settings', 'repos'));
window.addEventListener('hub:remove-repo', (e) => {
  const path = (e as CustomEvent<unknown>).detail;
  if (typeof path !== 'string') return;
  void hub.getSettings().then((v) => hub.saveSettings({ mainRepos: v.settings.mainRepos.filter((p) => p !== path) }));
});
// The worktrees earlier versions left: asked about once, over nothing else on screen and no message being written.
let treesToAsk = false;
hub.onOldTrees((view) => (treesToAsk = view.ask));
void hub.oldTrees().then((view) => (treesToAsk ||= view.ask));
const askTrees = window.setInterval(() => {
  if (!treesToAsk || document.hidden || dialogShown() || paletteOpen() || !$('menu').hidden || [...document.querySelectorAll('textarea')].some((el) => el.value.trim() !== '')) return;
  window.clearInterval(askTrees);
  void purgeView.askTrees();
}, 30_000);

// The repos the settings follow: the panel forgets the others.
hub.onRepos((paths) => {
  repoPanel.setRepos(paths);
  $('repos-empty').hidden = paths.length > 0;
});
initNews(hub);
initSpace(hub, () => void purgeView.open());
initSounds(hub);
initCliUpdates(hub);
initUsage(hub);
hub.ready();
// An unattended restart waits while a message is being written or the settings are open.
const windowOpen = () => setup.isOpen || capsView.isOpen || forumView.isOpen || purgeView.isOpen || servicesView.isOpen || pastView.isOpen || paletteOpen() || newConversationOpen() || fileActionsOpen() || sketchOpen();
initUpdates(hub, () => (windowOpen() ? 'open' : [...document.querySelectorAll('textarea')].some((el) => el.value.trim() !== '') ? 'draft' : ''), updateSlot);
masterView.focus();
// A first run opens the setup; so does a language change made in the middle of it (the page reloads).
if (!setup.resume()) {
  void hub.getSettings().then((v) => {
    if (!v.settings.onboarded) void setup.open('onboarding');
  });
}
// What changed since the last start (none on a new install): over the window once.
void showReleaseNotes(hub, windowOpen);
