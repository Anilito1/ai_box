import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  draftError,
  draftJson,
  GITHUB_URL,
  listedMcp,
  maskText,
  mcpReach,
  parseMcpGet,
  parseMcpList,
  PLUGIN_ID,
  signInPage,
  SKILL_NAME,
  maskTarget,
  targetOf,
  transportOf,
  type Capabilities,
  type CapResult,
  type ConnectResult,
  type McpDraft,
  type McpEntry,
  type McpSource,
  type McpState,
  type PluginEntry,
  type SkillEntry,
} from '../shared/capabilities';
import { parseAgentFile } from '../shared/team';
import { masterCwd, type HubConfig } from './config';
import { findRepos } from './repos';

// What Claude Code has installed for the user's own account: MCP servers (~/.claude.json, the repos' .mcp.json,
// plugins, claude.ai connectors) and skills (~/.claude/skills, the repos', plugins'). Files are read for the list,
// Claude Code itself (`claude mcp list`, then a session's own view) says each server's state, adds and removes
// servers. Every program runs from an argument list, never a shell.

const HOME = homedir();
const CLAUDE_DIR = join(HOME, '.claude');
const DIRS = {
  skills: join(CLAUDE_DIR, 'skills'),
  skillsOff: join(CLAUDE_DIR, 'skills-disabled'),
};
const SETTINGS = join(CLAUDE_DIR, 'settings.json');
const LIST_MS = 120_000;
const GET_MS = 60_000;
/** How long a session's servers get to finish connecting. */
const SESSION_MS = 60_000;
const INSTALL_MS = 5 * 60_000;
/** How long a sign-in waits for the user to finish it in the browser. */
const SIGN_IN_MS = 5 * 60_000;
const FILE_BYTES_MAX = 256 * 1024;
const SKILL_BYTES_MAX = 100 * 1024;
const PER_DIR_MAX = 300;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function readJson(path: string): Obj | null {
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > 64 * 1024 * 1024) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** ~/.claude.json keys its projects by path with forward slashes; Windows paths compare without case. */
const pathKey = (p: string) => {
  const k = resolve(p).replace(/\\/g, '/');
  return process.platform === 'win32' ? k.toLowerCase() : k;
};
const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);

/** `path` is `root` or inside it: a plugin's manifest may not point out of its folder. */
const under = (root: string, path: string) => {
  const r = relative(resolve(root), resolve(path));
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

const listDir = (dir: string) => {
  try {
    return readdirSync(dir).slice(0, PER_DIR_MAX);
  } catch {
    return [];
  }
};

/** A SKILL.md read for its name and description; null when absent, too big or unreadable. */
function frontmatter(file: string): { name: string; description: string } | null {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > FILE_BYTES_MAX) return null;
    const fields = parseAgentFile(readFileSync(file, 'utf8'))?.fields ?? {};
    return { name: fields.name ?? '', description: fields.description ?? '' };
  } catch {
    return null;
  }
}

/** Skill folders of a place: each child holding a SKILL.md. */
function skillsIn(dir: string): { dir: string; name: string; description: string; file: string }[] {
  const found = [];
  for (const name of listDir(dir)) {
    const file = join(dir, name, 'SKILL.md');
    const meta = frontmatter(file);
    if (meta) found.push({ dir: name, name: meta.name || name, description: meta.description, file });
  }
  return found;
}

/** A SKILL.md without its front matter, as a session is given it; '' when absent, unreadable or over `max` bytes. */
export function skillBody(file: string, max: number): string {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > max) return '';
    return readFileSync(file, 'utf8')
      .replace(/^﻿/, '')
      .replace(/\r\n/g, '\n')
      .replace(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '')
      .trim();
  } catch {
    return '';
  }
}

const sizeOf = (file: string) => {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
};

function serversOf(json: Obj | null): [string, Obj][] {
  if (!json) return [];
  const servers = isObj(json.mcpServers) ? json.mcpServers : json;
  return Object.entries(servers).filter((e): e is [string, Obj] => isObj(e[1]) && (isStr(e[1].command) || isStr(e[1].url)));
}

