import { effortsFor, splitRecent } from '../shared/models';
import { providerOfAccount } from '../shared/providers';
import { CHAIN_MAX, FALLBACK_BACKS, isPaid, type FallbackConfig } from '../shared/fallback';
import { DEFAULT_ACCOUNT, firstAccount, isClaudeModel } from '../shared/accounts';
import { clientDataRule } from '../shared/clientData';
import { remoteAppOf, remoteKept } from '../shared/remote';
import { parseHex } from '../shared/background';
import { applyBackground } from './background';
import { ProvidersPanel } from './providers';
import { CaptureSetting } from './captureSetting';
import { LANG_NAMES, LANGS } from '../shared/i18n';
import { NO_LIMIT, PARALLEL_LIMITS } from '../shared/parallel';
import { inRange, LIFECYCLE_LIMITS, type LifecycleSettings } from '../shared/lifecycle';
import { AUTONOMY_MINUTES_LIMITS, AUTONOMY_PROMPT_MAX, isAutonomyMinutes } from '../shared/autonomy';
import { checkGroup, GROUP_LIMITS, GROUPS_MAX, isPostRef, normalizeGroup, refName, type GroupError } from '../shared/groups';
import { capEffort, checkRole, FOLDERS_MAX, fromTemplate, MODEL_RULE_MAX, normalizeRole, ROLE_LIMITS, ROLE_MODES, sessionNameOf, slugify, TEAM_MAX, TEMPLATE_IDS, type RoleError } from '../shared/team';
import {
  APP_NAME,
  EFFORTS,
  type Account,
  type ProviderBadge,
  type AgentFile,
  type Effort,
  type FoundRepo,
  type GithubDevice,
  type GithubRepo,
  type HubApi,
  type HubSettings,
  type Mode,
  type ModelOption,
  type SettingsPatch,
  type SettingsView,
  type TeamGroup,
  type TeamRole,
  SessionView,
  WORKER_EFFORT,
} from '../shared/types';
import type { AlertSettings } from '../shared/alerts';
import { DICTATION_KEYS, DICTATION_LANGUAGES, engineOf, STT_ENGINES, STT_PRESET_IDS, STT_PRESETS, type SttPresetId } from '../shared/dictation';
import { pickedByHand, pickedText } from './decided';
import { keyLabel } from './dictation';
import { copyButton, errorNote, folderName, h, icon, ICONS, mark } from './dom';
import { effortLabel, LANG, t, type Key } from './i18n';
import { mascotMark } from './mascot';
import { busyNote } from './busyNote';
import { forumModeration } from './forum';
import { updateSection } from './update';
import { usageSection } from './usageView';

type Section = 'general' | 'accounts' | 'github' | 'workspace' | 'repos' | 'sessions' | 'team' | 'usage' | 'about';
type Kind = 'onboarding' | 'settings';
type Resume = { mode: Kind; section: Section };
/** One repo of the picker: local (path), on GitHub only (slug, no path), or both. */
type Row = { name: string; path: string; slug: string; detail: string; private: boolean; pushedAt: number };

/** The settings the hub can refuse, by the name it gives back, as their screens call them. */
const FIELD_NAMES: Record<string, Key | undefined> = {
  workspaces: 'setup.workspace.folders',
  mainRepos: 'setup.repos.title',
  background: 'setup.background',
  masterInstructions: 'setup.sessions.instructions',
  modelRule: 'team.modelRule',
  fallback: 'setup.fallback',
  'github.clientId': 'setup.github.clientId',
  'dictation.baseUrl': 'setup.dictation.baseUrl',
  'dictation.model': 'setup.dictation.model',
  'autonomy.minutes': 'setup.autonomy.minutes',
  'autonomy.prompt': 'setup.autonomy.prompt',
};
// The first run connects the providers only: the team and the fallback start empty, nothing imposed.
/** The first run: what a session needs to start, in that order; the rest waits in the settings. */
const STEPS: Section[] = ['general', 'accounts', 'workspace'];
const SECTIONS: Section[] = ['general', 'accounts', 'github', 'workspace', 'repos', 'sessions', 'team', 'usage', 'about'];
const HUB_MODES: (Mode | '')[] = ['', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];
const MODEL_ALIASES = ['opus', 'sonnet', 'haiku'];
const MAIN_REPOS_MAX = 12;
/** Survives a reload of the page (a language change, a page that died), so the setup reopens where it was. */
const RESUME_KEY = 'setupResume';
/** Step of an unfinished first run, kept across restarts. */
const STEP_KEY = 'setupStep';

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not kept: the first run restarts at its first step.
  }
}
function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing kept.
  }
}
function stepReached(): Section {
  try {
    const step = localStorage.getItem(STEP_KEY) as Section | null;
    return step && STEPS.includes(step) ? step : 'general';
  } catch {
    return 'general';
  }
}

/** Folder names as a list shows them: the last part, with its parent when two would read the same. */
function folderNames(paths: string[]): string[] {
  const short = paths.map(folderName);
  return paths.map((p, i) => (short.filter((s) => s === short[i]).length > 1 ? p.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : short[i]));
}

/** A sign-in started in a terminal window is watched this long. */
const WAIT_MS = 15 * 60_000;
/** A classic token with the scopes the hub needs, ticked in advance. */
const NEW_TOKEN = 'https://github.com/settings/tokens/new?description=Claude%20Hub&scopes=repo,read:org,workflow';

/** First-run setup (steps, no way out before the end) and the settings screen (same sections, free navigation). */
export class SetupView {
  private readonly root = document.getElementById('setup') as HTMLDivElement;
  /** Kept across renders, so the dialog animates in once when it opens, not at every section change. */
  private readonly card = h('div', 'setup-card');
  private clearTimer = 0;
  private mode: Kind = 'settings';
  private section: Section = 'general';
  private view: SettingsView | null = null;
  private readonly captureSetting: CaptureSetting;
  /** The GitHub CLI on this computer; null until checked. */
  private gh: { installed: boolean; login: string } | null = null;
  private ghChecking = false;
  /** Until when the step watches a sign-in started in a terminal window (0: not watching). */
  private ghWait = 0;
  private watchTimer = 0;
  /** No terminal window could be opened: the step shows the command to type instead. */
  private noTerminal = false;
  private found: FoundRepo[] | null = null;
  private scanned = false;
  private ghRepos: GithubRepo[] | null = null;
  private repoFilter = '';
  private cloning = '';
  /** Result of checking the saved GitHub sign-in: null = not checked, '' = checking, 'ok' or an error code. */
  private githubHealth: string | null = null;
  /** "Allow everything" picked, waiting for the explicit confirmation shown under it. */
  private confirmBypass = false;
  /** The master on ChatGPT to be kept reachable, waiting for the confirmation shown under it. */
  private confirmPhone = false;
  /** Settings typed but not saved yet (see flush). */
  private pending: SettingsPatch = {};
  /** Focused before the dialog opened: it gets the focus back. */
  private returnFocus: HTMLElement | null = null;
  /** Start pressed while the master's provider has no access yet: the next press starts anyway. */
  private startAnyway = false;
  private device: GithubDevice | null = null;
  /** Post being edited (a copy; empty id for a new one), else null for the team list. */
  private draft: TeamRole | null = null;
  private draftDirty = false;
  /** Field the last check refused, outlined until it changes. */
  private draftError: { field: string; text: string } | null = null;
  /** "Allow everything" picked for the post being edited, waiting for its confirmation. */
  private confirmPostBypass = false;
  /** The post editor also lists the older models of each provider (behind "See more"). */
  private olderModels = false;
  /** Post whose deletion waits for the confirmation shown in its row. */
  private confirmDelete = '';
  /** Posts just sent back to their settings: their row stops saying otherwise before the hub's answer comes. */
  private readonly sentBack = new Set<string>();
  /** Group being edited in the team list (a copy; empty id for a new one), its refused field and text. */
  private groupDraft: TeamGroup | null = null;
  private groupError: { field: string; text: string } | null = null;
  /** Subagent files offered for import: null = list closed, [] = loading or none. */
  private agents: AgentFile[] | null = null;
  /** `detail`: the raw words behind an error, folded under "Details". */
  /** The words of a value just refused in its field, until the next click: see `refuseValue`. */
  private refused = '';
  /** `invalid`: about a value the hub refused; gone once a value is accepted. */
  private note: { text: string; tone: 'ok' | 'error'; detail?: string; invalid?: boolean } | null = null;
  private busy = false;
  /** The providers' blocks of Settings › Accounts. */
  private readonly providers: ProvidersPanel;
  private confirmAccountDelete = '';
  /** Group whose deletion waits for its second click. */
  private confirmGroupDelete = '';
  /** The key of a transcription service being typed, kept across renders; never shown back once saved. */
  private sttKey = '';
  /** A key is saved and the user asked to type another. */
  private sttKeyEditing = false;

