import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { SpaceNotice } from '../shared/space';
import type { AlertKind } from '../shared/alerts';
import type { DictationEvent } from '../shared/dictation';
import type { CaptureResult, ChatItem, HubApi, HubEventKind, RepoStatus, SessionPulse, SnapshotWire, TeamRole } from '../shared/types';
import type { NewsToast } from '../shared/news';
import type { CliRun } from '../shared/cliUpdate';
import type { MachineHistoryView } from '../shared/machineHistory';
import type { MachineView } from '../shared/services';
import type { OldTreesView } from '../shared/oldTrees';
import type { UpdateState } from '../shared/update';

const api: HubApi = {
  onSnapshot: (cb) => {
    ipcRenderer.on('hub:snapshot', (_e, snapshot: SnapshotWire) => cb(snapshot));
  },
  onItems: (cb) => {
    ipcRenderer.on('hub:items', (_e, id: string, items: ChatItem[], reset: boolean) => cb(id, items, reset));
  },
  onItemsGone: (cb) => {
    ipcRenderer.on('hub:items-gone', (_e, id: string, ids: string[], oldest: boolean) => cb(id, ids, oldest));
  },
  onPulse: (cb) => {
    ipcRenderer.on('hub:pulse', (_e, pulses: [string, SessionPulse][]) => cb(pulses));
  },
  onRepo: (cb) => {
    ipcRenderer.on('hub:repo', (_e, status: RepoStatus) => cb(status));
  },
  onEvent: (cb) => {
    ipcRenderer.on('hub:event', (_e, id: string, kind: HubEventKind) => cb(id, kind));
  },
  onRepos: (cb) => {
    ipcRenderer.on('hub:repos', (_e, paths: string[]) => cb(paths));
  },
  onFocus: (cb) => {
    ipcRenderer.on('hub:focus', (_e, focused: boolean) => cb(focused));
  },
  onTeam: (cb) => {
    ipcRenderer.on('hub:team', (_e, team: TeamRole[]) => cb(team));
  },
  ready: () => ipcRenderer.send('hub:ready'),
  repoGraph: (path, filter, limit) => ipcRenderer.invoke('repo:graph', path, filter, limit),
  repoOpenFile: (path, file, action, digest) => ipcRenderer.invoke('repo:open-file', path, file, action, digest),
  repoDetails: (path, id) => ipcRenderer.invoke('repo:details', path, id),
  repoBranches: (path) => ipcRenderer.invoke('repo:branches', path),
  repoAction: (path, action) => ipcRenderer.invoke('repo:action', path, action),
  stopService: (id) => ipcRenderer.invoke('services:stop', id),
  startServiceNow: (id) => ipcRenderer.invoke('services:now', id),
  serviceDetail: (id) => ipcRenderer.invoke('services:detail', id),
  watchMachine: (on) => ipcRenderer.send('machine:watch', on),
  onMachine: (cb) => {
    ipcRenderer.on('hub:machine', (_e, m: MachineView) => cb(m));
  },
  onMachineHistory: (cb) => {
    ipcRenderer.on('hub:machine-history', (_e, h: MachineHistoryView) => cb(h));
  },
  open: (id) => ipcRenderer.send('session:open', id),
  send: (id, text, images, topic, files) => ipcRenderer.send('session:send', id, text, images, topic, files),
  pathOf: (file) => webUtils.getPathForFile(file),
  sketchPeek: () => ipcRenderer.invoke('sketch:peek'),
  sketchTake: (onlyFresh) => ipcRenderer.invoke('sketch:take', onlyFresh),
  sketchTaken: (hash) => ipcRenderer.send('sketch:taken', hash),
  captureState: () => ipcRenderer.invoke('capture:state'),
  // Checked here, out of the page's reach: a capture follows a click or a key of the user, never a script alone.
  capture: () => (navigator.userActivation.isActive ? ipcRenderer.invoke('capture:pick') : Promise.resolve({ ok: false, error: 'cancelled' })),
  captureReading: (on) => ipcRenderer.send('capture:reading', on),
  onCapture: (cb) => {
    ipcRenderer.on('hub:capture', (_e, result: CaptureResult) => cb(result));
  },
  interrupt: (id) => ipcRenderer.send('session:interrupt', id),
  setModel: (id, model) => ipcRenderer.send('session:model', id, model),
  setEffort: (id, effort) => ipcRenderer.send('session:effort', id, effort),
  resetChoice: (id) => ipcRenderer.send('session:resetChoice', id),
  setUltracode: (id, on) => ipcRenderer.send('session:ultracode', id, on),
  setMode: (id, mode) => ipcRenderer.send('session:mode', id, mode),
  setRemote: (id, on) => ipcRenderer.send('session:remote', id, on),
  remotePhones: (id, action, phone) => ipcRenderer.send('session:phones', id, action, phone ?? ''),
  setAccount: (id, account) => ipcRenderer.send('session:account', id, account),
  setProvider: (id, provider) => ipcRenderer.send('session:provider', id, provider),
  setProviderModel: (id, provider, model) => ipcRenderer.send('session:providerModel', id, provider, model),
  decide: (id, requestId, decision) => ipcRenderer.send('session:decide', id, requestId, decision),
  decisionsSubmit: (answers) => ipcRenderer.invoke('decisions:submit', answers),
  decisionDetail: (id) => ipcRenderer.invoke('decisions:detail', id),
  pastDecisions: () => ipcRenderer.invoke('decisions:past'),
  stop: (id) => ipcRenderer.send('session:stop', id),
  resume: (id) => ipcRenderer.send('session:resume', id),
  act: (id, item) => ipcRenderer.send('session:act', id, item),
  remove: (ids) => ipcRenderer.send('session:remove', ids),
  sessionCommands: (id) => ipcRenderer.invoke('session:commands', id),
  compact: (id, instructions) => ipcRenderer.send('session:compact', id, instructions),
  clear: (id, force) => ipcRenderer.send('session:clear', id, force === true),
  deleteTopic: (topic) => ipcRenderer.send('topic:delete', topic),
  moveTopic: (topic, group) => ipcRenderer.send('topic:move', topic, group ?? null),
  showCost: (id) => ipcRenderer.send('session:cost', id),
  analyze: (id) => ipcRenderer.invoke('session:analyze', id),
  costHistory: (from, to) => ipcRenderer.invoke('cost:history', from, to),
  tokenReport: (filters) => ipcRenderer.invoke('tokens:report', filters),
  tokenDetail: (filters, category) => ipcRenderer.invoke('tokens:detail', filters, category),
  onTokenProgress: (cb) => {
    const listener = (_e: unknown, progress: Parameters<typeof cb>[0]) => cb(progress);
    ipcRenderer.on('hub:token-progress', listener);
    return () => ipcRenderer.removeListener('hub:token-progress', listener);
  },
  openLocalFile: (id, path, action, digest) => ipcRenderer.invoke('session:open-file', id, path, action, digest),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  resolveMedia: (id, path) => ipcRenderer.invoke('media:resolve', id, path),
  older: (id, topic, from) => ipcRenderer.invoke('hub:older', id, topic, from),
  toolImage: (id, toolId, index) => ipcRenderer.invoke('media:tool-image', id, toolId, index),
  remoteMedia: (url) => ipcRenderer.invoke('media:remote', url),
  saveMedia: (url) => ipcRenderer.invoke('media:save', url),
  revealMedia: (url) => ipcRenderer.invoke('media:reveal', url),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  checkClaude: () => ipcRenderer.invoke('claude:check'),
  checkCodex: () => ipcRenderer.invoke('codex:check'),
  providers: () => ipcRenderer.invoke('providers:state'),
  connectProvider: (provider, method, key) => ipcRenderer.invoke('providers:connect', provider, method, key),
  loginProvider: (provider, method) => ipcRenderer.invoke('providers:login', provider, method),
  disconnectProvider: (provider, method) => ipcRenderer.invoke('providers:disconnect', provider, method),
  installProvider: (provider) => ipcRenderer.invoke('providers:install', provider),
  anthropicAccount: (action, id) => ipcRenderer.invoke('providers:anthropicAccount', action, id),
  setFavorite: (provider, model, on) => ipcRenderer.invoke('providers:favorite', provider, model, on),
  customProvider: (action, draft, key) => ipcRenderer.invoke('providers:custom', action, draft, key),
  tokenPlan: () => ipcRenderer.invoke('providers:token-plan'),
  tokenPlanSignIn: () => ipcRenderer.invoke('providers:token-plan-sign-in'),
  saveAccount: (account, key) => ipcRenderer.invoke('accounts:save', account, key),
  deleteAccount: (id) => ipcRenderer.invoke('accounts:delete', id),
  checkAccount: (id) => ipcRenderer.invoke('accounts:check', id),
  accountLogin: (id) => ipcRenderer.invoke('accounts:login', id),
  ghStatus: () => ipcRenderer.invoke('github:gh-status'),
  githubTerminal: () => ipcRenderer.invoke('github:terminal'),
  githubDeviceStart: () => ipcRenderer.invoke('github:device-start'),
  githubDeviceWait: () => ipcRenderer.invoke('github:device-wait'),
  githubCancel: () => ipcRenderer.send('github:cancel'),
  githubUseToken: (token) => ipcRenderer.invoke('github:use-token', token),
  githubUseGh: () => ipcRenderer.invoke('github:use-gh'),
  githubDisconnect: () => ipcRenderer.invoke('github:disconnect'),
  githubCheck: () => ipcRenderer.invoke('github:check'),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  conversationChoices: () => ipcRenderer.invoke('conversation:choices'),
  newConversation: (spec) => ipcRenderer.invoke('conversation:new', spec),
  scanRepos: (roots) => ipcRenderer.invoke('repos:scan', roots),
  githubRepos: () => ipcRenderer.invoke('github:repos'),
  cloneRepo: (slug, root) => ipcRenderer.invoke('repos:clone', slug, root),
  saveRole: (role) => ipcRenderer.invoke('team:save', role),
  deleteRole: (id) => ipcRenderer.invoke('team:delete', id),
  moveRole: (id, delta) => ipcRenderer.invoke('team:move', id, delta),
  saveGroup: (group) => ipcRenderer.invoke('group:save', group),
  deleteGroup: (id) => ipcRenderer.invoke('group:delete', id),
  agentFiles: () => ipcRenderer.invoke('team:agents'),
  forum: (action) => ipcRenderer.invoke('forum', action),
  ideas: (action) => ipcRenderer.invoke('ideas', action),
  purgeProjects: () => ipcRenderer.invoke('purge:projects'),
  purgeSuggest: () => ipcRenderer.invoke('purge:suggest'),
  purgeScan: (root) => ipcRenderer.invoke('purge:scan', root),
  purgeTrash: (scanId, ids) => ipcRenderer.invoke('purge:trash', scanId, ids),
  purgeSpace: (scanId) => ipcRenderer.invoke('purge:space', scanId),
  purgeHistory: (root) => ipcRenderer.invoke('purge:history', root),
  purgeRestore: (logId) => ipcRenderer.invoke('purge:restore', logId),
  purgeSettings: (root) => ipcRenderer.invoke('purge:settings', root),
  purgeSaveSettings: (root, exclude) => ipcRenderer.invoke('purge:save-settings', root, exclude),
  purgeAdd: () => ipcRenderer.invoke('purge:add'),
  purgeRemove: (root) => ipcRenderer.invoke('purge:remove', root),
  purgeOpen: (root) => ipcRenderer.invoke('purge:open', root),
  purgeReveal: (scanId, id) => ipcRenderer.invoke('purge:reveal', scanId, id),
  oldTrees: () => ipcRenderer.invoke('trees:list'),
  cleanOldTrees: (go, leave) => ipcRenderer.invoke('trees:clean', go, leave),
  laterOldTrees: () => ipcRenderer.invoke('trees:later'),
  neverOldTree: (path, on) => ipcRenderer.invoke('trees:never', path, on),
  openOldTree: (path) => ipcRenderer.invoke('trees:open', path),
  onSpace: (cb) => {
    ipcRenderer.on('hub:space', (_e, notice: SpaceNotice) => cb(notice));
  },
  trashDrafts: (id) => ipcRenderer.invoke('space:trash', id),
  leaveDrafts: (id) => ipcRenderer.invoke('space:leave', id),
  onOldTrees: (cb) => {
    ipcRenderer.on('hub:old-trees', (_e, view: OldTreesView) => cb(view));
  },
  triageStart: (target, scanId, scope) => ipcRenderer.invoke('triage:start', target, scanId, scope),
  triageView: (target, scanId) => ipcRenderer.invoke('triage:view', target, scanId),
  triageStop: (target) => ipcRenderer.invoke('triage:stop', target),
  triageTrash: (root, scanId, ids) => ipcRenderer.invoke('triage:trash', root, scanId, ids),
  triageClean: (paths) => ipcRenderer.invoke('triage:clean', paths),
  onTriage: (cb) => {
    ipcRenderer.on('hub:triage', () => cb());
  },
  capabilities: () => ipcRenderer.invoke('caps:get'),
  checkCapabilities: () => ipcRenderer.invoke('caps:check'),
  addMcp: (draft) => ipcRenderer.invoke('caps:mcp-add', draft),
  removeMcp: (name, source, project) => ipcRenderer.invoke('caps:mcp-remove', name, source, project),
  connectMcp: (name) => ipcRenderer.invoke('caps:mcp-connect', name),
  cancelConnectMcp: (name) => ipcRenderer.invoke('caps:mcp-connect-cancel', name),
  restartMcp: (name) => ipcRenderer.invoke('caps:mcp-restart', name),
  moveSkill: (dir, enable) => ipcRenderer.invoke('caps:skill-move', dir, enable),
  deleteSkill: (dir, disabled) => ipcRenderer.invoke('caps:skill-delete', dir, disabled),
  pasteSkill: (name, text) => ipcRenderer.invoke('caps:skill-paste', name, text),
  githubSkill: (url, skill) => ipcRenderer.invoke('caps:skill-github', url, skill),
  setPlugin: (id, on) => ipcRenderer.invoke('caps:plugin', id, on),
  pluginGovernance: () => ipcRenderer.invoke('plugins:governance'),
  savePluginRules: (rules) => ipcRenderer.invoke('plugins:rules', rules),
  finishSetup: () => ipcRenderer.invoke('setup:finish'),
  relaunch: () => ipcRenderer.send('app:relaunch'),
  busySessions: () => ipcRenderer.invoke('app:busy'),
  onUpdate: (cb) => {
    ipcRenderer.on('hub:update', (_e, state: UpdateState) => cb(state));
  },
  onNews: (cb) => {
    ipcRenderer.on('hub:news', (_e, toast: NewsToast) => cb(toast));
  },
  onAlert: (cb) => {
    ipcRenderer.on('hub:alert', (_e, kind: AlertKind) => cb(kind));
  },
  onOpenSession: (cb) => {
    ipcRenderer.on('hub:open-session', (_e, id: string, topic: string | null) => cb(id, topic));
  },
  ackNews: (provider) => ipcRenderer.send('providers:ack-news', provider),
  updateCli: (provider, action) => ipcRenderer.invoke('cli-update:start', provider, action),
  cliUpdates: () => ipcRenderer.invoke('cli-update:state'),
  dismissCliUpdate: (provider) => ipcRenderer.send('cli-update:dismiss', provider),
  onCliUpdate: (cb) => {
    ipcRenderer.on('hub:cli-update', (_e, run: CliRun) => cb(run));
  },
  updateState: () => ipcRenderer.invoke('update:state'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: (choice) => ipcRenderer.invoke('update:install', choice),
  answerUpdate: (answer) => ipcRenderer.send('update:answer', answer),
  openUpdateFolder: () => ipcRenderer.send('update:open-folder'),
  releaseNotes: () => ipcRenderer.invoke('notes:pending'),
  releaseNotesSeen: () => ipcRenderer.send('notes:seen'),
  dictationSupport: () => ipcRenderer.invoke('dictation:support'),
  dictationPermission: () => ipcRenderer.invoke('dictation:permission'),
  dictationStart: (terms) => ipcRenderer.invoke('dictation:start', terms),
  dictationAudio: (pcm) => ipcRenderer.send('dictation:audio', pcm),
  dictationStop: () => ipcRenderer.send('dictation:stop'),
  dictationCancel: () => ipcRenderer.send('dictation:cancel'),
  dictationKey: (preset, key) => ipcRenderer.invoke('dictation:key', preset, key),
  onDictation: (cb) => {
    ipcRenderer.on('dictation:event', (_e, event: DictationEvent) => cb(event));
  },
  usageAdd: (batch) => ipcRenderer.send('ui-usage:add', batch),
  usageReport: () => ipcRenderer.invoke('ui-usage:report'),
  usageExport: (format) => ipcRenderer.invoke('ui-usage:export', format),
  usageClear: () => ipcRenderer.invoke('ui-usage:clear'),
  usageOpenFolder: () => ipcRenderer.send('ui-usage:open-folder'),
};

contextBridge.exposeInMainWorld('hub', api);