function entry(name: string, cfg: Obj, source: McpSource, extra: Partial<McpEntry> = {}): McpEntry {
  return {
    name,
    source,
    transport: transportOf(cfg),
    target: targetOf(cfg),
    project: '',
    plugin: '',
    state: 'unknown',
    reach: 'everywhere',
    error: '',
    ...extra,
  };
}

interface Plugin {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
}

function plugins(): Plugin[] {
  const installed = readJson(join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'));
  const enabled = readJson(SETTINGS)?.enabledPlugins;
  const list = isObj(installed?.plugins) ? installed.plugins : {};
  return Object.entries(list).flatMap(([id, raw]) => {
    const installs = (Array.isArray(raw) ? raw : [raw]).filter(isObj);
    const path = installs.map((i) => i.installPath).find(isStr);
    if (!path || !PLUGIN_ID.test(id)) return [];
    return [{ id, name: id.split('@')[0], path, enabled: isObj(enabled) && enabled[id] === true }];
  });
}

/** A plugin's skills: the folders its plugin.json or marketplace entry names, else its skills/ folder. */
function pluginSkills(p: Plugin): ReturnType<typeof skillsIn> {
  const manifest = readJson(join(p.path, '.claude-plugin', 'plugin.json'));
  const market = readJson(join(p.path, '.claude-plugin', 'marketplace.json'));
  const listed = Array.isArray(market?.plugins) ? market.plugins.filter(isObj).find((e) => e.name === p.name)?.skills : undefined;
  const named = manifest?.skills ?? listed;
  const paths = (Array.isArray(named) ? named : [named]).filter(isStr);
  const dirs = paths.map((rel) => resolve(p.path, rel)).filter((abs) => under(p.path, abs));
  if (dirs.length === 0) return skillsIn(join(p.path, 'skills'));
  return dirs.flatMap((dir) => {
    const file = join(dir, 'SKILL.md');
    const own = frontmatter(file);
    if (!own) return skillsIn(dir);
    const name = dir.split(/[\\/]/).pop() ?? dir;
    return [{ dir: name, name: own.name || name, description: own.description, file }];
  });
}

/** The plugin adds text to every session it is in when it starts (a SessionStart hook): an output style, a primer. */
function startHook(p: Plugin): boolean {
  const declared = readJson(join(p.path, '.claude-plugin', 'plugin.json'))?.hooks;
  const files = (Array.isArray(declared) ? declared : [declared]).filter(isStr).map((rel) => resolve(p.path, rel)).filter((abs) => under(p.path, abs));
  const sets = [...(isObj(declared) ? [declared] : []), ...[...files, join(p.path, 'hooks', 'hooks.json')].map(readJson)];
  return sets.some((json) => {
    const hooks = isObj(json?.hooks) ? json.hooks : json;
    return Array.isArray(hooks?.SessionStart) && hooks.SessionStart.length > 0;
  });
}

/** An installed plugin as the plugin rules read it (pluginGovernance.ts): its switch and its skills' files. */
export interface InstalledPlugin {
  id: string;
  enabled: boolean;
  /** Its skills' names, without "plugin:". */
  skills: string[];
  /** SKILL.md by skill name. */
  files: Record<string, string>;
}

export function governedPlugins(): InstalledPlugin[] {
  return plugins().map((p) => {
    const own = pluginSkills(p);
    return { id: p.id, enabled: p.enabled, skills: own.map((s) => s.name), files: Object.fromEntries(own.map((s) => [s.name, s.file])) };
  });
}

/** The output style the user set for every session (settings.json), '' when none or the default one. */
function outputStyle(): string {
  const style = readJson(SETTINGS)?.outputStyle;
  return isStr(style) && style.toLowerCase() !== 'default' ? style.slice(0, 80) : '';
}

function pluginServers(p: Plugin): [string, Obj][] {
  const manifest = readJson(join(p.path, '.claude-plugin', 'plugin.json'));
  const declared = manifest?.mcpServers;
  if (isObj(declared)) return serversOf({ mcpServers: declared });
  const file = isStr(declared) ? resolve(p.path, declared) : join(p.path, '.mcp.json');
  return under(p.path, file) ? serversOf(readJson(file)) : [];
}

function run(exe: string, args: string[], cwd: string, env: Record<string, string>, timeout: number): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(exe, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1) : 0;
      done({ code, out: `${stdout}${stderr}`.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '') });
    });
  });
}