  constructor(
    private readonly hub: HubApi,
    private readonly models: () => ModelOption[],
    /** The models an account lists for itself (Codex), else null: Claude's list applies. */
    private readonly catalog: (account: string) => ModelOption[] | null = () => null,
    /** When an account's limit ends (epoch seconds), while it is limited. */
    private readonly limitedUntil: (account: string) => number | null = () => null,
    /** The providers, connected or not, with the account behind each. */
    private readonly providerList: () => ProviderBadge[] = () => [],
    private readonly sessionList: () => SessionView[] = () => [],
  ) {
    this.providers = new ProvidersPanel(hub, { rerender: () => this.render(), errorText: (code) => this.accountErrorText(code), visible: () => !this.root.hidden && this.section === 'accounts', badges: () => this.providerList() });
    this.captureSetting = new CaptureSetting(hub, (captureShortcut) => this.save({ captureShortcut }));
    this.root.setAttribute('role', 'dialog');
    // Before the field left by this click or key tells its value.
    for (const gesture of ['mousedown', 'keydown']) this.root.addEventListener(gesture, () => (this.refused = ''), true);
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'setup-title');
    document.addEventListener('keydown', (e) => {
      if (this.root.hidden) return;
      if (e.key === 'Escape' && this.mode === 'settings') void this.close();
      else if (e.key === 'Tab') this.trapFocus(e);
    });
  }

  /** Tab cycles through the dialog's own controls only. */
  private trapFocus(e: KeyboardEvent): void {
    const items = [...this.root.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')].filter(
      (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null,
    );
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const inside = this.root.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  /** Kept while the setup is open: a page that dies has no time to say where it was. */
  private keepPlace(): void {
    try {
      sessionStorage.setItem(RESUME_KEY, JSON.stringify({ mode: this.mode, section: this.section }));
    } catch {
      // The setup starts over after a reload.
    }
  }

  /** Reopens the setup the page was reloaded in the middle of; false when there was none. */
  resume(): boolean {
    let saved: Resume | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? 'null') as Resume | null;
      sessionStorage.removeItem(RESUME_KEY);
    } catch {
      // Storage unavailable: start over.
    }
    if (!saved) return false;
    // The page of an earlier version may have been on a step the first run no longer has.
    void this.open(saved.mode, saved.mode === 'onboarding' && !STEPS.includes(saved.section) ? undefined : saved.section);
    return true;
  }

  async open(mode: Kind, section?: Section): Promise<void> {
    this.mode = mode;
    // A first run interrupted by a restart picks up at the step it reached.
    this.section = section ?? (mode === 'onboarding' ? stepReached() : 'general');
    this.note = null;
    this.sentBack.clear();
    this.view = await this.hub.getSettings();
    if (this.root.hidden) this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.clearTimeout(this.clearTimer);
    this.root.hidden = false;
    this.keepPlace();
    this.render();
  }

  /** Saves what was typed first: a refused value keeps the dialog open with its message. */
  async close(): Promise<void> {
    if (this.refused) {
      this.refused = '';
      return;
    }
    if (!(await this.flush(false)) || !(await this.saveDraft())) return;
    if (this.device) this.hub.githubCancel();
    this.device = null;
    this.captureSetting.stop();
    this.root.hidden = true;
    sessionStorage.removeItem(RESUME_KEY);
    // Emptied once its closing transition is over.
    this.clearTimer = window.setTimeout(() => this.root.hidden && this.root.replaceChildren(), 240);
    this.returnFocus?.focus();
    this.returnFocus = null;
  }

  /** Typed values wait here until their field loses focus, the section changes or the dialog closes. */
  private stage(patch: SettingsPatch): void {
    this.pending = { ...this.pending, ...patch, ...(patch.github ? { github: { ...this.pending.github, ...patch.github } } : {}) };
  }

  /** Saves what was typed; `redraw` once the user has left the field (a redraw would steal the caret). */
  private async flush(redraw: boolean): Promise<boolean> {
    const patch = this.pending;
    this.pending = {};
    if (Object.keys(patch).length === 0) return true;
    const r = await this.hub.saveSettings(patch);
    this.view = r;
    const corrected = r.ok && !!this.note?.invalid;
    if (corrected) this.note = null;
    if (!r.ok) this.note = { text: this.invalidText(r.error), tone: 'error', invalid: true };
    if (redraw || !r.ok || corrected) this.render();
    return r.ok;
  }

  // ---------- frame ----------

  private render(): void {
    const v = this.view;
    if (!v) return;
    this.root.dataset.view = this.mode === 'onboarding' ? 'onboarding' : `settings.${this.section}`;
    const sections = this.mode === 'onboarding' ? STEPS : SECTIONS;
    const nav = h('nav', 'setup-nav');
    nav.append(h('div', 'setup-nav-title', this.mode === 'onboarding' ? t('setup.firstRun') : t('side.settings')));
    sections.forEach((id, i) => {
      const item = mark(h('button', `setup-nav-item${id === this.section ? ' active' : ''}`), 'settings.section');
      if (this.mode === 'onboarding') item.append(h('span', 'setup-step-num', String(i + 1)));
      item.append(h('span', '', t(`setup.nav.${id}` as Key)));
      item.addEventListener('click', () => this.go(id));
      nav.append(item);
    });

    const body = h('div', 'setup-body');
    const content = h('div', 'setup-content');
    this.sectionBody(content, v);
    body.append(content);
    if (this.note) body.append(this.note.tone === 'error' ? errorNote('setup-note', this.note.text, this.note.detail) : h('div', 'setup-note ok', this.note.text));

    const foot = h('div', 'setup-foot');
    if (this.mode === 'onboarding') {
      const index = STEPS.indexOf(this.section);
      if (index > 0) foot.append(this.button(t('setup.back'), 'btn ghost', () => this.go(STEPS[index - 1])));
      foot.append(h('span', 'spacer'));
      // "Start" sent here for an account: it stays at hand, whatever the step.
      if (index < STEPS.length - 1 && !this.startAnyway) foot.append(this.button(t('setup.next'), 'btn primary', () => this.go(STEPS[index + 1])));
      else foot.append(this.button(this.startAnyway && !this.masterReady() ? t('setup.finish.anyway') : t('setup.finish'), 'btn primary', () => void this.finish()));
    } else {
      foot.append(h('span', 'spacer'));
      foot.append(busyNote(this.hub, 'setup-hint'), mark(this.button(t('setup.restart'), 'btn ghost', () => this.hub.relaunch()), 'settings.restart'));
      foot.append(this.button(t('setup.close'), 'btn primary', () => void this.close()));
    }
    body.append(foot);

    // Drawn again after a choice: the section stays where it was read, not back at its top.
    content.dataset.section = this.section;
    const before = this.card.querySelector<HTMLElement>('.setup-content');
    const at = before?.dataset.section === this.section ? before.scrollTop : 0;
    this.card.replaceChildren(nav, body);
    if (this.card.parentElement !== this.root) this.root.replaceChildren(this.card);
    content.scrollTop = at;
    content.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }

  private go(section: Section): void {
    // A post being edited is saved first; a refused one keeps the editor open with its message.
    if (this.draft && this.draftDirty) {
      void this.saveDraft().then((ok) => ok && this.go(section));
      return;
    }
    this.captureSetting.stop();
    this.draft = null;
    this.agents = null;
    this.confirmDelete = '';
    this.confirmAccountDelete = '';
    this.confirmGroupDelete = '';
    this.providers.reset();
    void this.flush(false);
    if (this.device) this.hub.githubCancel();
    this.device = null;
    this.confirmBypass = false;
    this.confirmPhone = false;
    this.startAnyway = false;
    this.ghWait = 0;
    this.noTerminal = false;
    const leaving = this.section;
    this.section = section;
    this.note = this.refused ? { text: this.refused, tone: 'error' } : null;
    this.refused = '';
    if (this.mode === 'onboarding') remember(STEP_KEY, section);
    this.keepPlace();
    this.render();
    if (this.mode === 'onboarding' && leaving === 'accounts') void this.alignDefaults().then((moved) => moved && !this.root.hidden && this.render());
  }

  /** Whether an account stands for a connected provider, or is an older hand-made one (always usable). */
  private usable(account: string): boolean {
    if (this.providerList().some((p) => p.connected && p.accountId === account)) return true;
    const own = this.view?.settings.accounts.find((a) => a.id === account);
    return !!own && providerOfAccount(own) === null;
  }

  /** The master's provider got connected while the setup asked for one: the warning goes, "Start" takes its name back. */
  accountsChanged(): void {
    if (this.root.hidden || !this.startAnyway || this.note?.tone !== 'error' || !this.masterReady()) return;
    this.note = null;
    this.render();
  }

  private masterReady(): boolean {
    return this.usable(this.view?.settings.masterAccount ?? DEFAULT_ACCOUNT);
  }

  /**
   * The master and the workers start on Anthropic. On a first run that connected other providers only, they move to the
   * first connected one (its default model), so the master does not stop at its first message. True when saved.
   */
  private async alignDefaults(): Promise<boolean> {
    const s = this.view?.settings;
    const first = this.providerList().find((p) => p.connected && p.accountId);
    if (!s || !first) return false;
    const patch: SettingsPatch = {};
    if (!this.usable(s.masterAccount)) Object.assign(patch, { masterAccount: first.accountId, master: { model: '', effort: s.master.effort } });
    if (!this.usable(s.workerAccount)) Object.assign(patch, { workerAccount: first.accountId, worker: { model: '', effort: s.worker.effort } });
    if (Object.keys(patch).length === 0) return false;
    const r = await this.hub.saveSettings(patch);
    this.view = r;
    return r.ok;
  }

  /**
   * The master needs its provider connected: without it, a first press shows the Accounts step and explains, a second
   * one starts anyway.
   */
  private async finish(): Promise<void> {
    if (!(await this.flush(false))) return;
    await this.alignDefaults();
    if (!this.startAnyway && !this.masterReady()) {
      this.startAnyway = true;
      this.section = 'accounts';
      this.note = { text: t('setup.finish.noAccess'), tone: 'error' };
      return this.render();
    }
    await this.hub.finishSetup();
    forget(STEP_KEY);
    await this.close();
  }

  private sectionBody(el: HTMLElement, v: SettingsView): void {
    switch (this.section) {
      case 'general':
        return this.general(el, v);
      case 'accounts':
        return this.accountsSection(el, v);
      case 'github':
        return this.github(el, v);
      case 'workspace':
        return this.workspace(el, v.settings);
      case 'repos':
        return this.repos(el, v);
      case 'sessions':
        return this.sessions(el, v.settings);
      case 'team':
        return this.team(el, v);
      case 'usage':
        return this.usage(el, v.settings.usageStats);
      case 'about':
        return this.about(el, v);
    }
  }

  // ---------- helpers ----------

  private button(label: string, cls: string, run: () => void, disabled = false): HTMLButtonElement {
    const b = h('button', cls, label);
    b.disabled = disabled || this.busy;
    b.addEventListener('click', run);
    return b;
  }

  private head(el: HTMLElement, title: string, lead: string): void {
    const heading = h('h2', 'setup-title', title);
    heading.id = 'setup-title';
    el.append(heading, h('p', 'setup-lead', lead));
  }

  private field(label: string, hint = ''): HTMLDivElement {
    const f = h('div', 'setup-field');
    f.append(h('div', 'setup-label', label));
    if (hint) f.append(h('div', 'setup-hint', hint));
    return f;
  }

  /** Imports a text snapshot beside an instruction field, preserving what is already typed. */
  private instructionFile(field: HTMLElement, area: HTMLTextAreaElement): void {
    const picker = h('input', 'setup-instructions-file');
    picker.type = 'file';
    picker.accept = '.md,.markdown,.mdx,.txt,.rst,.adoc,text/*';
    picker.hidden = true;
    const note = h('div', 'setup-hint setup-instructions-note');
    note.setAttribute('role', 'status');
    note.hidden = true;
    const add = this.button(t('instructions.file.add'), 'btn ghost small', () => picker.click());
    add.title = t('instructions.file.hint');
    const header = field.querySelector<HTMLElement>('.setup-label');
    header?.classList.add('setup-instructions-label');
    header?.append(add, picker);
    field.append(note);
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      picker.value = '';
      if (!file) return;
      void (async () => {
        add.disabled = true;
        note.hidden = true;
        const show = (text: string, error: boolean) => {
          note.textContent = text;
          note.classList.toggle('err', error);
          note.hidden = false;
        };
        try {
          const max = area.maxLength;
          // A UTF-8 character takes at most four bytes: bound the read before decoding it.
          if (file.size > max * 4) return show(t('instructions.file.large', { max }), true);
          const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
          if (!area.isConnected) return;
          if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content)) return show(t('instructions.file.unreadable'), true);
          if (!content.trim()) return show(t('instructions.file.empty'), true);
          const combined = area.value + (area.value && !area.value.endsWith('\n\n') ? (area.value.endsWith('\n') ? '\n' : '\n\n') : '') + content;
          if (combined.length > max) return show(t('instructions.file.limit', { count: combined.length, max }), true);
          area.value = combined;
          area.dispatchEvent(new Event('input', { bubbles: true }));
          area.dispatchEvent(new Event('change', { bubbles: true }));
          show(t('instructions.file.added', { name: file.name }), false);
          area.focus();
        } catch {
          show(t('instructions.file.unreadable'), true);
        } finally {
          add.disabled = false;
        }
      })();
    });
  }

  private input(value: string, placeholder: string, type = 'text'): HTMLInputElement {
    const i = h('input', 'setup-input');
    i.type = type;
    i.value = value;
    i.placeholder = placeholder;
    i.spellcheck = false;
    return i;
  }

  private choice(name: string, checked: boolean, title: string, hint: string, onPick: () => void, danger = false): HTMLLabelElement {
    const row = h('label', `setup-choice${checked ? ' checked' : ''}${danger ? ' danger' : ''}`);
    const radio = h('input');
    radio.type = 'radio';
    radio.name = name;
    radio.checked = checked;
    radio.addEventListener('change', () => radio.checked && onPick());
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', title));
    if (hint) text.append(h('span', 'setup-choice-hint', hint));
    row.append(radio, text);
    return row;
  }

  private link(label: string, url: string): HTMLButtonElement {
    const a = h('button', 'setup-link', label);
    a.addEventListener('click', () => this.hub.openExternal(url));
    return a;
  }

  private flash(text: string, tone: 'ok' | 'error', detail = ''): void {
    this.note = { text, tone, detail };
  }

  private async run<T>(task: () => Promise<T>): Promise<T> {
    this.busy = true;
    this.render();
    try {
      return await task();
    } finally {
      this.busy = false;
    }
  }

  /** `field`: the one the hub refused, named as its screen names it. */
  private invalidText(field: string): string {
    const key = FIELD_NAMES[field];
    return key ? t('setup.invalid.field', { field: t(key) }) : t('setup.invalid');
  }

  /**
   * A value the field cannot take: said under it, and the previous one comes back. A click that leaves the section or
   * closes the dialog is what commits the field: it finds the words in `refused`, else they would go unseen.
   */
  private refuseValue(field: HTMLElement, input: HTMLInputElement, text: string): void {
    this.acceptValue(field, input);
    field.classList.add('invalid');
    input.setAttribute('aria-invalid', 'true');
    const note = h('div', 'setup-refused', text);
    note.setAttribute('role', 'alert');
    field.append(note);
    this.refused = `${input.getAttribute('aria-label')} : ${text}`;
  }

  private acceptValue(field: HTMLElement, input: HTMLInputElement): void {
    field.classList.remove('invalid');
    input.removeAttribute('aria-invalid');
    field.querySelector('.setup-refused')?.remove();
    this.refused = '';
  }

  private async save(patch: SettingsPatch): Promise<void> {
    const r = await this.run(() => this.hub.saveSettings(patch));
    this.view = r;
    // The composers show or hide their microphone button, or say the capture's new keys; the window its December decoration.
    if (patch.dictation || patch.seasonDecor !== undefined || patch.autonomy !== undefined || patch.captureShortcut !== undefined || patch.usageStats !== undefined) window.dispatchEvent(new Event('hub-settings'));
    const lost = this.refused ? ({ text: this.refused, tone: 'error' } as const) : null;
    this.refused = '';
    this.note = r.ok ? lost : { text: this.invalidText(r.error), tone: 'error', invalid: true };
    this.render();
  }

  /** Error codes of the main process, explained; anything else (a git message) is shown as is. */
  private errorText(code: string, context: 'key' | 'github' | 'pat' = 'github'): string {
    const known: Record<string, Key> = {
      format: 'setup.err.format',
      unauthorized: context === 'key' ? 'setup.err.invalidKey' : context === 'pat' ? 'setup.err.patRefused' : 'setup.err.githubToken',
      forbidden: context === 'key' ? 'setup.err.invalidKey' : 'setup.err.forbidden',
      'rate-limited': 'setup.err.rateLimited',
      network: 'setup.err.network',
      'no-keychain': 'setup.err.keychain',
      'no-client-id': 'setup.err.clientId',
      client_id: 'setup.err.badClientId',
      device_flow_disabled: 'setup.err.deviceFlowDisabled',
      'gh-signed-out': 'setup.err.gh',
      'clone-denied': 'setup.err.cloneDenied',
      'not-connected': 'setup.repos.connect',
      expired: 'setup.err.expired',
      access_denied: 'setup.err.denied',
      cancelled: 'setup.err.cancelled',
    };
    if (known[code]) return t(known[code]);
    if (/^http-\d+$/.test(code)) return t('setup.err.http');
    // A code nobody explained (an API's error name) or a raw message (git's own) is never shown as is.
    return t('setup.err.unexpected');
  }

  /** What an error's "Details" fold holds: the raw words or the HTTP status behind the sentence, if any. */
  private rawOf(code: string): string {
    if (/^http-\d+$/.test(code)) return `HTTP ${code.slice(5)}`;
    return code && !/^[\w.-]+$/.test(code) ? code : '';
  }

  // ---------- sections ----------

  private general(el: HTMLElement, v: SettingsView): void {
    if (this.mode === 'onboarding') this.head(el, t('setup.welcome'), t('setup.welcome.lead'));
    else this.head(el, t('setup.nav.general'), t('setup.general.lead'));
    const f = this.field(t('setup.language'), this.mode === 'onboarding' ? undefined : t('setup.language.hint'));
    const seg = h('div', 'segmented setup-seg');
    for (const lang of LANGS) {
      const b = h('button', lang === v.settings.language ? 'seg active' : 'seg', LANG_NAMES[lang]);
      b.addEventListener('click', () => {
        if (lang === v.settings.language) return;
        void this.save({ language: lang });
      });
      seg.append(b);
    }
    f.append(seg);
    el.append(f);
    if (this.mode !== 'onboarding') el.append(this.stepsField(v.settings.showSteps), this.backgroundField(v.settings.background), this.seasonField(v.settings.seasonDecor), this.awakeField(v.settings.keepAwake), this.captureSetting.field());
    if (this.mode !== 'onboarding') this.alertsBlock(el, v.settings.alerts);
    if (this.mode === 'onboarding') {
      const list = h('ul', 'setup-list');
      for (const key of ['setup.welcome.p1', 'setup.welcome.p2'] as const) list.append(h('li', '', t(key)));
      el.append(list, h('p', 'setup-fine', t('setup.welcome.later')));
    }
  }

  /** The agents' steps in the conversations: on by default, applied at once (it comes back with the hub's state). */
  private stepsField(on: boolean): HTMLElement {
    return this.switchField(on, t('setup.steps'), t('setup.steps.hint'), (showSteps) => this.save({ showSteps }));
  }

  /** December's snow and snowman: on by default, nothing the other months whatever the switch says. */
  private seasonField(on: boolean): HTMLElement {
    return this.switchField(on, t('setup.season'), t('setup.season.hint'), (seasonDecor) => this.save({ seasonDecor }));
  }

  /** The screens and the computer stay on while the app is open: off by default, applied at once. */
  private awakeField(on: boolean): HTMLElement {
    return this.switchField(on, t('setup.keepAwake'), t('setup.keepAwake.hint'), (keepAwake) => this.save({ keepAwake }));
  }

  private switchField(on: boolean, title: string, hint: string, save: (on: boolean) => Promise<unknown>): HTMLElement {
    const f = h('div', 'setup-field');
    const label = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = on;
    box.addEventListener('change', () => void save(box.checked));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', title), h('span', 'setup-choice-hint', hint));
    label.append(box, text);
    f.append(label);
    return f;
  }

  /** Sounds and system notifications: off by default; once on, one switch each. */
  private alertsBlock(el: HTMLElement, a: AlertSettings): void {
    const group = this.field(t('setup.alerts'), t('setup.alerts.hint'));
    const keys = [
      ['enabled', 'setup.alerts.enabled'],
      ['permissionSound', 'setup.alerts.permissionSound'],
      ['answerSound', 'setup.alerts.answerSound'],
      ['notifications', 'setup.alerts.notifications'],
    ] as const;
    for (const [key, label] of keys) {
      // The three choices only matter once the feature is on; save() redraws the section.
      if (key !== 'enabled' && !a.enabled) continue;
      const toggle = h('label', 'setup-toggle');
      const box = h('input');
      box.type = 'checkbox';
      box.checked = a[key];
      box.addEventListener('change', () => void this.save({ alerts: { [key]: box.checked } }));
      const text = h('span', 'setup-choice-text');
      text.append(h('span', 'setup-choice-title', t(label)));
      toggle.append(box, text);
      group.append(toggle);
    }
    el.append(group);
  }

  /**
   * The window's colour: a swatch opening the system's colour picker and a hex field, both previewing as the user
   * picks; saved when the picker closes or the field is left. An invalid hex is ignored and the field shows the saved one.
   */
  private backgroundField(saved: string): HTMLDivElement {
    const f = this.field(t('setup.background'));
    const row = h('div', 'setup-row setup-bg');
    const current = () => saved || getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    const swatch = h('input', 'setup-swatch');
    swatch.type = 'color';
    swatch.value = parseHex(current()) ?? '#000000';
    swatch.setAttribute('aria-label', t('setup.background'));
    const hex = this.input(saved, current());
    hex.maxLength = 7;
    hex.setAttribute('aria-label', t('setup.background.hex'));
    const keep = (value: string) => {
      if (value === saved) return;
      void this.save({ background: value }).then(() => applyBackground(this.view?.settings.background ?? ''));
    };
    swatch.addEventListener('input', () => {
      applyBackground(swatch.value);
      hex.value = swatch.value;
    });
    swatch.addEventListener('change', () => keep(swatch.value));
    hex.addEventListener('input', () => {
      const value = parseHex(hex.value);
      if (!value) return;
      applyBackground(value);
      swatch.value = value;
    });
    hex.addEventListener('change', () => {
      const value = parseHex(hex.value);
      if (value || hex.value.trim() === '') {
        this.acceptValue(f, hex);
        return keep(value ?? '');
      }
      this.refuseValue(f, hex, t('setup.refused.colour'));
      hex.value = saved;
      swatch.value = parseHex(current()) ?? '#000000';
      applyBackground(saved);
    });
    hex.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') hex.blur();
    });
    const reset = this.button(t('setup.background.reset'), 'btn ghost small', () => {
      applyBackground('');
      keep('');
    }, !saved);
    row.append(swatch, hex, reset);
    f.append(row);
    return f;
  }

  /**
   * While the user signs in to GitHub in a terminal window, the step checks again every few seconds and redraws only
   * when the answer changes; it stops on success, on leaving the step, or after a quarter of an hour.
   */
  private watch(): void {
    window.clearTimeout(this.watchTimer);
    this.watchTimer = window.setTimeout(() => void this.watchOnce(), 4000);
  }

  private async watchOnce(): Promise<void> {
    if (!this.ghWait || Date.now() > this.ghWait || this.root.hidden || this.section !== 'github') {
      if (this.ghWait) {
        this.ghWait = 0;
        if (!this.root.hidden) this.render();
      }
      return;
    }
    const gh = await this.hub.ghStatus();
    if (!this.ghWait || this.section !== 'github') return;
    const changed = JSON.stringify(gh) !== JSON.stringify(this.gh);
    this.gh = gh;
    if (gh.login) {
      this.ghWait = 0;
      return this.githubResult(this.hub.githubUseGh());
    }
    if (changed) this.render();
    this.watch();
  }

  private github(el: HTMLElement, v: SettingsView): void {
    const g = v.settings.github;
    this.head(el, t('setup.github.title'), t('setup.github.lead'));
    if (this.gh === null && !this.ghChecking) void this.checkGh();

    if (g.source !== 'none' && this.githubHealth === null) {
      this.githubHealth = '';
      void this.hub.githubCheck().then((r) => {
        this.githubHealth = r.ok ? 'ok' : r.error;
        this.render();
      });
    }
    const broken = g.source !== 'none' && this.githubHealth !== '' && this.githubHealth !== 'ok' && this.githubHealth !== null;
    const status = h('div', `setup-status ${g.source === 'none' ? '' : broken ? 'warn' : 'ok'}`);
    if (g.source === 'none') {
      status.append(h('b', '', t('setup.github.none')));
    } else {
      status.append(
        icon(broken ? ICONS.shield : ICONS.check),
        h('b', '', broken ? t('setup.github.signedOut', { login: g.login }) : t('setup.github.connected', { login: g.login })),
        h('span', 'setup-status-detail', t(`setup.github.via.${g.source}` as Key)),
      );
      status.append(this.button(t('setup.github.disconnect'), 'btn ghost small', () => void this.disconnect()));
      // The heading already says the sign-in stopped working: this line says why.
      if (broken) status.append(h('span', 'setup-status-problem', this.errorText(this.githubHealth ?? '')));
    }
    el.append(status);

    if (this.device) {
      const box = h('div', 'setup-device');
      box.append(h('div', 'setup-hint', t('setup.github.enterCode')));
      const code = h('div', 'setup-code');
      code.append(h('span', '', this.device.userCode), copyButton(() => this.device?.userCode ?? ''));
      const url = this.device.verificationUri;
      box.append(code, h('div', 'setup-row'));
      (box.lastChild as HTMLElement).append(
        this.button(t('setup.github.openGithub'), 'btn primary', () => this.hub.openExternal(url)),
        this.button(t('setup.cancel'), 'btn ghost', () => {
          this.hub.githubCancel();
          this.device = null;
          this.render();
        }),
      );
      box.append(h('div', 'setup-wait', t('setup.github.waiting')));
      el.append(box);
      return;
    }

    const clientId = g.clientId || (v.defaultClientId ? 'default' : '');
    const options = h('div', 'setup-options');
    // A working sign-in keeps the other ways folded away.
    const healthy = g.source !== 'none' && !broken;
    const other = h('details', 'setup-advanced');
    other.append(h('summary', '', t('setup.github.other')));
    // The best way first: GitHub sign-in when this build has a Client ID, then the GitHub CLI when it is installed
    // (no token to copy), then a token. Without a Client ID, the device flow waits under Advanced.
    if (clientId) {
      const device = h('div', 'setup-option');
      device.append(h('div', 'setup-choice-title', t('setup.github.device')), h('div', 'setup-choice-hint', t('setup.github.device.hint')));
      device.append(this.button(t('setup.github.signIn'), 'btn primary', () => void this.startDevice(), !v.secureStorage));
      options.append(device);
    }
    const gh = this.ghOption();
    const pat = h('div', 'setup-option');
    pat.append(h('div', 'setup-choice-title', t('setup.github.token')), h('div', 'setup-choice-hint', t('setup.github.token.hint')));
    const tokenInput = this.input('', 'github_pat_… / ghp_…', 'password');
    tokenInput.setAttribute('aria-label', t('setup.github.token'));
    const row = h('div', 'setup-row');
    row.append(tokenInput, this.button(t('setup.verifySave'), 'btn', () => void this.githubResult(this.hub.githubUseToken(tokenInput.value.trim()), 'pat'), !v.secureStorage));
    pat.append(row, this.link(t('setup.github.token.create'), NEW_TOKEN));
    options.append(...(this.gh && !this.gh.installed ? [pat, gh] : [gh, pat]));
    if (healthy) {
      other.append(options);
      el.append(other);
    } else {
      el.append(options);
    }

    const share = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = g.shareWithSessions;
    box.addEventListener('change', () => void this.save({ github: { shareWithSessions: box.checked } }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.github.share')), h('span', 'setup-choice-hint', t('setup.github.share.hint')));
    share.append(box, text);
    el.append(share);

    // The OAuth App's Client ID, under Advanced: one-click GitHub sign-in once it is set.
    const adv = h('details', 'setup-advanced');
    adv.append(h('summary', '', t('setup.github.advanced')));
    if (!clientId) adv.append(h('p', 'setup-hint', t('setup.github.device.needsId')));
    adv.append(this.clientIdField(g.clientId, v.defaultClientId));
    el.append(adv);
  }

  /** The GitHub CLI's option: use it when signed in, sign in through it when installed, else where to get it. */
  private ghOption(): HTMLElement {
    const gh = this.gh;
    const box = h('div', 'setup-option');
    const hint = !gh
      ? t('setup.github.gh.checking')
      : gh.login
        ? t('setup.github.gh.found', { login: gh.login })
        : gh.installed
          ? t('setup.github.gh.signedOut')
          : t('setup.github.gh.missing');
    box.append(h('div', 'setup-choice-title', t('setup.github.gh')), h('div', 'setup-choice-hint', hint));
    const row = h('div', 'setup-row');
    if (gh?.login) row.append(this.button(t('setup.github.useGh'), 'btn primary', () => void this.githubResult(this.hub.githubUseGh())));
    else if (gh?.installed) row.append(this.button(t('setup.github.gh.signIn'), 'btn primary', () => void this.ghTerminal()));
    else if (gh) row.append(this.link(t('setup.github.gh.install'), 'https://cli.github.com'));
    if (gh && !gh.login) row.append(this.button(t('setup.check'), 'btn ghost small', () => void this.checkGh()));
    box.append(row);
    if (this.ghWait) box.append(h('div', 'setup-wait', t('setup.github.gh.waiting')));
    if (this.noTerminal) box.append(h('div', 'setup-hint', t('setup.github.noTerminal')));
    return box;
  }

  private async checkGh(): Promise<void> {
    this.ghChecking = true;
    try {
      this.gh = await this.hub.ghStatus();
    } finally {
      this.ghChecking = false;
    }
    if (this.section === 'github' && !this.root.hidden) this.render();
  }

  private async ghTerminal(): Promise<void> {
    const opened = await this.run(() => this.hub.githubTerminal());
    this.noTerminal = !opened;
    this.note = null;
    this.ghWait = opened ? Date.now() + WAIT_MS : 0;
    this.render();
    if (opened) this.watch();
  }

  /** The OAuth App's Client ID, saved when the field is left. */
  private clientIdField(value: string, hasDefault: boolean): HTMLElement {
    const f = this.field(t('setup.github.clientId'), t('setup.github.clientId.hint'));
    const input = this.input(this.pending.github?.clientId ?? value, hasDefault ? t('setup.github.clientId.default') : 'Ov23li…');
    input.addEventListener('input', () => this.stage({ github: { clientId: input.value.trim() } }));
    input.addEventListener('change', () => void this.flush(true));
    f.append(input, this.link(t('setup.github.clientId.how'), 'https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app'));
    return f;
  }

  private async startDevice(): Promise<void> {
    const r = await this.run(() => this.hub.githubDeviceStart());
    if (!r.ok) {
      this.flash(this.errorText(r.error), 'error', this.rawOf(r.error));
      this.render();
      return;
    }
    const flow = (this.device = r);
    this.note = null;
    this.render();
    this.hub.openExternal(r.verificationUri);
    const done = await this.hub.githubDeviceWait();
    if (this.device !== flow) return; // Cancelled, or replaced by a newer sign-in, meanwhile.
    this.device = null;
    this.view = done;
    this.ghRepos = null;
    this.githubHealth = null;
    this.flash(done.ok ? t('setup.github.ok', { login: done.settings.github.login }) : this.errorText(done.error), done.ok ? 'ok' : 'error', done.ok ? '' : this.rawOf(done.error));
    this.render();
  }

  private async githubResult(task: Promise<SettingsView & { ok: boolean; error: string }>, context: 'github' | 'pat' = 'github'): Promise<void> {
    const r = await this.run(() => task);
    this.view = r;
    this.ghRepos = null;
    this.githubHealth = null;
    this.flash(r.ok ? t('setup.github.ok', { login: r.settings.github.login }) : this.errorText(r.error, context), r.ok ? 'ok' : 'error', r.ok ? '' : this.rawOf(r.error));
    this.render();
  }

  private async disconnect(): Promise<void> {
    this.view = await this.run(() => this.hub.githubDisconnect());
    this.ghRepos = null;
    this.githubHealth = null;
    this.flash(t('setup.github.disconnected'), 'ok');
    this.render();
  }

  private workspace(el: HTMLElement, s: HubSettings): void {
    const first = this.mode === 'onboarding';
    this.head(el, t('setup.workspace.title'), t(first ? 'setup.workspace.lead.first' : 'setup.workspace.lead'));
    const alone = first && s.workspaces.length < 2;
    const f = this.field(t('setup.workspace.folders'), alone ? undefined : t('setup.workspace.folders.hint'));
    const list = h('div', 'setup-folders');
    const names = folderNames(s.workspaces);
    s.workspaces.forEach((dir, i) => {
      const row = h('div', 'setup-folder');
      const name = h('span', 'setup-folder-path', names[i]);
      name.title = dir;
      row.append(name);
      if (i === 0) {
        if (!alone) row.append(h('span', 'setup-pill', t('setup.workspace.masterHere')));
      } else row.append(this.button(t('setup.workspace.makeFirst'), 'btn ghost small', () => void this.setFolders([dir, ...s.workspaces.filter((d) => d !== dir)])));
      if (s.workspaces.length > 1) {
        const remove = h('button', 'icon-btn');
        remove.title = t('setup.remove');
        remove.append(icon(ICONS.remove));
        remove.addEventListener('click', () => void this.setFolders(s.workspaces.filter((d) => d !== dir)));
        row.append(remove);
      }
      list.append(row);
    });
    f.append(
      list,
      this.button(t('setup.workspace.add'), 'btn', async () => {
        const dir = await this.hub.pickFolder();
        if (dir && !s.workspaces.includes(dir)) void this.setFolders([...s.workspaces, dir]);
      }),
    );
    el.append(f);
    el.append(first ? h('p', 'setup-fine', t('setup.workspace.later')) : this.allFoldersField(s));
  }

  /** Every folder open to the master, without the question it otherwise puts to the user for a folder outside these. */
  private allFoldersField(s: HubSettings): HTMLElement {
    const f = h('div', 'setup-field');
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = s.allowAllFolders;
    box.addEventListener('change', () => void this.save({ allowAllFolders: box.checked }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.workspace.allFolders')), h('span', 'setup-choice-hint', t('setup.workspace.allFolders.hint')));
    on.append(box, text);
    f.append(on);
    return f;
  }

  private async setFolders(workspaces: string[]): Promise<void> {
    await this.save({ workspaces });
    this.found = null;
    this.render();
  }

  /** Local repos of the working folders and repos of the GitHub account, one row per repo; nothing is picked for the user. */
  private repos(el: HTMLElement, v: SettingsView): void {
    const s = v.settings;
    const connected = s.github.source !== 'none';
    this.head(el, t('setup.repos.title'), t('setup.repos.lead', { max: MAIN_REPOS_MAX }));
    if (this.found === null) {
      this.found = [];
      void this.hub.scanRepos(s.workspaces).then((repos) => {
        this.found = repos;
        this.scanned = true;
        this.render();
      });
    }
    if (connected && this.ghRepos === null) {
      this.ghRepos = [];
      void this.hub.githubRepos().then((r) => {
        this.ghRepos = r.repos;
        if (!r.ok) this.flash(this.errorText(r.error), 'error', this.rawOf(r.error));
        this.render();
      });
    }

    const slugOf = (remote: string) => /^github\.com\/(.+\/.+)$/i.exec(remote)?.[1].toLowerCase() ?? '';
    // A remote on a server ("gitlab.com/team/app", "gitserver/team/app"), never a folder of this computer.
    const remoteName = (remote: string) => slugOf(remote) || (/^([a-z]:[\\/]|[\\/~]|\.{1,2}[\\/]|file:)|\\/i.test(remote) ? '' : remote);
    const pinned = new Set(s.mainRepos);
    const local = new Map<string, Row>();
    // Pinned repos stay listed even when they sit outside the working folders.
    for (const p of s.mainRepos) local.set(p, { name: folderName(p), path: p, slug: '', detail: this.scanned ? t('setup.repos.outside') : '', private: false, pushedAt: 0 });
    for (const r of this.found ?? []) local.set(r.path, { name: r.name, path: r.path, slug: slugOf(r.remote), detail: remoteName(r.remote) || t('setup.repos.localOnly'), private: false, pushedAt: 0 });
    const bySlug = new Map([...local.values()].filter((r) => r.slug).map((r) => [r.slug, r]));
    const remoteOnly: Row[] = [];
    for (const g of this.ghRepos ?? []) {
      const mine = bySlug.get(g.slug.toLowerCase());
      if (mine) Object.assign(mine, { private: g.private, pushedAt: g.pushedAt, detail: g.slug });
      else remoteOnly.push({ name: g.slug.split('/')[1], path: '', slug: g.slug, detail: g.description || g.slug, private: g.private, pushedAt: g.pushedAt });
    }
    const rows = [
      ...[...local.values()].sort((a, b) => Number(pinned.has(b.path)) - Number(pinned.has(a.path)) || b.pushedAt - a.pushedAt),
      ...remoteOnly.sort((a, b) => b.pushedAt - a.pushedAt),
    ];

    const bar = h('div', 'setup-row setup-repos-bar');
    const search = this.input(this.repoFilter, t('setup.repos.search'));
    search.setAttribute('aria-label', t('setup.repos.search'));
    search.dataset.autofocus = '';
    const count = h('span', 'setup-hint', t('setup.repos.count', { n: pinned.size, max: MAIN_REPOS_MAX }));
    bar.append(search, count);
    el.append(bar);

    const box = h('div', 'setup-repos');
    const fill = () => {
      const q = this.repoFilter.trim().toLowerCase();
      const shown = rows.filter((r) => !q || `${r.name} ${r.slug} ${r.path}`.toLowerCase().includes(q)).slice(0, 200);
      box.replaceChildren(...shown.map((r) => this.repoRow(r, pinned, s)));
      if (shown.length === 0) box.append(h('div', 'setup-hint', this.scanned || connected ? t('setup.repos.none') : t('setup.workspace.scanning')));
    };
    search.addEventListener('input', () => {
      this.repoFilter = search.value;
      fill();
    });
    fill();
    el.append(box);
    el.append(h('p', 'setup-fine', connected ? t('setup.repos.cloneInto', { dir: folderName(s.workspaces[0] ?? '') }) : t('setup.repos.connect')));
  }

  private repoRow(r: Row, pinned: Set<string>, s: HubSettings): HTMLElement {
    const row = h('label', 'setup-repo');
    row.title = r.path || r.slug;
    const text = h('span', 'setup-repo-text');
    const title = h('span', 'setup-repo-title');
    title.append(h('b', '', r.name));
    if (r.private) title.append(h('span', 'setup-tag', t('setup.repos.private')));
    text.append(title, h('span', '', r.detail));
    if (r.path) {
      const check = h('input');
      check.type = 'checkbox';
      check.checked = pinned.has(r.path);
      check.disabled = this.busy || (!check.checked && pinned.size >= MAIN_REPOS_MAX);
      check.addEventListener('change', () => {
        const next = check.checked ? [...s.mainRepos, r.path] : s.mainRepos.filter((p) => p !== r.path);
        void this.save({ mainRepos: next });
      });
      row.append(check, text);
    } else {
      row.classList.add('remote');
      const cloning = this.cloning === r.slug;
      const clone = this.button(cloning ? t('setup.repos.cloning') : t('setup.repos.clone'), 'btn ghost small', () => void this.clone(r.slug), cloning || pinned.size >= MAIN_REPOS_MAX);
      row.append(h('span', 'setup-repo-cloud', '↓'), text, clone);
    }
    return row;
  }

  private async clone(slug: string): Promise<void> {
    const root = this.view?.settings.workspaces[0];
    if (!root) return;
    this.cloning = slug;
    const r = await this.run(() => this.hub.cloneRepo(slug, root));
    this.cloning = '';
    this.view = r;
    // The clone goes to <working folder>/<repo name>: the message names that folder.
    const folder = slug.split('/')[1];
    const failure = r.error === 'exists' ? t('setup.err.exists', { folder }) : r.error === 'exists-other' ? t('setup.err.existsOther', { folder }) : this.errorText(r.error);
    this.flash(r.ok ? t('setup.repos.cloned', { slug }) : failure, r.ok ? 'ok' : 'error', r.ok ? '' : this.rawOf(r.error));
    this.found = null;
    this.render();
  }

  private sessions(el: HTMLElement, s: HubSettings): void {
    this.head(el, t('setup.sessions.title'), t('setup.sessions.lead'));
    const modes = this.field(t('setup.sessions.mode'), t('setup.nextStart'));
    const choices = h('div', 'setup-choices');
    for (const mode of HUB_MODES) {
      const key = mode || 'inherit';
      const danger = mode === 'bypassPermissions';
      const picked = this.confirmBypass ? danger : s.permissionMode === mode;
      choices.append(
        this.choice('mode', picked, t(`setup.mode.${key}` as Key), t(`setup.mode.${key}.hint` as Key), () => {
          this.confirmBypass = danger;
          if (danger) this.render();
          else void this.save({ permissionMode: mode });
        }, danger),
      );
      if (danger && this.confirmBypass && s.permissionMode !== mode) choices.append(this.bypassConfirm());
    }
    modes.append(choices);
    el.append(modes);

    el.append(
      this.defaultField(t('setup.sessions.master'), t('setup.accounts.master.hint'), s.masterAccount, s.master, (account, v) => void this.save({ masterAccount: account, master: v })),
      this.defaultField(t('setup.sessions.worker'), t('setup.accounts.workers.hint'), s.workerAccount, s.worker, (account, v) => void this.save({ workerAccount: account, worker: v }), t('setup.sessions.workerEffort', { effort: effortLabel(capEffort(WORKER_EFFORT, s.workerMaxEffort)).toLowerCase() })),
    );
    el.append(this.autoChoice(s), this.masterRemoteField(s), this.autonomyField(s), this.lifecycleField(s));

    const f = this.field(t('setup.sessions.instructions'), t('setup.sessions.instructions.hint'));
    const area = h('textarea', 'setup-textarea');
    area.value = this.pending.masterInstructions ?? s.masterInstructions;
    area.rows = 7;
    area.maxLength = 20_000;
    area.setAttribute('aria-label', t('setup.sessions.instructions'));
    area.placeholder = t('setup.sessions.instructions.placeholder');
    area.spellcheck = false;
    area.addEventListener('input', () => this.stage({ masterInstructions: area.value }));
    area.addEventListener('change', () => void this.flush(false));
    f.append(area);
    this.instructionFile(f, area);
    el.append(f, this.clientDataField(s), this.workersNotionField(s), this.webSearchField(s), this.chromeField(s), ...(/linux/i.test(navigator.platform) ? [this.coreFilesField(s)] : []));
  }

  /** When idle workers sleep or close, and how long a paused conversation's prompt cache is kept warm. */
  private lifecycleField(s: HubSettings): HTMLElement {
    const life = s.lifecycle;
    const wrap = h('div', 'setup-lifecycle');
    const grid = h('div', 'setup-grid');
    const num = (id: string, value: number, range: { min: number; max: number }, patch: (n: number) => LifecycleSettings, refused: Key = 'setup.refused.range') => {
      const label = t(`setup.life.${id}` as Key);
      const f = this.field(label, t(`setup.life.${id}.hint` as Key, range));
      const input = h('input', 'setup-input setup-num');
      input.type = 'number';
      input.id = `life-${id}`;
      input.min = String(range.min);
      input.max = String(range.max);
      input.step = '1';
      input.value = String(value);
      input.disabled = this.busy;
      input.setAttribute('aria-label', label);
      input.addEventListener('change', () => {
        const n = Number(input.value);
        if (input.value.trim() === '' || !inRange(n, range)) {
          input.value = String(value);
          return this.refuseValue(f, input, t(refused, range));
        }
        this.acceptValue(f, input);
        if (n !== value) void this.save({ lifecycle: patch(n) });
      });
      f.append(input);
      return f;
    };
    const pings = (role: keyof LifecycleSettings['keepAlive']) =>
      num(`pings.${role}`, life.keepAlive[role], LIFECYCLE_LIMITS.pings, (n) => ({ ...life, keepAlive: { ...life.keepAlive, [role]: n } }));
    grid.append(
      num('sleep', life.sleepMin, LIFECYCLE_LIMITS.sleepMin, (n) => ({ ...life, sleepMin: n }), 'setup.refused.minutes'),
      num('close', life.closeMin, LIFECYCLE_LIMITS.closeMin, (n) => ({ ...life, closeMin: n }), 'setup.refused.minutes'),
      num('stale', life.staleHours, LIFECYCLE_LIMITS.staleHours, (n) => ({ ...life, staleHours: n }), 'setup.refused.hours'),
      pings('master'),
      pings('worker'),
      pings('post'),
    );
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.id = 'life-masterRecent';
    box.checked = life.masterKeepAliveRecent;
    box.addEventListener('change', () => void this.save({ lifecycle: { ...life, masterKeepAliveRecent: box.checked } }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.life.masterRecent')), h('span', 'setup-choice-hint', t('setup.life.masterRecent.hint')));
    on.append(box, text);
    wrap.append(grid, on);
    return wrap;
  }

  /** Claude in Chrome for the Claude sessions: on by default, they then drive the user's own browser and its sign-ins. */
  private chromeField(s: HubSettings): HTMLElement {
    const f = h('div', 'setup-field');
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = s.claudeInChrome;
    box.addEventListener('change', () => void this.save({ claudeInChrome: box.checked }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.sessions.chrome')), h('span', 'setup-choice-hint', t('setup.sessions.chrome.hint')));
    on.append(box, text);
    f.append(on);
    return f;
  }

  /** How many searches a mission may run with the hub's web_search (providers that run none), or none at all. */
  private webSearchField(s: HubSettings): HTMLElement {
    const f = this.field(t('setup.sessions.webSearch'), t('setup.sessions.webSearch.hint'));
    const select = h('select', 'setup-select');
    select.id = 'sessions-web-search';
    select.setAttribute('aria-label', t('setup.sessions.webSearch'));
    // A value written by hand in the settings file stays offered.
    for (const n of [...new Set([0, 10, 25, 50, 100, s.webSearchLimit])].sort((a, b) => a - b)) {
      select.append(new Option(n === 0 ? t('setup.sessions.webSearch.off') : t('setup.sessions.webSearch.n', { n }), String(n)));
    }
    select.value = String(s.webSearchLimit);
    select.disabled = this.busy;
    select.addEventListener('change', () => void this.save({ webSearchLimit: Number(select.value) }));
    f.append(select);
    return f;
  }

  /** Notion for the workers too: off by default, the connector's tools then weigh on the master's turns alone. */
  private workersNotionField(s: HubSettings): HTMLElement {
    const f = h('div', 'setup-field');
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = s.workersNotion;
    box.addEventListener('change', () => void this.save({ workersNotion: box.checked }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.sessions.workersNotion')), h('span', 'setup-choice-hint', t('setup.sessions.workersNotion.hint')));
    on.append(box, text);
    f.append(on);
    return f;
  }

  /** The files a crash leaves, to study it: off by default for the workers' programs, whose tests may crash all night. */
  private coreFilesField(s: HubSettings): HTMLElement {
    const f = h('div', 'setup-field');
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.id = 'worker-core-files';
    box.checked = s.workerCoreFiles;
    box.addEventListener('change', () => void this.save({ workerCoreFiles: box.checked }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.sessions.coreFiles')), h('span', 'setup-choice-hint', t('setup.sessions.coreFiles.hint')));
    on.append(box, text);
    f.append(on);
    return f;
  }

  /** Autonomy check rounds: the switch, the interval in minutes and the text the master receives. */
  private autonomyField(s: HubSettings): HTMLElement {
    const wrap = h('div', 'setup-autonomy');
    const current = () => this.pending.autonomy ?? s.autonomy;
    // A prompt typed and not yet flushed is saved along with the switch or the interval, never lost nor sent twice.
    const withPending = (patch: Partial<HubSettings['autonomy']>) => {
      const autonomy = { ...current(), ...patch };
      delete this.pending.autonomy;
      return autonomy;
    };
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = s.autonomy.enabled;
    box.addEventListener('change', () => void this.save({ autonomy: withPending({ enabled: box.checked }) }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.autonomy')), h('span', 'setup-choice-hint', t('setup.autonomy.hint')));
    on.append(box, text);
    wrap.append(on);

    const grid = h('div', 'setup-grid');
    const minutesField = this.field(t('setup.autonomy.minutes'), t('setup.autonomy.minutes.hint'));
    const minutes = h('input', 'setup-input');
    minutes.type = 'number';
    minutes.min = String(AUTONOMY_MINUTES_LIMITS.min);
    minutes.max = String(AUTONOMY_MINUTES_LIMITS.max);
    minutes.step = '1';
    minutes.value = String(s.autonomy.minutes);
    minutes.setAttribute('aria-label', t('setup.autonomy.minutes'));
    const commitMinutes = () => {
      const n = Number(minutes.value);
      if (!isAutonomyMinutes(n)) {
        minutes.value = String(s.autonomy.minutes);
        return this.refuseValue(minutesField, minutes, t('setup.refused.minutes', AUTONOMY_MINUTES_LIMITS));
      }
      this.acceptValue(minutesField, minutes);
      if (n !== s.autonomy.minutes) void this.save({ autonomy: withPending({ minutes: n }) });
    };
    minutes.addEventListener('change', commitMinutes);
    minutesField.append(minutes);
    grid.append(minutesField);
    wrap.append(grid);

    const promptField = this.field(t('setup.autonomy.prompt'), t('setup.autonomy.prompt.hint'));
    const area = h('textarea', 'setup-textarea');
    area.value = s.autonomy.prompt;
    area.rows = 4;
    area.maxLength = AUTONOMY_PROMPT_MAX;
    area.setAttribute('aria-label', t('setup.autonomy.prompt'));
    area.spellcheck = false;
    area.addEventListener('input', () => this.stage({ autonomy: withPending({ prompt: area.value }) }));
    area.addEventListener('change', () => void this.flush(false));
    promptField.append(area);
    wrap.append(promptField);
    return wrap;
  }

  /**
   * The master's Remote Control, turned on again at each start of its process. Its account must be a claude.ai or a
   * ChatGPT one: otherwise the switch is greyed and says why, rather than failing at each start without a word. On
   * ChatGPT, what it opens to the phone is agreed to first.
   */
  private masterRemoteField(s: HubSettings): HTMLElement {
    const kind = s.accounts.find((a) => a.id === firstAccount(s.accounts, s.masterAccount))?.kind ?? 'default';
    const app = remoteAppOf(kind, s.provider, true);
    const phone = app === 'chatgpt';
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = phone ? remoteKept(s, app) : s.masterRemote;
    box.disabled = !app;
    box.addEventListener('change', () => {
      if (!phone) return void this.save({ masterRemote: box.checked });
      if (!box.checked && !this.confirmPhone) return void this.save({ masterRemote: false, masterRemoteChatgpt: false });
      this.confirmPhone = !this.confirmPhone;
      this.render();
    });
    const text = h('span', 'setup-choice-text');
    const hint = phone ? 'setup.sessions.masterRemote.hint.chatgpt' : app ? 'setup.sessions.masterRemote.hint' : 'setup.sessions.masterRemote.unavailable';
    text.append(h('span', 'setup-choice-title', t(phone ? 'setup.sessions.masterRemote.chatgpt' : 'setup.sessions.masterRemote')), h('span', 'setup-choice-hint', t(hint)));
    on.append(box, text);
    if (!phone || !this.confirmPhone || box.checked) return on;
    const wrap = h('div', 'setup-field');
    wrap.append(on, this.phoneConfirm());
    return wrap;
  }

  /** What a phone paired through ChatGPT reaches, said before it can. */
  private phoneConfirm(): HTMLElement {
    const box = h('div', 'setup-confirm');
    const row = h('div', 'setup-row');
    const cancel = this.button(t('setup.cancel'), 'btn ghost', () => {
      this.confirmPhone = false;
      this.render();
    });
    // The question comes into sight, under the keyboard, on the answer that changes nothing.
    cancel.dataset.autofocus = '';
    row.append(
      this.button(t('setup.sessions.masterRemote.enable'), 'btn danger', () => {
        this.confirmPhone = false;
        void this.save({ masterRemote: true, masterRemoteChatgpt: true });
      }),
      cancel,
    );
    box.append(h('p', 'setup-choice-hint', t('setup.sessions.masterRemote.confirm')), row);
    return box;
  }

  /**
   * The "client data" rule every session gets: on or off, and the exact text, as the master and the workers read it.
   * Only OpenAI workers may read that data, so turning it on needs OpenAI (greyed until then, with the reason);
   * turning it off never does.
   */
  private clientDataField(s: HubSettings): HTMLElement {
    const f = h('div', 'setup-field');
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    const capable = this.providerList().some((p) => p.id === 'openai' && p.connected);
    const hint = capable ? 'setup.sessions.clientData.hint' : s.clientDataRule ? 'setup.sessions.clientData.locked' : 'setup.sessions.clientData.unavailable';
    box.checked = s.clientDataRule;
    // Turning it on needs OpenAI; turning it off never does.
    box.disabled = !capable && !s.clientDataRule;
    box.addEventListener('change', () => void this.save({ clientDataRule: box.checked }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.sessions.clientData')), h('span', 'setup-choice-hint', t(hint)));
    on.append(box, text);
    const rule = h('details', 'setup-advanced');
    rule.append(
      h('summary', '', t('setup.sessions.clientData.show')),
      h('p', 'setup-hint', t('setup.sessions.clientData.guarded')),
      h('pre', 'setup-rule', clientDataRule('guarded', LANG)),
      h('p', 'setup-hint', t('setup.sessions.clientData.reader')),
      h('pre', 'setup-rule', clientDataRule('reader', LANG)),
    );
    f.append(on, rule);
    return f;
  }

  /** "Allow everything" only takes effect once the user ticks that they understand what it lets the sessions do. */
  private bypassConfirm(): HTMLElement {
    const box = h('div', 'setup-confirm');
    const label = h('label', 'setup-toggle');
    const check = h('input');
    check.type = 'checkbox';
    label.append(check, h('span', 'setup-choice-hint', t('setup.mode.bypassConfirm')));
    const enable = this.button(t('setup.mode.bypassEnable'), 'btn danger', () => {
      this.confirmBypass = false;
      void this.save({ permissionMode: 'bypassPermissions' });
    }, true);
    check.addEventListener('change', () => (enable.disabled = !check.checked));
    const cancel = this.button(t('setup.cancel'), 'btn ghost', () => {
      this.confirmBypass = false;
      this.render();
    });
    const row = h('div', 'setup-row');
    row.append(enable, cancel);
    box.append(label, row);
    return box;
  }

  /** Models the master may pick for a mission, and the highest effort it may pick. */
  private autoChoice(s: HubSettings): HTMLElement {
    const grid = h('div', 'setup-grid');
    const f = this.field(t('setup.sessions.auto'), t('setup.sessions.auto.hint'));
    const checks = h('div', 'setup-checks');
    // Claude's models: the master picks another provider's among that provider's own (its favourites in Settings ›
    // Providers). A saved name of another provider is left out, and dropped at the next change.
    const claude = this.providerList().find((p) => p.id === 'anthropic');
    const offered = claude?.connected ? claude.models.map((m) => m.value) : [];
    const models = [...new Set([...offered, ...s.workerModels])].filter(isClaudeModel);
    // Claude's favourite models: the master may always run a worker on them (sessions.ts, claudeModels).
    const favorites = claude?.favorites ?? [];
    for (const m of models) {
      const label = h('label', 'setup-check');
      const box = h('input');
      box.type = 'checkbox';
      const favorite = favorites.includes(m);
      box.checked = favorite || s.workerModels.includes(m);
      // One model at least stays allowed.
      box.disabled = this.busy || favorite || (box.checked && models.filter((x) => s.workerModels.includes(x)).length === 1);
      if (favorite) label.title = t('setup.sessions.auto.favorite');
      box.addEventListener('change', () => {
        const next = models.filter((x) => (x === m ? box.checked : s.workerModels.includes(x)));
        void this.save({ workerModels: next });
      });
      const name = this.models().find((x) => x.value === m)?.label ?? m.charAt(0).toUpperCase() + m.slice(1);
      label.append(box, h('span', '', name));
      checks.append(label);
    }
    f.append(checks);
    const maxField = this.field(t('setup.sessions.maxEffort'), t('setup.sessions.maxEffort.hint'));
    const max = h('select', 'setup-select');
    max.setAttribute('aria-label', t('setup.sessions.maxEffort'));
    max.append(...EFFORTS.map((e) => new Option(effortLabel(e), e)));
    max.value = s.workerMaxEffort;
    max.addEventListener('change', () => void this.save({ workerMaxEffort: max.value as Effort }));
    maxField.append(max);
    grid.append(f, maxField);
    return grid;
  }

  /**
   * Where the master or the workers run by default: a connected provider (the others wait in Settings › Accounts),
   * then one of its models and an effort. Another provider starts from its own default model.
   */
  private defaultField(
    label: string,
    hint: string,
    account: string,
    value: { model: string; effort: Effort | '' },
    set: (account: string, v: { model: string; effort: Effort | '' }) => void,
    inherited = t('setup.sessions.inheritEffort'),
  ): HTMLElement {
    const f = this.field(label, hint);
    const providers = this.providerList();
    const current = providers.find((p) => p.accountId === account);
    const provider = h('select', 'setup-select');
    provider.setAttribute('aria-label', t('setup.sessions.provider'));
    for (const p of providers) {
      const id = p.accountId || `off:${p.id}`;
      const opt = new Option(p.connected ? p.label : t('setup.sessions.offProvider', { provider: p.label }), id);
      opt.disabled = !p.connected && id !== account;
      provider.append(opt);
    }
    // An account that stands for no provider (an older, hand-made one) keeps its place while it is the one set.
    if (!current) provider.append(new Option(this.view?.settings.accounts.find((a) => a.id === account)?.name ?? account, account));
    provider.value = account;

    // Anthropic: the models Claude Code listed, then its aliases; the others: their provider's own list.
    const anthropic = current?.id === 'anthropic';
    const models = anthropic ? [...this.models(), ...(current?.models ?? [])] : (current?.models ?? []);
    const own = anthropic ? [...models.map((m) => m.value).filter((m) => m !== 'default'), ...MODEL_ALIASES] : models.map((m) => m.value);
    const nameOf = (m: string) => models.find((x) => x.value === m)?.label ?? (anthropic ? m.charAt(0).toUpperCase() + m.slice(1) : m);
    const model = h('select', 'setup-select');
    model.setAttribute('aria-label', t('setup.sessions.model'));
    model.append(
      new Option(t('setup.sessions.inherit'), ''),
      ...[...new Set([...own, value.model].filter(Boolean))].map((m) => new Option(nameOf(m), m)),
    );
    model.value = value.model;

    const effort = h('select', 'setup-select');
    effort.setAttribute('aria-label', t('setup.sessions.effort'));
    const levels = value.model && current ? effortsFor(models, value.model) : EFFORTS;
    const kept = value.effort && !levels.includes(value.effort) ? [value.effort] : [];
    effort.append(new Option(inherited, ''), ...[...levels, ...kept].map((e) => new Option(effortLabel(e), e)));
    effort.value = value.effort;

    provider.disabled = model.disabled = effort.disabled = this.busy;
    provider.addEventListener('change', () => set(provider.value, { model: '', effort: value.effort }));
    const update = () => set(account, { model: model.value, effort: effort.value as Effort | '' });
    model.addEventListener('change', update);
    effort.addEventListener('change', update);
    const row = h('div', 'setup-row setup-defaults');
    row.append(mascotMark(current?.id ?? '', 'setup-provider-pic', current?.label, current?.models.map((m) => m.value)), provider, model, effort);
    f.append(row);
    return f;
  }

  // ---------- accounts ----------

  private accountsSection(el: HTMLElement, v: SettingsView): void {
    const s = v.settings;
    this.head(el, t('setup.accounts.title'), t('setup.accounts.lead'));
    this.providers.mount(el);
    if (this.mode === 'onboarding') return;

    // Accounts made by hand before the providers' blocks existed: still there, only to remove.
    const legacy = s.accounts.filter((a) => providerOfAccount(a) === null);
    if (legacy.length > 0) {
      const list = h('div', 'team-list');
      for (const a of legacy) list.append(this.legacyRow(a));
      el.append(this.field(t('setup.accounts.legacy'), t('setup.accounts.legacy.hint')), list);
    }
    el.append(this.fallbackField(s));
    this.dictationBlock(el, v);
  }

  /**
   * The dictation model: the switch, the engine (Apple's on a Mac that has it, else a transcription service and its
   * key), the spoken language and the key to hold.
   */
  private dictationBlock(el: HTMLElement, v: SettingsView): void {
    const d = v.settings.dictation;
    const group = this.field(t('setup.dictation'), t('setup.dictation.hint'));
    const toggle = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = d.enabled;
    box.addEventListener('change', () => void this.save({ dictation: { enabled: box.checked } }));
    const text = h('span', 'setup-choice-text');
    text.append(h('span', 'setup-choice-title', t('setup.dictation.on')));
    toggle.append(box, text);
    group.append(toggle);
    if (d.enabled) {
      const engine = engineOf(d, v.dictationNative);
      // Only a Mac with Apple's engine has a choice; elsewhere the service is the engine.
      if (v.dictationNative) {
        const seg = h('div', 'segmented setup-seg');
        for (const e of STT_ENGINES) {
          const b = h('button', e === engine ? 'seg active' : 'seg', t(e === 'native' ? 'setup.dictation.native' : 'setup.dictation.api'));
          b.addEventListener('click', () => e !== engine && void this.save({ dictation: { engine: e } }));
          seg.append(b);
        }
        group.append(h('div', 'setup-label', t('setup.dictation.engine')), seg);
      }
      group.append(h('div', 'setup-hint', t(engine === 'native' ? 'setup.dictation.native.hint' : 'setup.dictation.api.hint')));
      if (engine === 'api') this.sttService(group, v);
      const language = h('select', 'setup-select');
      language.setAttribute('aria-label', t('setup.dictation.language'));
      for (const tag of DICTATION_LANGUAGES.includes(d.language) ? DICTATION_LANGUAGES : [d.language, ...DICTATION_LANGUAGES]) {
        const option = h('option', '', new Intl.DisplayNames([LANG], { type: 'language' }).of(tag) ?? tag);
        option.value = tag;
        option.selected = tag === d.language;
        language.append(option);
      }
      language.addEventListener('change', () => void this.save({ dictation: { language: language.value } }));
      const key = h('div', 'segmented setup-seg');
      for (const k of DICTATION_KEYS) {
        const b = h('button', k === d.key ? 'seg active' : 'seg', keyLabel(k));
        b.addEventListener('click', () => k !== d.key && void this.save({ dictation: { key: k } }));
        key.append(b);
      }
      group.append(h('div', 'setup-label', t('setup.dictation.language')), language, h('div', 'setup-label', t('setup.dictation.key')), key);
    }
    el.append(group);
  }

  /** The transcription service: which one, its address (any OpenAI-compatible one), the model, and the key. */
  private sttService(group: HTMLElement, v: SettingsView): void {
    const d = v.settings.dictation;
    const preset = STT_PRESETS[d.preset];
    const service = h('select', 'setup-select');
    service.setAttribute('aria-label', t('setup.dictation.service'));
    for (const id of STT_PRESET_IDS) service.append(new Option(id === 'custom' ? t('setup.dictation.custom') : STT_PRESETS[id].label, id, false, id === d.preset));
    // Another service's models mean nothing to this one: the model goes back to its default.
    service.addEventListener('change', () => {
      this.sttKeyEditing = false;
      this.sttKey = '';
      void this.save({ dictation: { preset: service.value as SttPresetId, model: '' } });
    });
    group.append(h('div', 'setup-label', t('setup.dictation.service')), service);
    if (d.preset === 'custom') {
      const url = h('input', 'setup-input stt-input');
      url.type = 'url';
      url.spellcheck = false;
      url.placeholder = 'https://…/v1';
      url.value = d.baseUrl;
      url.setAttribute('aria-label', t('setup.dictation.baseUrl'));
      url.addEventListener('change', () => void this.save({ dictation: { baseUrl: url.value.trim() } }));
      group.append(h('div', 'setup-label', t('setup.dictation.baseUrl')), url, h('div', 'setup-hint', t('setup.dictation.baseUrl.hint')));
    }
    const model = h('input', 'setup-input stt-input');
    model.spellcheck = false;
    model.value = d.model;
    model.placeholder = preset.models[0] ?? 'whisper-1';
    model.setAttribute('aria-label', t('setup.dictation.model'));
    if (preset.models.length > 0) {
      const list = h('datalist');
      list.id = 'stt-models';
      for (const m of preset.models) list.append(new Option(m, m));
      model.setAttribute('list', list.id);
      group.append(list);
    }
    model.addEventListener('change', () => void this.save({ dictation: { model: model.value.trim() } }));
    group.append(h('div', 'setup-label', t('setup.dictation.model')), model);
    if (preset.models[0]) group.append(h('div', 'setup-hint', t('setup.dictation.model.default', { model: preset.models[0] })));
    group.append(h('div', 'setup-label', t('setup.dictation.key.label')));
    const saved = v.dictationKeys.includes(d.preset);
    const row = h('div', 'acct-keyrow');
    if (saved && !this.sttKeyEditing) {
      row.append(
        h('span', 'setup-hint', t('setup.dictation.key.set')),
        this.button(t('setup.dictation.key.replace'), 'btn ghost small', () => {
          this.sttKeyEditing = true;
          this.render();
        }),
        this.button(t('setup.dictation.key.remove'), 'btn ghost small', () => void this.saveSttKey(d.preset, null), this.busy),
      );
      group.append(row);
      return;
    }
    const input = h('input', 'setup-input');
    input.type = 'password';
    input.placeholder = d.preset === 'groq' ? 'gsk_…' : d.preset === 'xai' ? 'xai-…' : 'sk-…';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = this.sttKey;
    input.setAttribute('aria-label', t('setup.dictation.key.label'));
    input.addEventListener('input', () => (this.sttKey = input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !this.busy) void this.saveSttKey(d.preset, this.sttKey);
    });
    row.append(input, this.button(t('provider.key.save'), 'btn', () => void this.saveSttKey(d.preset, this.sttKey), this.busy));
    if (preset.keyUrl) {
      const link = h('button', 'setup-link', t('provider.key.where'));
      link.addEventListener('click', () => this.hub.openExternal(preset.keyUrl));
      row.append(link);
    }
    group.append(row);
    if (!saved) group.append(h('div', 'setup-hint', t('setup.dictation.missing')));
  }

  /** Keeps (once the service accepted it) or forgets the key; the composers show or hide their microphone. */
  private async saveSttKey(preset: SttPresetId, key: string | null): Promise<void> {
    const r = await this.run(() => this.hub.dictationKey(preset, key));
    this.view = r;
    if (r.ok) {
      this.sttKey = '';
      this.sttKeyEditing = false;
      this.note = null;
      window.dispatchEvent(new Event('hub-settings'));
    } else this.note = { text: this.accountErrorText(r.error), tone: 'error' };
    this.render();
  }

  /** The chain of accounts a session goes on with when its own reaches a limit. */
  private fallbackField(s: HubSettings): HTMLElement {
    const f = this.field(t('setup.fallback'), t('setup.fallback.hint'));
    const fb = s.fallback;
    const change = (next: Partial<FallbackConfig>) => void this.save({ fallback: { ...fb, ...next } });
    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = fb.enabled;
    box.disabled = this.busy;
    box.addEventListener('change', () => change({ enabled: box.checked }));
    const onText = h('span', 'setup-choice-text');
    onText.append(h('span', 'setup-choice-title', t('setup.fallback.enabled')), h('span', 'setup-choice-hint', t('setup.fallback.enabled.hint')));
    on.append(box, onText);
    f.append(on);
    if (!fb.enabled) return f;

    const name = (id: string) => (id === DEFAULT_ACCOUNT ? t('account.default') : (s.accounts.find((a) => a.id === id)?.name ?? id));
    const paidOf = (id: string) => (id === DEFAULT_ACCOUNT ? s.provider === 'api-key' : isPaid(s.accounts.find((a) => a.id === id)?.kind ?? 'claude'));
    const list = h('div', 'team-list');
    if (fb.chain.length === 0) list.append(h('div', 'setup-hint', t('setup.fallback.empty')));
    fb.chain.forEach((step, i) => {
      const row = h('div', 'team-row');
      const text = h('div', 'team-row-text');
      const select = h('select', 'setup-select');
      select.setAttribute('aria-label', t('setup.fallback.account'));
      const taken = new Set(fb.chain.map((x) => x.account));
      for (const id of [DEFAULT_ACCOUNT, ...s.accounts.map((a) => a.id)]) if (id === step.account || !taken.has(id)) select.append(new Option(name(id), id));
      select.value = step.account;
      select.disabled = this.busy;
      select.addEventListener('change', () => change({ chain: fb.chain.map((x, j) => (j === i ? { ...x, account: select.value } : x)) }));
      const model = this.input(step.model, t('setup.fallback.model'));
      model.disabled = this.busy;
      model.addEventListener('change', () => change({ chain: fb.chain.map((x, j) => (j === i ? { ...x, model: model.value.trim() } : x)) }));
      const own = this.catalog(step.account);
      if (own) {
        const id = `fallback-models-${i}`;
        const dl = h('datalist');
        dl.id = id;
        dl.append(...own.map((m) => new Option(m.label, m.value)));
        model.setAttribute('list', id);
        text.append(dl);
      }
      const head = h('div', 'team-row-title');
      head.append(h('b', '', `${i + 1}.`), select);
      text.append(head, model);
      const until = this.limitedUntil(step.account);
      if (until) text.append(h('div', 'setup-hint', t('setup.accounts.limitedUntil', { time: new Date(until * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) })));
      if (paidOf(step.account)) {
        const paid = h('label', 'setup-toggle');
        const pbox = h('input');
        pbox.type = 'checkbox';
        pbox.checked = fb.paidOk.includes(step.account);
        pbox.addEventListener('change', () => change({ paidOk: pbox.checked ? [...fb.paidOk, step.account] : fb.paidOk.filter((x) => x !== step.account) }));
        paid.append(pbox, h('span', 'setup-choice-text', t('setup.fallback.paid')));
        text.append(paid);
      }
      const actions = h('div', 'team-row-actions');
      const move = (d: -1 | 1) => {
        const chain = [...fb.chain];
        [chain[i], chain[i + d]] = [chain[i + d], chain[i]];
        change({ chain });
      };
      actions.append(
        this.button('↑', 'btn ghost small', () => move(-1), i === 0 || this.busy),
        this.button('↓', 'btn ghost small', () => move(1), i === fb.chain.length - 1 || this.busy),
        this.button(t('setup.fallback.remove'), 'btn ghost small', () => change({ chain: fb.chain.filter((_, j) => j !== i) }), this.busy),
      );
      row.append(text, actions);
      list.append(row);
    });
    f.append(list);
    const free = [DEFAULT_ACCOUNT, ...s.accounts.map((a) => a.id)].find((id) => !fb.chain.some((x) => x.account === id));
    f.append(this.button(t('setup.fallback.add'), 'btn ghost small', () => free && change({ chain: [...fb.chain, { account: free, model: '' }] }), !free || fb.chain.length >= CHAIN_MAX || this.busy));

    const back = this.field(t('setup.fallback.back'), t('setup.fallback.back.hint'));
    const sel = h('select', 'setup-select');
    sel.setAttribute('aria-label', t('setup.fallback.back'));
    sel.append(...FALLBACK_BACKS.map((b) => new Option(t(`setup.fallback.back.${b}`), b)));
    sel.value = fb.back;
    sel.disabled = this.busy;
    sel.addEventListener('change', () => change({ back: sel.value as FallbackConfig['back'] }));
    back.append(sel);
    f.append(back);
    return f;
  }

  /** An account made by hand before the providers' blocks: named, and removable. */
  private legacyRow(a: Account): HTMLElement {
    const row = h('div', 'team-row');
    const text = h('div', 'team-row-text');
    const title = h('div', 'team-row-title');
    title.append(h('b', '', a.name), h('span', 'team-row-session', t(`account.kind.${a.kind}`)));
    text.append(title);
    const actions = h('div', 'team-row-actions');
    if (this.confirmAccountDelete === a.id) {
      actions.append(
        h('span', 'setup-hint', t(a.kind === 'claude' ? 'setup.accounts.deleteAskClaude' : a.kind === 'codex' ? 'setup.accounts.deleteAskCodex' : 'setup.accounts.deleteAsk', { name: a.name })),
        this.button(t('team.delete'), 'btn danger small', () => void this.deleteAccount(a)),
        this.button(t('setup.cancel'), 'btn ghost small', () => {
          this.confirmAccountDelete = '';
          this.render();
        }),
      );
    } else {
      actions.append(
        this.button(t('team.delete'), 'btn ghost small', () => {
          this.confirmAccountDelete = a.id;
          this.render();
        }),
      );
    }
    row.append(text, actions);
    return row;
  }

  private async deleteAccount(a: Account): Promise<void> {
    this.confirmAccountDelete = '';
    const r = await this.run(() => this.hub.deleteAccount(a.id));
    this.view = r;
    this.flash(r.ok ? t('setup.accounts.deleted', { name: a.name }) : t('setup.accounts.deleteWorking', { name: a.name }), r.ok ? 'ok' : 'error');
    this.render();
  }

  private accountErrorText(code: string): string {
    const own: Record<string, Key> = {
      'no-key': 'setup.accounts.err.noKey',
      required: 'provider.key.required',
      'not-found': 'setup.accounts.err.notFound',
      'http-404': 'setup.accounts.err.notFoundUrl',
      unauthorized: 'setup.accounts.err.refused',
      forbidden: 'setup.accounts.err.refused',
      format: 'setup.accounts.err.format',
      'no-model': 'setup.accounts.err.noModel',
      'rate-limited': 'setup.accounts.err.rateLimited',
      network: 'setup.accounts.err.network',
      working: 'setup.accounts.err.working',
      'google-refused': 'setup.accounts.err.googleRefused',
      'google-signed-out': 'setup.accounts.err.googleSignedOut',
    };
    return own[code] ? t(own[code]) : this.errorText(code, 'key');
  }

  // ---------- team ----------

  /** The master changed the team: the list shows it (a post being edited stays as typed). */
  async teamChanged(): Promise<void> {
    if (this.root.hidden || this.section !== 'team' || this.draft) return;
    this.view = await this.hub.getSettings();
    this.render();
  }

  private team(el: HTMLElement, v: SettingsView): void {
    if (this.draft) return this.postEditor(el, v, this.draft);
    this.head(el, t('team.title'), t('team.lead'));
    const team = v.settings.team;
    const list = h('div', 'team-list');
    if (team.length === 0) list.append(h('p', 'setup-hint team-empty', t('team.empty')));
    team.forEach((role, i) => list.append(this.postRow(role, i, team.length, v.settings.groups)));
    el.append(list);
    el.append(this.groups(v.settings));

    const add = this.field(t('team.add'), team.length >= TEAM_MAX ? t('team.full', { max: TEAM_MAX }) : t('team.add.hint'));
    const row = h('div', 'setup-row team-templates');
    const full = team.length >= TEAM_MAX;
    const folder = v.settings.mainRepos[0] ?? v.settings.workspaces[0] ?? '';
    row.append(this.button(t('team.blank'), 'btn', () => this.edit({ id: '', name: '', description: '', instructions: '', folders: folder ? [folder] : [], model: '', effort: '', ultracode: false, mode: '', account: '', enabled: true }), full));
    for (const id of TEMPLATE_IDS) row.append(this.button(t(`team.template.${id}`), 'btn ghost', () => this.edit(fromTemplate(id, LANG, folder)), full));
    row.append(this.button(t('team.import'), 'btn ghost', () => void this.openAgents(), full));
    add.append(row);
    el.append(add);
    if (this.agents) el.append(this.agentList(this.agents));
    el.append(this.modelRule(v.settings), this.parallelLimits(v.settings), h('p', 'setup-fine', t('team.fine', { min: v.settings.lifecycle.sleepMin })));
  }

  /** The user's own words on which model and effort for which work: the master follows them instead of its grid. */
  private modelRule(s: HubSettings): HTMLElement {
    const f = this.field(t('team.modelRule'), t('team.modelRule.hint'));
    const area = h('textarea', 'setup-textarea');
    area.id = 'team-modelRule';
    area.value = this.pending.modelRule ?? s.modelRule;
    area.rows = 4;
    area.maxLength = MODEL_RULE_MAX;
    area.setAttribute('aria-label', t('team.modelRule'));
    const hint = f.querySelector<HTMLElement>('.setup-hint');
    if (hint) area.setAttribute('aria-describedby', (hint.id = 'team-modelRule-hint'));
    area.placeholder = t('team.modelRule.placeholder');
    area.addEventListener('input', () => this.stage({ modelRule: area.value }));
    area.addEventListener('change', () => void this.flush(false));
    f.append(area);
    return f;
  }

  /** How many instances of one post, and how many workers in all, may run at the same time. */
  private parallelLimits(s: HubSettings): HTMLElement {
    const grid = h('div', 'setup-grid');
    const pick = (key: 'perPost' | 'maxWorkers', label: string, hint: string, text: (n: number) => string) => {
      const f = this.field(label, hint);
      const select = h('select', 'setup-select');
      select.id = `team-${key}`;
      select.setAttribute('aria-label', label);
      const hintEl = f.querySelector<HTMLElement>('.setup-hint');
      if (hintEl) select.setAttribute('aria-describedby', (hintEl.id = `team-${key}-hint`));
      const { min, max } = PARALLEL_LIMITS[key];
      for (let n = min; n <= max; n++) select.append(new Option(text(n), String(n)));
      select.append(new Option(t('team.unlimited'), String(NO_LIMIT)));
      select.value = String(s.parallel[key]);
      select.disabled = this.busy;
      select.addEventListener('change', () => void this.save({ parallel: { ...s.parallel, [key]: Number(select.value) } }));
      f.append(select);
      return f;
    };
    grid.append(
      pick('perPost', t('team.perPost'), t('team.perPost.hint'), (n) => (n === 1 ? t('team.perPost.one') : t('team.perPost.n', { n }))),
      pick('maxWorkers', t('team.maxWorkers'), t('team.maxWorkers.hint'), (n) => t('team.maxWorkers.n', { n })),
    );
    return grid;
  }

  /**
   * The groups: a lead (a post) that drives its members (posts) with the master's tools limited to them; their reports
   * go to it. An ad-hoc worker the master put in a group is shown by its name.
   */
  private groups(s: HubSettings): HTMLElement {
    const f = this.field(t('group.title'), t('group.hint'));
    const list = h('div', 'team-list group-list');
    const name = (ref: string) => refName(s.team, ref);
    for (const g of s.groups) {
      if (this.groupDraft?.id === g.id) {
        list.append(this.groupEditor(s, this.groupDraft));
        continue;
      }
      const row = h('div', 'team-row group-row');
      const text = h('div', 'team-row-text');
      const title = h('div', 'team-row-title');
      title.append(h('b', '', g.name), h('span', 'team-row-session', t('group.leadIs', { name: name(g.lead) })));
      text.append(title, h('div', 'team-row-desc', t('group.membersAre', { list: g.members.map(name).join(', ') })));
      const actions = h('div', 'team-row-actions');
      if (this.confirmGroupDelete === g.id) {
        actions.append(
          h('span', 'setup-hint', t('group.deleteAsk', { name: g.name })),
          this.button(t('team.delete'), 'btn danger small', () => void this.deleteGroup(g)),
          this.button(t('setup.cancel'), 'btn ghost small', () => {
            this.confirmGroupDelete = '';
            this.render();
          }),
        );
      } else {
        actions.append(
          this.button(t('team.edit'), 'btn ghost small', () => this.editGroup(structuredClone(g)), !!this.groupDraft),
          this.button(t('team.delete'), 'btn ghost small', () => {
            this.confirmGroupDelete = g.id;
            this.render();
          }),
        );
      }
      row.append(text, actions);
      list.append(row);
    }
    if (this.groupDraft && !this.groupDraft.id) list.append(this.groupEditor(s, this.groupDraft));
    if (list.children.length > 0) f.append(list);
    const posts = s.team.length;
    const full = s.groups.length >= GROUPS_MAX;
    if (!this.groupDraft) {
      f.append(
        this.button(t('group.add'), 'btn ghost small', () => this.editGroup({ id: '', name: '', lead: s.team[0]?.id ?? '', members: [] }), posts < 2 || full),
      );
    }
    if (posts < 2) f.append(h('div', 'setup-hint', t('group.needPosts')));
    return f;
  }

  private editGroup(g: TeamGroup | null): void {
    this.groupDraft = g;
    this.groupError = null;
    this.render();
  }

  /** A group's form, in its place in the list: name, lead (a post), members (the other posts). */
  private groupEditor(s: HubSettings, d: TeamGroup): HTMLElement {
    const box = h('div', 'group-editor');
    const mark = (field: string, el: HTMLElement) => el.classList.toggle('invalid', this.groupError?.field === field);
    const nameField = this.field(t('group.name'));
    const nameIn = this.input(d.name, t('group.name.placeholder'));
    nameIn.maxLength = GROUP_LIMITS.name + 10;
    nameIn.setAttribute('aria-label', t('group.name'));
    nameIn.addEventListener('input', () => (d.name = nameIn.value));
    mark('name', nameField);
    nameField.append(nameIn);

    const leadField = this.field(t('group.lead'), t('group.lead.hint'));
    const lead = h('select', 'setup-select');
    lead.setAttribute('aria-label', t('group.lead'));
    for (const r of s.team) lead.append(new Option(r.name, r.id));
    // An ad-hoc worker the master made lead stays as it is.
    if (d.lead && !isPostRef(d.lead)) lead.append(new Option(refName(s.team, d.lead), d.lead));
    lead.value = d.lead;
    lead.addEventListener('change', () => {
      d.lead = lead.value;
      d.members = d.members.filter((m) => m !== d.lead);
      this.render();
    });
    mark('lead', leadField);
    leadField.append(lead);

    const membersField = this.field(t('group.members'), t('group.members.hint'));
    const boxes = h('div', 'setup-checks');
    mark('members', membersField);
    const elsewhere = (ref: string) => s.groups.some((g) => g.id !== d.id && g.members.includes(ref));
    const refs = [...s.team.map((r) => r.id), ...d.members.filter((m) => !isPostRef(m))];
    for (const ref of refs) {
      if (ref === d.lead) continue;
      const label = h('label', 'setup-check');
      const box = h('input');
      box.type = 'checkbox';
      box.checked = d.members.includes(ref);
      box.disabled = elsewhere(ref) && !box.checked;
      box.addEventListener('change', () => (d.members = box.checked ? [...d.members, ref] : d.members.filter((m) => m !== ref)));
      label.append(box, h('span', '', refName(s.team, ref) + (box.disabled ? ` (${t('group.inOther')})` : '')));
      boxes.append(label);
    }
    membersField.append(boxes);

    const actions = h('div', 'setup-row');
    actions.append(
      this.button(t('group.save'), 'btn primary small', () => void this.saveGroup(s)),
      this.button(t('setup.cancel'), 'btn ghost small', () => this.editGroup(null)),
    );
    box.append(nameField, leadField, membersField);
    if (this.groupError) box.append(h('div', 'setup-hint group-error', this.groupError.text));
    box.append(actions);
    return box;
  }

  private groupErrorText(e: { field: string; problem: string }): string {
    return t('group.err', { field: t(`group.field.${e.field}` as Key), problem: t(`group.problem.${e.problem}` as Key) });
  }

  private async saveGroup(s: HubSettings): Promise<void> {
    const d = this.groupDraft;
    if (!d) return;
    const group = normalizeGroup(d);
    const error: GroupError | null = checkGroup(group, s.groups);
    if (error) {
      this.groupError = { field: error.field, text: this.groupErrorText(error) };
      this.render();
      return;
    }
    const r = await this.run(() => this.hub.saveGroup(group));
    this.view = r;
    if (!r.ok) {
      this.groupError = { field: r.field, text: this.groupErrorText({ field: r.field, problem: r.error }) };
      this.render();
      return;
    }
    this.groupDraft = null;
    this.groupError = null;
    this.flash(t('group.saved', { name: group.name }), 'ok');
    this.render();
  }

  private async deleteGroup(g: TeamGroup): Promise<void> {
    const r = await this.run(() => this.hub.deleteGroup(g.id));
    this.view = r;
    this.confirmGroupDelete = '';
    this.flash(t(r.ok ? 'group.deleted' : 'group.notDeleted', { name: g.name }), r.ok ? 'ok' : 'error');
    this.render();
  }

  private postRow(role: TeamRole, index: number, count: number, groups: TeamGroup[] = []): HTMLElement {
    const row = h('div', `team-row${role.enabled ? '' : ' off'}`);
    const text = h('div', 'team-row-text');
    const title = h('div', 'team-row-title');
    title.append(h('b', '', role.name), h('span', 'team-row-session', sessionNameOf(role)));
    const tags = h('div', 'team-tags');
    const tag = (label: string) => tags.append(h('span', 'setup-tag', label));
    tag(role.folders[0]?.split(/[\\/]/).filter(Boolean).pop() ?? '');
    tag(this.runLabel(role));
    if (role.mode) tag(t(`setup.mode.${role.mode}` as Key));
    if (!role.enabled) tag(t('team.off'));
    for (const g of groups) if (g.lead === role.id) tag(t('group.tag.lead', { name: g.name }));
    const member = groups.find((g) => g.members.includes(role.id));
    if (member) tag(t('group.tag.member', { name: member.name }));
    text.append(title, h('div', 'team-row-desc', role.description), tags);
    const worker = this.sentBack.has(role.id) ? undefined : this.sessionList().find((s) => s.post?.id === role.id);
    if (worker && pickedByHand(worker)) {
      const held = h('div', 'team-row-held');
      held.append(
        h('span', '', pickedText(worker)),
        this.button(t('decided.back'), 'btn small', () => {
          this.sentBack.add(role.id);
          this.hub.resetChoice(worker.id);
          this.render();
        }),
      );
      text.append(held);
    }
    row.append(text);

    const actions = h('div', 'team-row-actions');
    if (this.confirmDelete === role.id) {
      actions.append(
        h('span', 'setup-hint', t('team.deleteAsk', { name: role.name })),
        this.button(t('team.delete'), 'btn danger small', () => void this.deletePost(role)),
        this.button(t('setup.cancel'), 'btn ghost small', () => {
          this.confirmDelete = '';
          this.render();
        }),
      );
    } else {
      actions.append(
        this.iconButton(t('team.up', { name: role.name }), ICONS.up, () => void this.movePost(role, -1), index === 0),
        this.iconButton(t('team.down', { name: role.name }), ICONS.down, () => void this.movePost(role, 1), index === count - 1),
        this.button(t('team.edit'), 'btn ghost small', () => this.edit(structuredClone(role))),
        this.button(t('team.delete'), 'btn ghost small', () => {
          this.confirmDelete = role.id;
          this.render();
        }),
      );
    }
    row.append(actions);
    return row;
  }

  private iconButton(label: string, path: string, run: () => void, disabled = false): HTMLButtonElement {
    const b = h('button', 'icon-btn');
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(path));
    b.disabled = disabled || this.busy;
    b.addEventListener('click', run);
    return b;
  }

  /** "Opus · high", or "Auto" when the master picks. */
  private runLabel(role: Pick<TeamRole, 'model' | 'effort'>): string {
    if (!role.model && !role.effort) return t('team.auto');
    const model = role.model ? (this.models().find((m) => m.value === role.model)?.label ?? role.model) : t('team.autoModel');
    return `${model} · ${role.effort ? effortLabel(role.effort) : t('team.autoEffort')}`;
  }

  private edit(role: TeamRole): void {
    this.draft = role;
    // Untouched, a new post is dropped on leaving; once typed in, it is saved like any other setting.
    this.draftDirty = false;
    this.draftError = null;
    this.confirmPostBypass = false;
    this.agents = null;
    this.note = null;
    this.render();
  }

  private async openAgents(): Promise<void> {
    this.agents = [];
    this.render();
    this.agents = await this.hub.agentFiles();
    this.render();
  }

  private agentList(files: AgentFile[]): HTMLElement {
    const f = this.field(t('team.agents'), t('team.agents.hint'));
    const box = h('div', 'setup-repos team-agents');
    if (files.length === 0) box.append(h('div', 'setup-hint', t('team.agents.none')));
    for (const file of files) {
      const row = h('div', 'setup-repo remote');
      row.title = file.path;
      const text = h('span', 'setup-repo-text');
      const title = h('span', 'setup-repo-title');
      title.append(h('b', '', file.role.name), h('span', 'setup-tag', file.scope === 'user' ? t('team.agents.user') : file.scope));
      text.append(title, h('span', 'team-agent-desc', file.role.description || folderName(file.path)));
      if (file.ignored.length > 0) text.append(h('span', 'team-ignored', t('team.agents.ignored', { list: file.ignored.map((d) => t(`team.agents.drop.${d}`)).join(', ') })));
      row.append(text, this.button(t('team.agents.use'), 'btn ghost small', () => this.edit({ ...file.role, id: '' })));
      box.append(row);
    }
    f.append(box);
    return f;
  }

  private async movePost(role: TeamRole, delta: -1 | 1): Promise<void> {
    this.view = await this.run(() => this.hub.moveRole(role.id, delta));
    this.render();
  }

  private async deletePost(role: TeamRole): Promise<void> {
    const r = await this.run(() => this.hub.deleteRole(role.id));
    this.view = r;
    this.confirmDelete = '';
    this.flash(r.ok ? t('team.deleted', { name: role.name }) : t('team.err.working', { name: role.name }), r.ok ? 'ok' : 'error');
    this.render();
  }

  /** Saves the post being edited, if it changed; false (and the editor shows why) when it is refused. */
  private async saveDraft(): Promise<boolean> {
    const draft = this.draft;
    if (!draft || !this.draftDirty) {
      this.draft = null;
      return true;
    }
    const role = normalizeRole(draft);
    const others = this.view?.settings.team ?? [];
    const local = checkRole(role, others);
    if (local) return this.refuse(local);
    const r = await this.run(() => this.hub.saveRole(role));
    this.view = r;
    if (!r.ok) return this.refuse(r.error === 'working' ? 'working' : { field: r.field as RoleError['field'], problem: r.error as RoleError['problem'] });
    this.draft = null;
    this.draftDirty = false;
    this.flash(t(draft.id ? 'team.saved' : 'team.created', { name: role.name }), 'ok');
    this.render();
    return true;
  }

  private refuse(error: RoleError | 'working'): false {
    const name = this.draft?.name ?? '';
    const text =
      error === 'working'
        ? t('team.err.working', { name })
        : t('team.err', { field: t(`team.field.${error.field}`), problem: t(`team.problem.${error.problem}`, { max: error.field === 'team' ? TEAM_MAX : FOLDERS_MAX }) });
    this.draftError = { field: error === 'working' ? '' : error.field, text };
    this.note = { text, tone: 'error' };
    this.render();
    return false;
  }

  /** One post's fields; they save with Save, or when the dialog closes or another section opens. */
  private postEditor(el: HTMLElement, v: SettingsView, d: TeamRole): void {
    const s = v.settings;
    this.head(el, d.id ? t('team.editTitle', { name: d.name }) : t('team.newTitle'), t('team.editor.lead'));
    const changed = () => {
      this.draftDirty = true;
      this.draftError = null;
    };
    const mark = (field: string, f: HTMLElement, control: HTMLElement) => {
      const label = f.querySelector<HTMLElement>('.setup-label');
      const hint = f.querySelector<HTMLElement>('.setup-hint');
      if (label) control.setAttribute('aria-labelledby', (label.id = `team-${field}-label`));
      if (hint) control.setAttribute('aria-describedby', (hint.id = `team-${field}-hint`));
      if (this.draftError?.field === field) {
        f.classList.add('invalid');
        control.setAttribute('aria-invalid', 'true');
      }
    };

    const nameField = this.field(t('team.field.name'), t('team.name.hint', { session: sessionNameOf({ name: slugify(d.name, ROLE_LIMITS.name) || '…' }) }));
    const name = this.input(d.name, t('team.name.placeholder'));
    name.maxLength = 40;
    name.dataset.autofocus = '';
    name.addEventListener('input', () => {
      d.name = name.value;
      changed();
      const hint = nameField.querySelector('.setup-hint');
      if (hint) hint.textContent = t('team.name.hint', { session: sessionNameOf({ name: slugify(d.name, ROLE_LIMITS.name) || '…' }) });
    });
    nameField.append(name);
    mark('name', nameField, name);
    el.append(nameField);

    const descField = this.field(t('team.field.description'), t('team.description.hint'));
    const desc = h('textarea', 'setup-textarea');
    desc.rows = 2;
    desc.maxLength = ROLE_LIMITS.description;
    desc.value = d.description;
    desc.placeholder = t('team.description.placeholder');
    desc.addEventListener('input', () => {
      d.description = desc.value;
      changed();
    });
    descField.append(desc);
    mark('description', descField, desc);
    el.append(descField);

    const instrField = this.field(t('team.field.instructions'), t('team.instructions.hint'));
    const instr = h('textarea', 'setup-textarea');
    instr.rows = 7;
    instr.maxLength = ROLE_LIMITS.instructions;
    instr.spellcheck = false;
    instr.value = d.instructions;
    instr.setAttribute('aria-label', t('team.field.instructions'));
    instr.placeholder = t('team.instructions.placeholder');
    instr.addEventListener('input', () => {
      d.instructions = instr.value;
      changed();
    });
    instrField.append(instr);
    this.instructionFile(instrField, instr);
    mark('instructions', instrField, instr);
    el.append(instrField);

    el.append(this.postFolders(d, s, changed, mark));

    const grid = h('div', 'setup-grid');
    const runField = this.field(t('team.field.model'), t('team.model.hint'));
    // One choice for the provider and the model: the models are listed by provider, and one that is not connected waits
    // in Settings › Accounts. Auto leaves the provider to the workers' and the model to the master.
    const model = h('select', 'setup-select');
    model.append(new Option(t('team.autoModelLong'), ''));
    const effective = d.account || s.workerAccount;
    const wanted = d.account ? `${d.account}|${d.model}` : d.model ? `${s.workerAccount}|${d.model}` : '';
    const offered = new Set<string>();
    let hidden = 0;
    for (const p of this.providerList()) {
      if (!p.connected && p.accountId !== effective) continue;
      const group = h('optgroup');
      group.label = p.label;
      const account = p.accountId || effective;
      const own = p.id === 'anthropic' ? [...new Set([...p.models.map((m) => m.value).filter((m) => m !== 'default'), ...MODEL_ALIASES])] : p.models.map((m) => m.value);
      const label = (value: string) => p.models.find((m) => m.value === value)?.label ?? value;
      // The newest models of each family; the post's own stays, whatever its age.
      const { recent, older } = splitRecent(own.map((value) => ({ value, label: label(value) })), `${account}|${d.model}` === wanted ? d.model : '');
      hidden += this.olderModels ? 0 : older.length;
      const shown = this.olderModels ? [...recent, ...older] : recent;
      const rows: [string, string][] = [[`${account}|`, t('team.autoModelOf', { provider: p.label })], ...shown.map((m): [string, string] => [`${account}|${m.value}`, m.label])];
      for (const [value, text] of rows) {
        group.append(new Option(text, value));
        offered.add(value);
      }
      model.append(group);
    }
    // What the post holds and nothing above offers (a model of an older list, a hand-made account): kept as it is.
    if (wanted && !offered.has(wanted)) model.append(new Option(d.model || t('team.autoModelLong'), wanted));
    model.value = wanted;
    model.setAttribute('aria-label', t('team.field.model'));
    const effort = h('select', 'setup-select');
    effort.setAttribute('aria-label', t('team.field.effort'));
    // The levels of the model picked, as its provider lists them (Codex: per model); a model that takes none leaves only auto.
    const fillEfforts = () => {
      const own = this.providerList().find((p) => p.accountId === (d.account || s.workerAccount))?.models ?? [];
      const levels = d.model ? effortsFor(own, d.model) : EFFORTS;
      const kept = d.effort && !levels.includes(d.effort) ? [d.effort] : [];
      effort.replaceChildren(new Option(t('team.autoEffortLong'), ''), ...[...levels, ...kept].map((e) => new Option(effortLabel(e), e)));
      effort.value = d.effort;
    };
    fillEfforts();
    model.addEventListener('change', () => {
      const [account, name] = model.value === '' ? ['', ''] : (model.value.split('|') as [string, string]);
      Object.assign(d, { account, model: name });
      fillEfforts();
      changed();
    });
    effort.addEventListener('change', () => {
      d.effort = effort.value as Effort | '';
      changed();
    });
    const runRow = h('div', 'setup-row');
    runRow.append(model, effort);
    runField.append(runRow);
    mark('model', runField, model);
    mark('account', runField, model);
    if (hidden || this.olderModels) {
      const toggle = this.button(this.olderModels ? t('chat.modelsLess') : t('chat.modelsMore', { n: hidden }), 'btn ghost small', () => {
        this.olderModels = !this.olderModels;
        this.render();
      });
      runField.append(toggle);
    }
    grid.append(runField);
    if (this.providerList().some((p) => !p.connected)) runField.append(h('div', 'setup-hint', t('team.account.none')), this.button(t('setup.accounts.addLink'), 'btn ghost small', () => this.go('accounts')));

    const modeField = this.field(t('team.field.mode'), this.modeHint(d.mode, s.permissionMode));
    const mode = h('select', 'setup-select');
    const hubMode = s.permissionMode ? t(`setup.mode.${s.permissionMode}` as Key) : t('setup.mode.inherit');
    mode.append(new Option(t('team.mode.inherit', { mode: hubMode }), ''), ...ROLE_MODES.map((m) => new Option(t(`setup.mode.${m}` as Key), m)));
    mode.value = this.confirmPostBypass ? 'bypassPermissions' : d.mode;
    mode.addEventListener('change', () => {
      const picked = mode.value as Mode | '';
      // Allow everything only once confirmed below, as everywhere else.
      if (picked === 'bypassPermissions' && d.mode !== picked) {
        this.confirmPostBypass = true;
        return this.render();
      }
      this.confirmPostBypass = false;
      d.mode = picked;
      changed();
      this.render();
    });
    modeField.append(mode);
    mark('mode', modeField, mode);
    if (this.confirmPostBypass) modeField.append(this.postBypassConfirm(d, changed));
    grid.append(modeField);

    // Its own idle time before it sleeps; empty = the setting of all posts.
    const sleepField = this.field(t('team.sleepMin'), t('team.sleepMin.hint', { min: s.lifecycle.sleepMin }));
    const sleep = h('input', 'setup-input setup-num');
    sleep.type = 'number';
    sleep.id = 'team-sleepMin';
    sleep.min = String(LIFECYCLE_LIMITS.sleepMin.min);
    sleep.max = String(LIFECYCLE_LIMITS.sleepMin.max);
    sleep.step = '1';
    sleep.placeholder = String(s.lifecycle.sleepMin);
    sleep.value = d.sleepMin ? String(d.sleepMin) : '';
    sleep.setAttribute('aria-label', t('team.sleepMin'));
    sleep.addEventListener('change', () => {
      const n = Number(sleep.value);
      // A number field reads what is not a number as empty.
      const empty = sleep.value.trim() === '' && !sleep.validity.badInput;
      if (!empty && !inRange(n, LIFECYCLE_LIMITS.sleepMin)) {
        sleep.value = d.sleepMin ? String(d.sleepMin) : '';
        return this.refuseValue(sleepField, sleep, t('setup.refused.minutes', LIFECYCLE_LIMITS.sleepMin));
      }
      this.acceptValue(sleepField, sleep);
      if (empty) delete d.sleepMin;
      else d.sleepMin = n;
      changed();
    });
    sleepField.append(sleep);
    grid.append(sleepField);
    el.append(grid);

    // Ultracode: only for a post that runs on Anthropic; hidden on a Pro plan, shown but off when the plan is not known.
    const runsOn = this.providerList().find((p) => p.accountId === effective);
    if (runsOn?.id === 'anthropic' && runsOn.ultracodeAccess !== 'hidden') {
      const known = runsOn.ultracodeAccess === 'allowed';
      const ultra = h('label', 'setup-toggle');
      const ultraBox = h('input');
      ultraBox.type = 'checkbox';
      ultraBox.checked = known && d.ultracode;
      ultraBox.disabled = !known;
      ultraBox.addEventListener('change', () => {
        d.ultracode = ultraBox.checked;
        changed();
      });
      const ultraText = h('span', 'setup-choice-text');
      ultraText.append(h('span', 'setup-choice-title', t('team.ultracode')), h('span', 'setup-choice-hint', t(known ? 'team.ultracode.hint' : runsOn.ultracodeAccess === 'outdated' ? 'chat.ultracode.old' : 'team.ultracode.unknown')));
      ultra.append(ultraBox, ultraText);
      el.append(ultra);
    }

    const on = h('label', 'setup-toggle');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = d.enabled;
    box.addEventListener('change', () => {
      d.enabled = box.checked;
      changed();
    });
    const onText = h('span', 'setup-choice-text');
    onText.append(h('span', 'setup-choice-title', t('team.enabled')), h('span', 'setup-choice-hint', t('team.enabled.hint')));
    on.append(box, onText);
    el.append(on);

    const actions = h('div', 'setup-row team-editor-actions');
    actions.append(
      this.button(t('team.save'), 'btn primary', () => {
        this.draftDirty = true;
        void this.saveDraft();
      }),
      this.button(t('setup.cancel'), 'btn ghost', () => {
        this.draft = null;
        this.draftDirty = false;
        this.note = null;
        this.render();
      }),
    );
    el.append(actions);
  }

  private postFolders(d: TeamRole, s: HubSettings, changed: () => void, mark: (field: string, f: HTMLElement, control: HTMLElement) => void): HTMLElement {
    const f = this.field(t('team.field.folders'), t('team.folders.hint', { max: FOLDERS_MAX }));
    const list = h('div', 'setup-folders');
    const set = (folders: string[]) => {
      d.folders = folders;
      changed();
      this.render();
    };
    const names = folderNames(d.folders);
    d.folders.forEach((dir, i) => {
      const row = h('div', 'setup-folder');
      const name = h('span', 'setup-folder-path', names[i]);
      name.title = dir;
      row.append(name);
      if (i === 0) row.append(h('span', 'setup-pill', t('team.folders.main')));
      else row.append(this.button(t('team.folders.makeMain'), 'btn ghost small', () => set([dir, ...d.folders.filter((x) => x !== dir)])));
      const remove = this.iconButton(t('team.folders.remove', { path: names[i] }), ICONS.remove, () => set(d.folders.filter((x) => x !== dir)));
      row.append(remove);
      list.append(row);
    });
    const row = h('div', 'setup-row');
    const free = s.mainRepos.filter((r) => !d.folders.includes(r));
    const full = d.folders.length >= FOLDERS_MAX;
    if (free.length > 0) {
      const pick = h('select', 'setup-select');
      pick.setAttribute('aria-label', t('team.folders.repo'));
      pick.append(new Option(t('team.folders.repo'), ''), ...free.map((r) => new Option(r.split(/[\\/]/).filter(Boolean).pop() ?? r, r)));
      pick.disabled = full;
      pick.addEventListener('change', () => pick.value && set([...d.folders, pick.value]));
      row.append(pick);
    }
    row.append(
      this.button(
        t('team.folders.add'),
        'btn',
        async () => {
          const dir = await this.hub.pickFolder();
          if (dir && !d.folders.includes(dir)) set([...d.folders, dir]);
        },
        full,
      ),
    );
    f.append(list, row);
    mark('folders', f, list);
    return f;
  }

  /** What the chosen mode means next to the other sessions: a bypass mismatch holds their messages. */
  private modeHint(mode: Mode | '', hub: Mode | ''): string {
    const bypass = (m: Mode | '') => m === 'bypassPermissions';
    return mode && bypass(mode) !== bypass(hub) ? t('team.mode.mismatch') : t('team.mode.hint');
  }

  private postBypassConfirm(d: TeamRole, changed: () => void): HTMLElement {
    const box = h('div', 'setup-confirm');
    const label = h('label', 'setup-toggle');
    const check = h('input');
    check.type = 'checkbox';
    label.append(check, h('span', 'setup-choice-hint', t('team.mode.bypassConfirm', { name: d.name || '…' })));
    const enable = this.button(
      t('setup.mode.bypassEnable'),
      'btn danger',
      () => {
        this.confirmPostBypass = false;
        d.mode = 'bypassPermissions';
        changed();
        this.render();
      },
      true,
    );
    check.addEventListener('change', () => (enable.disabled = !check.checked));
    const cancel = this.button(t('setup.cancel'), 'btn ghost', () => {
      this.confirmPostBypass = false;
      this.render();
    });
    const row = h('div', 'setup-row');
    row.append(enable, cancel);
    box.append(label, row);
    return box;
  }

  /** What is used in the app, counted on this computer: on by default, applied at once. */
  private usage(el: HTMLElement, on: boolean): void {
    this.head(el, t('setup.nav.usage'), t('usage.lead'));
    el.append(usageSection(this.hub, this.switchField(on, t('usage.switch'), t('usage.switch.hint'), (usageStats) => this.save({ usageStats }))));
  }

  private about(el: HTMLElement, v: SettingsView): void {
    this.head(el, APP_NAME, t('setup.about.lead'));
    const list = h('ul', 'setup-list');
    list.append(h('li', '', t('setup.about.version', { version: v.version })), h('li', '', t('setup.about.license')), h('li', '', t('setup.about.data')));
    el.append(list, updateSection(), forumModeration(this.hub), h('p', 'setup-fine', t('setup.about.trademark')));
  }
}