/** What the CLI answers to mcp_authenticate: the SDK sends it but leaves it out of its typings. */
interface McpAuth {
  authUrl?: string;
  /** The CLI waits for the browser on its own localhost port; false for a claude.ai connector, signed in on claude.ai. */
  callbackExpected?: boolean;
}
type AuthQuery = Query & { mcpAuthenticate?: (serverName: string) => Promise<McpAuth> };

/** A Claude Code session that is sent no prompt: nothing is billed. `close` ends it. */
function idleSession(exe: string, cwd: string, env: Record<string, string>): { q: AuthQuery; close: () => void } {
  let end = () => undefined as void;
  const prompt: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({ next: () => new Promise((resolve) => (end = () => resolve({ value: undefined, done: true }))) }),
  };
  const q: AuthQuery = query({ prompt, options: { cwd, pathToClaudeCodeExecutable: exe, env, persistSession: false } });
  let open = true;
  return {
    q,
    close: () => {
      if (!open) return;
      open = false;
      end();
      q.close();
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Each server's state as a session started in `cwd` sees it, sign-ins included, with the error of one that failed.
 * Servers still connecting after SESSION_MS, or every server if Claude Code does not answer, are left out.
 */
async function sessionStates(exe: string, cwd: string, env: Record<string, string>): Promise<Map<string, { state: McpState; error: string }>> {
  const { q, close } = idleSession(exe, cwd, env);
  const states = new Map<string, { state: McpState; error: string }>();
  const deadline = Date.now() + SESSION_MS;
  const watch = async () => {
    for (;;) {
      const list = await q.mcpServerStatus();
      for (const s of list) states.set(s.name, { state: s.status, error: s.status === 'failed' && s.error ? maskText(s.error) : '' });
      if (!list.some((s) => s.status === 'pending') || Date.now() > deadline) return;
      await sleep(2000);
    }
  };
  const watching = watch();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([watching, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), SESSION_MS + 30_000)))]);
  } catch {
    states.clear();
  } finally {
    clearTimeout(timer);
    close();
    // Closing ends a status call still waiting: its failure is the expected end, not an error.
    watching.catch(() => undefined);
  }
  for (const [name, s] of states) if (s.state === 'pending') states.delete(name);
  return states;
}

/** What a failed command printed, without the values the user typed (an env value, a header) and kept short. */
function scrub(out: string, secrets: string[]): string {
  let text = out;
  for (const s of secrets) if (s.length >= 4) text = text.split(s).join('•••');
  return text.trim().slice(-2000);
}

export interface CapabilityDeps {
  cfg: HubConfig;
  /** Claude Code's executable; empty when none was found. */
  executable(): string;
  /** Environment of a Claude Code process on the user's own account. */
  env(): Record<string, string>;
  /** The same without any access or sign-in added: for npx. */
  toolEnv(): Record<string, string>;
  /** Opens a page in the user's browser. */
  openUrl(url: string): void;
  /** The running sessions reconnect to a server: how many have it now, how many get it at their next start. */
  reconnect(name: string): Promise<{ reached: number; missed: number }>;
}

export class CapabilityStore {
  /** State of each server by name, in the master's folder: as a session sees it, else as `claude mcp list` says. */
  private states = new Map<string, McpState>();
  /** Masked error of each server that failed, in the master's folder. */
  private errors = new Map<string, string>();
  /** Sign-ins waiting for the browser, by server name: each one's cancel. */
  private signIns = new Map<string, () => void>();
  /** Servers only Claude Code knows of (claude.ai connectors, managed ones): name and masked URL. */
  private listed: { name: string; target: string; state: McpState }[] = [];
  /** State of a repo's own server: key `repo path key\nname`. */
  private repoStates = new Map<string, McpState>();
  private checkedAt = 0;
  /** A failed check is not run again on every call either. */
  private triedAt = 0;
  private checkError = '';
  private checking: Promise<void> | null = null;
  private added = false;

  constructor(private readonly deps: CapabilityDeps) {}

  /** Repos whose own servers and skills are listed: the followed ones, the master's folder and those under the working folders. */
  private repos(): string[] {
    const { cfg } = this.deps;
    const all = [masterCwd(cfg), ...cfg.mainRepos, ...cfg.workspaces.flatMap((w) => findRepos(w).filter((r) => !r.worktreeOf).map((r) => r.path))];
    const seen = new Set<string>();
    return all.filter((p) => !seen.has(pathKey(p)) && seen.add(pathKey(p)));
  }

  /** The list, from the files, with the states of the last check. Fast: no program is run. */
  inventory(): Capabilities {
    const { cfg } = this.deps;
    const home = readJson(join(HOME, '.claude.json'));
    const projects = isObj(home?.projects) ? home.projects : {};
    const projectOf = (repo: string): Obj => {
      const key = Object.keys(projects).find((k) => samePath(k, repo));
      const p = key ? projects[key] : null;
      return isObj(p) ? p : {};
    };
    const master = masterCwd(cfg);
    const mcp: McpEntry[] = [];
    const known = new Set<string>();
    const stateIn = (name: string, repo: string) =>
      (samePath(repo, master) ? this.states.get(name) : this.repoStates.get(`${pathKey(repo)}\n${name}`)) ?? 'unknown';

    for (const [name, c] of serversOf(isObj(home?.mcpServers) ? { mcpServers: home.mcpServers } : null)) {
      mcp.push(entry(name, c, 'user', { state: this.states.get(name) ?? 'unknown', reach: mcpReach('user', name, true, this.deps.cfg.workersNotion), error: this.errors.get(name) ?? '' }));
      known.add(name);
    }
    const repos = this.repos();
    for (const [key, raw] of Object.entries(projects)) {
      if (!isObj(raw) || !isObj(raw.mcpServers)) continue;
      for (const [name, c] of serversOf({ mcpServers: raw.mcpServers })) {
        mcp.push(entry(name, c, 'local', { project: key, state: stateIn(name, key), reach: 'repo' }));
        if (samePath(key, master)) known.add(name);
      }
    }
    for (const repo of repos) {
      const off = projectOf(repo).disabledMcpjsonServers;
      for (const [name, c] of serversOf(readJson(join(repo, '.mcp.json')))) {
        const disabled = Array.isArray(off) && off.includes(name);
        mcp.push(entry(name, c, 'project', { project: repo, state: disabled ? 'disabled' : stateIn(name, repo), reach: disabled ? 'nowhere' : 'repo' }));
        if (samePath(repo, master)) known.add(name);
      }
    }

    const skills: SkillEntry[] = [];
    const pluginRows: PluginEntry[] = [];
    for (const p of plugins()) {
      const servers = pluginServers(p);
      for (const [server, c] of servers) {
        const name = `plugin:${p.name}:${server}`;
        known.add(name);
        const state = p.enabled ? (this.states.get(name) ?? 'unknown') : 'disabled';
        mcp.push(entry(name, c, 'plugin', { plugin: p.id, state, reach: mcpReach('plugin', name, p.enabled, this.deps.cfg.workersNotion), error: state === 'failed' ? (this.errors.get(name) ?? '') : '' }));
      }
      const own = pluginSkills(p);
      for (const s of own) {
        skills.push({ name: `${p.name}:${s.name}`, dir: s.dir, description: s.description, source: 'plugin', project: '', plugin: p.id, reach: p.enabled ? 'everywhere' : 'nowhere', bytes: sizeOf(s.file) });
      }
      pluginRows.push({ id: p.id, name: p.name, enabled: p.enabled, skills: own.length, mcp: servers.length, startHook: startHook(p) });
    }
    for (const row of this.listed) {
      if (known.has(row.name)) continue;
      const source: McpSource = row.name.startsWith('claude.ai ') ? 'claude.ai' : 'other';
      mcp.push(entry(row.name, {}, source, { target: row.target, state: row.state, reach: mcpReach(source, row.name, true, this.deps.cfg.workersNotion), error: this.errors.get(row.name) ?? '' }));
    }

    const add = (source: SkillEntry['source'], dir: string, project = '') => {
      const reach = source === 'disabled' ? 'nowhere' : source === 'project' ? 'repo' : 'everywhere';
      for (const s of skillsIn(dir)) skills.push({ name: s.name, dir: s.dir, description: s.description, source, project, plugin: '', reach });
    };
    add('user', DIRS.skills);
    add('disabled', DIRS.skillsOff);
    for (const repo of repos) add('project', join(repo, '.claude', 'skills'), repo);

    return { mcp, skills, plugins: pluginRows, outputStyle: outputStyle(), repos: [...cfg.mainRepos], checkedAt: this.checkedAt, checkError: this.checkError };
  }

  /**
   * Asks Claude Code for each server's state (it starts or calls each one: some seconds). One check at a time; a
   * server added during a check gets a fresh one after it.
   */
  check(): Promise<void> {
    if (this.checking) return this.added ? this.checking.then(() => this.check()) : this.checking;
    this.added = false;
    this.checking = this.runCheck().finally(() => (this.checking = null));
    return this.checking;
  }

  /** The inventory, checked first when the last check is older than `maxAge`. */
  async fresh(maxAge: number): Promise<Capabilities> {
    if (Date.now() - Math.max(this.checkedAt, this.triedAt) > maxAge) await this.check();
    return this.inventory();
  }

  private async runCheck(): Promise<void> {
    this.triedAt = Date.now();
    const exe = this.deps.executable();
    if (!exe) {
      this.checkError = 'no-claude';
      return;
    }
    const env = this.deps.env();
    const master = masterCwd(this.deps.cfg);
    const [r, session] = await Promise.all([run(exe, ['mcp', 'list'], master, env, LIST_MS), sessionStates(exe, master, env)]);
    // `claude mcp list` reaches a claude.ai connector or a plugin's server a session is refused: the session has the last word.
    const rows = parseMcpList(r.out).map((row) => ({ ...row, state: session.get(row.name)?.state ?? row.state }));
    if (r.code !== 0 && rows.length === 0) {
      this.checkError = 'failed';
      return;
    }
    this.states = new Map(rows.map((row) => [row.name, row.state]));
    this.errors = new Map([...session].filter(([, s]) => s.error).map(([name, s]) => [name, s.error]));
    this.listed = rows.map((row) => ({ ...row, target: maskTarget(row.target) }));
    // A repo's own servers outside the master's folder: one `claude mcp get` each, in that repo, a few at a time.
    const others = this.inventory().mcp.filter((m) => (m.source === 'project' || m.source === 'local') && m.state !== 'disabled' && !samePath(m.project, master) && existsSync(m.project));
    const states = new Map<string, McpState>();
    for (let i = 0; i < others.length; i += 4) {
      await Promise.all(
        others.slice(i, i + 4).map(async (m) => {
          if (m.name.startsWith('-')) return;
          const got = await run(exe, ['mcp', 'get', m.name], m.project, env, GET_MS);
          states.set(`${pathKey(m.project)}\n${m.name}`, parseMcpGet(got.out));
        }),
      );
    }
    this.repoStates = states;
    this.checkedAt = Date.now();
    this.checkError = '';
  }

  private result(error = '', detail = ''): CapResult {
    return { ...this.inventory(), ok: error === '', error, detail };
  }

  async addMcp(raw: unknown): Promise<CapResult> {
    const d = parseDraft(raw);
    if (!d) return this.result('format');
    const bad = draftError(d, this.deps.cfg.mainRepos);
    if (bad) return this.result(bad);
    const exe = this.deps.executable();
    if (!exe) return this.result('no-claude');
    const cwd = d.scope === 'project' ? d.project : masterCwd(this.deps.cfg);
    const r = await run(exe, ['mcp', 'add-json', '-s', d.scope, d.name, draftJson(d)], cwd, this.deps.env(), GET_MS);
    if (r.code !== 0) return this.result('cli', scrub(r.out, [...Object.values(d.env), ...Object.values(d.headers), d.url, ...d.args]));
    this.added = true;
    void this.check();
    return this.result();
  }

  /** Only a server of the user's, a repo's .mcp.json or a repo's private list: plugins and claude.ai are managed elsewhere. */
  async removeMcp(name: unknown, source: unknown, project: unknown): Promise<CapResult> {
    const m = this.inventory().mcp.find((e) => e.name === name && e.source === source && (e.source === 'user' || (isStr(project) && samePath(e.project, project))));
    if (!m || !['user', 'project', 'local'].includes(m.source) || m.name.startsWith('-')) return this.result('missing');
    const exe = this.deps.executable();
    if (!exe) return this.result('no-claude');
    const cwd = m.source === 'user' ? masterCwd(this.deps.cfg) : m.project;
    if (!existsSync(cwd)) return this.result('missing');
    const r = await run(exe, ['mcp', 'remove', m.name, '-s', m.source], cwd, this.deps.env(), GET_MS);
    if (r.code !== 0) return this.result('cli', scrub(r.out, []));
    this.states.delete(m.name);
    this.listed = this.listed.filter((row) => row.name !== m.name);
    return this.result();
  }

  /** A server of the list some session can use; null when there is none of that name. */
  private usable(name: unknown): McpEntry | null {
    return this.inventory().mcp.find((e) => e.name === name && listedMcp(e) && e.reach !== 'nowhere' && !e.name.startsWith('-')) ?? null;
  }

  private connectResult(error: string, detail = '', outcome: ConnectResult['outcome'] = '', reach = { reached: 0, missed: 0 }): ConnectResult {
    return { ...this.result(error, detail), outcome, ...reach };
  }

  private connected(m: McpEntry): void {
    const master = masterCwd(this.deps.cfg);
    if ((m.source === 'project' || m.source === 'local') && !samePath(m.project, master)) this.repoStates.set(`${pathKey(m.project)}\n${m.name}`, 'connected');
    else this.states.set(m.name, 'connected');
    this.errors.delete(m.name);
    this.listed = this.listed.map((row) => (row.name === m.name ? { ...row, state: 'connected' } : row));
  }

  /**
   * Signs in to a server as Claude Code's /mcp does: Claude Code gives the sign-in page, which opens in the browser,
   * waits on its own localhost port for the browser to come back and keeps the tokens where it reads them. A claude.ai
   * connector signs in on claude.ai: its page opens, and the panel checks again when the user says it is done. Once
   * connected, the running sessions reconnect to it.
   */
  async connectMcp(name: unknown): Promise<ConnectResult> {
    const m = this.usable(name);
    if (!m) return this.connectResult('missing');
    const exe = this.deps.executable();
    if (!exe) return this.connectResult('no-claude');
    const cwd = m.source === 'project' || m.source === 'local' ? m.project : masterCwd(this.deps.cfg);
    if (!existsSync(cwd)) return this.connectResult('missing');
    this.signIns.get(m.name)?.();
    const s = idleSession(exe, cwd, this.deps.env());
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      s.close();
    };
    this.signIns.set(m.name, cancel);
    try {
      if (!s.q.mcpAuthenticate) return this.connectResult('sign-in');
      const auth = await s.q.mcpAuthenticate(m.name);
      const claudeAi = m.source === 'claude.ai';
      const page = auth.authUrl || claudeAi ? signInPage(auth.authUrl, claudeAi) : '';
      // Only an https page is opened.
      if (auth.authUrl && !page) return this.connectResult('sign-in');
      if (page) this.deps.openUrl(page);
      if (claudeAi || (page && !auth.callbackExpected)) return this.connectResult('', '', 'browser');
      // No page: Claude Code already holds valid tokens and only reconnects.
      const end = await this.waitConnected(s.q, m.name, page ? SIGN_IN_MS : SESSION_MS, () => cancelled);
      if (cancelled) return this.connectResult('', '', 'cancelled');
      if (end.state !== 'connected') return this.connectResult(end.state === 'needs-auth' ? 'sign-in-timeout' : 'sign-in', end.error);
      this.connected(m);
      s.close();
      return this.connectResult('', '', 'connected', await this.deps.reconnect(m.name));
    } catch (err) {
      if (cancelled) return this.connectResult('', '', 'cancelled');
      return this.connectResult('sign-in', maskText(err instanceof Error ? err.message : String(err)));
    } finally {
      if (this.signIns.get(m.name) === cancel) this.signIns.delete(m.name);
      s.close();
    }
  }

  /** Ends a sign-in still waiting for the browser. */
  cancelConnect(name: unknown): void {
    if (isStr(name)) this.signIns.get(name)?.();
  }

  /** Asks the sign-in's session until the server leaves "needs sign-in": its state then, or "needs-auth" at the deadline. */
  private async waitConnected(q: AuthQuery, name: string, ms: number, stopped: () => boolean): Promise<{ state: McpState; error: string }> {
    const deadline = Date.now() + ms;
    while (!stopped() && Date.now() < deadline) {
      await sleep(1500);
      if (stopped()) break;
      const s = (await q.mcpServerStatus()).find((x) => x.name === name);
      if (s && s.status !== 'needs-auth' && s.status !== 'pending') return { state: s.status, error: s.error ? maskText(s.error) : '' };
    }
    return { state: 'needs-auth', error: '' };
  }

  /**
   * Checks a server again: a claude.ai connector signed in on claude.ai, a server that failed (Claude Code starts it
   * anew). Once it is connected, the running sessions reconnect to it.
   */
  async restartMcp(name: unknown): Promise<ConnectResult> {
    const m = this.usable(name);
    if (!m) return this.connectResult('missing');
    if (!this.deps.executable()) return this.connectResult('no-claude');
    this.added = true;
    await this.check();
    const now = this.usable(m.name);
    if (now?.state !== 'connected') return this.connectResult(this.checkError || 'still', now?.error ?? '');
    return this.connectResult('', '', 'connected', await this.deps.reconnect(m.name));
  }

  /** Disables (to ~/.claude/skills-disabled, reversible) or enables back a skill of the user's. */
  moveSkill(dir: unknown, enable: unknown): CapResult {
    if (typeof enable !== 'boolean') return this.result('format');
    const [from, to] = enable ? [DIRS.skillsOff, DIRS.skills] : [DIRS.skills, DIRS.skillsOff];
    const src = within(from, dir);
    const dest = within(to, dir);
    if (!src || !dest) return this.result('format');
    if (!exists(src)) return this.result('missing');
    if (exists(dest)) return this.result('exists');
    try {
      mkdirSync(to, { recursive: true });
      renameSync(src, dest);
    } catch (err) {
      return this.result('fs', err instanceof Error ? err.message : String(err));
    }
    return this.result();
  }

  /** Deletes a skill of the user's for good, active or disabled. */
  deleteSkill(dir: unknown, disabled: unknown): CapResult {
    if (typeof disabled !== 'boolean') return this.result('format');
    const path = within(disabled ? DIRS.skillsOff : DIRS.skills, dir);
    if (!path) return this.result('format');
    if (!exists(path)) return this.result('missing');
    try {
      // A link (an install that links its copy) goes, never what it points to.
      rmSync(path, { recursive: !lstatSync(path).isSymbolicLink(), force: false });
    } catch (err) {
      return this.result('fs', err instanceof Error ? err.message : String(err));
    }
    return this.result();
  }

  /**
   * A pasted SKILL.md becomes ~/.claude/skills/<name>/SKILL.md. Its header needs a description, and its own name, if
   * it gives one, must be this one; a name already taken (active or disabled) is refused.
   */
  pasteSkill(name: unknown, text: unknown): CapResult {
    if (!isStr(text) || Buffer.byteLength(text) > SKILL_BYTES_MAX || !isStr(name)) return this.result('format');
    const fields = parseAgentFile(text)?.fields;
    if (!SKILL_NAME.test(name)) return this.result('skill-name');
    if (!fields?.description || (fields.name && fields.name !== name)) return this.result('skill-format');
    const dest = within(DIRS.skills, name);
    const off = within(DIRS.skillsOff, name);
    if (!dest || !off) return this.result('skill-name');
    if (exists(dest) || exists(off)) return this.result('exists');
    try {
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, 'SKILL.md'), text, { flag: 'wx' });
    } catch (err) {
      rmSync(dest, { recursive: true, force: true });
      return this.result('fs', err instanceof Error ? err.message : String(err));
    }
    return this.result();
  }

  /** `npx skills add <repo> --skill <name>`, for the user (global), copied into ~/.claude/skills. */
  async githubSkill(url: unknown, skill: unknown): Promise<CapResult> {
    if (!isStr(url) || !GITHUB_URL.test(url) || !isStr(skill) || !SKILL_NAME.test(skill)) return this.result('format');
    const dest = within(DIRS.skills, skill);
    if (!dest) return this.result('format');
    if (exists(dest) || exists(within(DIRS.skillsOff, skill) || dest)) return this.result('exists');
    const env = this.deps.toolEnv();
    const npx = await npxCli(env);
    if (!npx) return this.result('no-node');
    const r = await run(npx.node, [npx.cli, '--yes', 'skills', 'add', url, '--skill', skill, '--global', '--agent', 'claude-code', '--yes', '--copy'], HOME, env, INSTALL_MS);
    if (r.code !== 0 || !existsSync(join(dest, 'SKILL.md'))) return this.result('install', scrub(r.out, []));
    return this.result();
  }

  /** Turns a plugin on or off in ~/.claude/settings.json, every other setting kept as it was. */
  setPlugin(id: unknown, on: unknown): CapResult {
    if (!isStr(id) || !PLUGIN_ID.test(id) || typeof on !== 'boolean' || !plugins().some((p) => p.id === id)) return this.result('format');
    let settings: Obj;
    try {
      const parsed: unknown = JSON.parse(readFileSync(SETTINGS, 'utf8').replace(/^﻿/, ''));
      if (!isObj(parsed)) return this.result('settings');
      settings = parsed;
    } catch (err) {
      // An unreadable file is never overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return this.result('settings');
      settings = {};
    }
    settings.enabledPlugins = { ...(isObj(settings.enabledPlugins) ? settings.enabledPlugins : {}), [id]: on };
    try {
      writeAtomic(SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
    } catch (err) {
      return this.result('fs', err instanceof Error ? err.message : String(err));
    }
    return this.result();
  }
}

/** `base/<name>`, only when the name is a plain one and the path stays right inside `base`. */
function within(base: string, name: unknown): string {
  if (!isStr(name) || !SKILL_NAME.test(name) || name.includes('..')) return '';
  const path = resolve(base, name);
  return dirname(path) === resolve(base) ? path : '';
}

const exists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Written beside, then renamed over: a reader never sees half a file, a failed write leaves the old one. */
function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: 'wx' });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** The user's Node.js and its npx script (npx's own .cmd needs a shell on Windows). */
async function npxCli(env: Record<string, string>): Promise<{ node: string; cli: string } | null> {
  const r = await run('node', ['-p', 'process.execPath'], HOME, env, 15_000);
  const node = r.code === 0 ? r.out.trim().split(/\r?\n/)[0] : '';
  if (!node) return null;
  const dir = dirname(node);
  const cli = process.platform === 'win32' ? join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js') : join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js');
  return existsSync(cli) ? { node, cli } : null;
}

function parseDraft(raw: unknown): McpDraft | null {
  if (!isObj(raw)) return null;
  const strMap = (v: unknown): Record<string, string> | null =>
    isObj(v) && Object.values(v).every(isStr) && Object.keys(v).length <= 50 ? (v as Record<string, string>) : null;
  const env = strMap(raw.env);
  const headers = strMap(raw.headers);
  const args = Array.isArray(raw.args) && raw.args.length <= 100 && raw.args.every(isStr) ? raw.args : null;
  const fields = [raw.name, raw.scope, raw.project, raw.transport, raw.command, raw.url];
  if (!env || !headers || !args || !fields.every((f) => isStr(f) && f.length <= 2000)) return null;
  return {
    name: raw.name as string,
    scope: raw.scope as McpDraft['scope'],
    project: raw.project as string,
    transport: raw.transport as McpDraft['transport'],
    command: raw.command as string,
    args,
    url: raw.url as string,
    env,
    headers,
  };
}
