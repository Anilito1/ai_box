import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { ACCOUNT_ID, isLocalUrl } from '../shared/accounts';
import type { Account, AccountStatus } from '../shared/types';
import { modelKind } from '../shared/video';
import { adjustRequest, errorMessage } from './bridgeFormat';
import { errorCode, httpCode } from './errors';
import { listedRates, type Rate } from './providers/pricing';

// The accounts' side of the main process: the Claude Code folder of each Claude account, the environment that puts
// a session on an account, and the checks the settings run. The sign-ins themselves stay inside Claude Code.

/** Switches and settings of the user's own environment that would point a session elsewhere than its account. */
const ACCESS_VARS = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
];

/**
 * What a Claude account's folder shares with the user's own Claude Code folder: everything but the sign-in (kept by
 * Claude Code in the keychain under the folder's path) and `.claude.json`. Conversations are shared, so a session
 * moved to another account resumes its own, and the hub reads every transcript where it always does.
 */
const SHARED = ['projects', 'settings.json', 'CLAUDE.md', 'agents', 'commands', 'skills', 'plugins', 'output-styles', 'file-history', 'todos', 'plans', 'keybindings.json'];

/** The user's own Claude Code folder. */
export const baseConfigDir = () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));

/** Folder of a Claude account, under the hub's own data. */
export function accountDir(dataDir: string, id: string): string {
  if (!ACCOUNT_ID.test(id)) throw new Error('bad account id');
  return join(dataDir, 'accounts', id);
}

const isLink = (path: string) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};
const exists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Makes a Claude account's folder, linked to the user's own folder for what they share. Run before every launch: a
 * file the user's folder gained since (a CLAUDE.md, skills) is linked then. What is already there stays.
 */
export function prepareClaudeDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = baseConfigDir();
  // Conversations must land in the shared folder from the first one on.
  mkdirSync(join(base, 'projects'), { recursive: true });
  for (const name of SHARED) {
    const target = join(base, name);
    const link = join(dir, name);
    if (!existsSync(target) || exists(link)) continue;
    try {
      // A junction needs no rights on Windows; a file link may fail there (no developer mode): it is then not shared.
      symlinkSync(target, link, process.platform === 'win32' && statSync(target).isDirectory() ? 'junction' : undefined);
    } catch {
      // Not shared; the account still works, with Claude Code's defaults for that item.
    }
  }
}

/**
 * Removes a Claude account's folder. The links go first, one by one, so nothing they point to (the user's own
 * conversations, settings) can be reached by the removal; then the rest, which is the account's own.
 */
export function removeClaudeDir(dataDir: string, id: string): void {
  const dir = accountDir(dataDir, id);
  if (!dir.startsWith(join(dataDir, 'accounts') + sep) || !existsSync(dir)) return;
  for (const name of SHARED) {
    const link = join(dir, name);
    if (!isLink(link)) continue;
    try {
      unlinkSync(link);
    } catch {
      rmSync(link, { force: true }); // A Windows junction.
    }
  }
  // Anything still a link here (made by hand) would be followed by nobody: rmSync removes links, not their targets.
  rmSync(dir, { recursive: true, force: true });
}

export interface AccountEnvContext {
  dataDir: string;
  /** The account's stored key (API key, OpenAI key), else empty. */
  key: string;
  /** The bridge's address for this account and its token. */
  bridge: { url: string; token: string };
  /** The model a session picked among the account's (an OpenAI account's sessions each run their own). */
  model?: string;
}

/** The environment that puts a session on an extra account: what to add, and what of the user's own to remove. */
export function accountEnv(account: Account, ctx: AccountEnvContext): { set: Record<string, string>; unset: string[] } {
  switch (account.kind) {
    case 'claude': {
      const dir = accountDir(ctx.dataDir, account.id);
      prepareClaudeDir(dir);
      return { set: { CLAUDE_CONFIG_DIR: dir }, unset: ACCESS_VARS };
    }
    case 'anthropic-key':
      return { set: ctx.key ? { ANTHROPIC_API_KEY: ctx.key } : {}, unset: ACCESS_VARS };
    case 'codex': {
      // The user's own Codex sign-in unless the account has a folder of its own; an API key in the environment would
      // take the place of the ChatGPT sign-in this account stands for.
      const unset = ['OPENAI_API_KEY', 'CODEX_API_KEY'];
      if (!account.isolated) return { set: {}, unset };
      const dir = accountDir(ctx.dataDir, account.id);
      prepareCodexDir(dir);
      return { set: { CODEX_HOME: dir }, unset };
    }
    case 'gemini':
    case 'gemini-key': {
      // The Gemini CLI keeps what belongs to an account under GEMINI_CLI_HOME/.gemini: a folder of the hub's own per
      // account. A key in the user's environment would take the place of the Google sign-in this account stands for.
      const dir = accountDir(ctx.dataDir, account.id);
      prepareGeminiDir(dir);
      const unset = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_APPLICATION_CREDENTIALS'];
      return { set: { GEMINI_CLI_HOME: dir, ...(account.kind === 'gemini-key' && ctx.key ? { GEMINI_API_KEY: ctx.key } : {}) }, unset };
    }
    case 'anthropic-compatible': {
      // Claude Code talks to the server itself. With no model named, Claude's own names go out and the server maps
      // them (DeepSeek: names that start with "claude"); with one, every name lands on it.
      const small = account.smallModel || account.model;
      return {
        set: {
          ANTHROPIC_BASE_URL: account.baseUrl,
          ...(ctx.key ? { ANTHROPIC_API_KEY: ctx.key } : {}),
          ...(account.model
            ? { ANTHROPIC_MODEL: account.model, ANTHROPIC_DEFAULT_OPUS_MODEL: account.model, ANTHROPIC_DEFAULT_SONNET_MODEL: account.model, ANTHROPIC_DEFAULT_HAIKU_MODEL: small, ANTHROPIC_SMALL_FAST_MODEL: small }
            : {}),
        },
        unset: ACCESS_VARS,
      };
    }
    case 'openai': {
      // Every Claude model name lands on the session's model, else the account's (the bridge maps the rest the same way).
      const model = ctx.model || account.model;
      const small = ctx.model ? model : account.smallModel || account.model;
      return {
        set: {
          ANTHROPIC_BASE_URL: ctx.bridge.url,
          ANTHROPIC_AUTH_TOKEN: ctx.bridge.token,
          ANTHROPIC_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model,
          ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
          ANTHROPIC_SMALL_FAST_MODEL: small,
        },
        unset: ACCESS_VARS,
      };
    }
  }
}

const OPENAI_KEY = /^[\w.:\-/+=]{8,400}$/;
export const isOpenAIKey = (key: string) => OPENAI_KEY.test(key);

/** A check of a server's model list, with the prices it gives (Venice, OpenRouter), for the cost of its sessions' turns. */
export type ListedStatus = AccountStatus & { prices?: Record<string, Rate> };

/**
 * Checks an OpenAI (or compatible) server with its model list, a free call: ready with the models it lists and the
 * prices it gives, or an error code. A local server may need no key.
 */
export async function checkOpenAI(baseUrl: string, key: string): Promise<ListedStatus> {
  const none: AccountStatus = { ready: false, detail: '', error: '', models: [] };
  if (!key && !isLocalUrl(baseUrl)) return { ...none, error: 'no-key' };
  try {
    // The key goes to this address only: a redirect is refused, not followed.
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ...none, error: httpCode(res.status) };
    let body: { data?: { id?: unknown; type?: unknown }[] } = {};
    try {
      body = (JSON.parse(await readCapped(res, 8 * 1024 * 1024)) as typeof body | null) ?? {};
    } catch {
      // A page (a login wall, a proxy's answer), not a list: no models, and nothing said about the key.
    }
    // Only an actual list checked the key; a 200 that is anything else (a login wall in JSON) checked nothing.
    const parsed = Array.isArray(body.data);
    const models = (Array.isArray(body.data) ? body.data : [])
      // A list that says what each model makes (Venice, Together): the ones that make images or videos run no session.
      .filter((m) => modelKind(m?.type) === 'text')
      .map((m) => m.id)
      .filter((id): id is string => typeof id === 'string')
      .sort()
      .slice(0, 500);
    const prices = listedRates(body.data);
    return { ready: true, detail: parsed ? '' : 'unchecked', error: '', models, ...(Object.keys(prices).length > 0 ? { prices } : {}) };
  } catch (err) {
    return { ...none, error: errorCode(err) };
  }
}

/** A response's text, at most `max` bytes whatever its Content-Length says: a server cannot flood the main process. */
export async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= max) {
      await reader.cancel();
      break;
    }
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, max);
}

/**
 * Checks a provider the user added with its model list. A server without one (404, 405, 501) is ready all the same,
 * unchecked: its key shows at the first request. A plan endpoint (Alibaba's Token Plan) may answer the list with a
 * login page or a refusal while its chat calls work: the key is then asked against a real one-token chat call, and
 * an account whose calls answer is connected. A refused key or an unreachable server is an error; a key refused while
 * sessions get replies with it (`answering`) is asked against a chat call too.
 */
export async function checkCustom(baseUrl: string, key: string, model = '', answering = false): Promise<ListedStatus> {
  const st = await checkOpenAI(baseUrl, key);
  if (st.ready) return st;
  if (/^http-(404|405|501)$/.test(st.error)) return { ready: true, detail: 'unchecked', error: '', models: [] };
  // The server answered but its list said nothing about the key (a page, an error of its own) and a model is known
  // to ask with: one real call decides. A key it refused (401, 403), an unreachable server, a 5xx or a throttle: no
  // chat call — it would cost the plan's credits to learn nothing the next check will tell for free.
  if (model && (st.detail === 'unchecked' || /^http-(400|422)$/.test(st.error) || (answering && /^(unauthorized|forbidden)$/.test(st.error)))) {
    const chat = await testChat(baseUrl, key, model);
    if (chat.ok) return { ready: true, detail: 'unchecked', error: '', models: [] };
  }
  return st;
}

/**
 * A short chat call to one model of an OpenAI-compatible server, the way the bridge makes them: ok with the first
 * words of the reply, or an error code and the server's own words, the key masked out of them.
 */
export async function testChat(baseUrl: string, key: string, model: string): Promise<{ ok: boolean; error: string; detail: string }> {
  const mask = (text: string) => (key ? text.split(key).join('••••') : text).slice(0, 300);
  const body: Record<string, unknown> = { model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 64, stream: false };
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(60_000) });
      const text = await readCapped(res, 1024 * 1024);
      if (!res.ok) {
        const { message } = errorMessage(text);
        // A parameter this server does not take (max_tokens on a reasoning model): left out, asked again.
        if (attempt < 3 && adjustRequest(body, res.status, message)) continue;
        return { ok: false, error: httpCode(res.status), detail: mask(message) };
      }
      let choices: unknown;
      try {
        choices = (JSON.parse(text) as { choices?: unknown } | null)?.choices;
      } catch {
        // Not JSON: a web page, a proxy's answer.
      }
      if (!Array.isArray(choices)) return { ok: false, error: 'not-chat', detail: mask(text) };
      const content = (choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content;
      const reply = typeof content === 'string' ? content : '';
      return { ok: true, error: '', detail: mask(reply.replace(/\s+/g, ' ').trim()).slice(0, 80) };
    }
  } catch (err) {
    return { ok: false, error: errorCode(err), detail: '' };
  }
}

/** Makes the Codex folder of an account of its own: where Codex keeps the sign-in and the conversations of its sessions. */
export function prepareCodexDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const config = join(dir, 'config.toml');
  if (!existsSync(config)) writeFileSync(config, '# Written by Claude Hub. This folder is one Codex account of the hub: its sign-in and its sessions.\n', { mode: 0o600 });
}

/** Makes the folder of a Gemini account: the CLI's home for it, where it keeps the sign-in and the conversations. */
export function prepareGeminiDir(dir: string): void {
  mkdirSync(join(dir, '.gemini'), { recursive: true, mode: 0o700 });
}

/** Removes a Gemini account's folder: with it goes the sign-in the CLI kept there. */
export function removeGeminiDir(dataDir: string, id: string): void {
  const dir = accountDir(dataDir, id);
  if (!dir.startsWith(join(dataDir, 'accounts') + sep) || !existsSync(dir)) return;
  rmSync(dir, { recursive: true, force: true });
}

/** Removes a Codex account's own folder (its sign-in was ended first). Never the user's own Codex folder. */
export function removeCodexDir(dataDir: string, id: string): void {
  const dir = accountDir(dataDir, id);
  if (!dir.startsWith(join(dataDir, 'accounts') + sep) || !existsSync(dir)) return;
  rmSync(dir, { recursive: true, force: true });
}

/**
 * Checks a server that speaks Anthropic's Messages API with its model list, a free call. Not every server has one:
 * a 404 or 405 only means the key cannot be checked before a first request.
 */
export async function checkAnthropicCompatible(baseUrl: string, key: string): Promise<AccountStatus> {
  const none: AccountStatus = { ready: false, detail: '', error: '', models: [] };
  if (!key && !isLocalUrl(baseUrl)) return { ...none, error: 'no-key' };
  try {
    const root = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${root}${/\/v1$/.test(root) ? '' : '/v1'}/models`, {
      headers: { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key, authorization: `Bearer ${key}` } : {}) },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) return { ...none, error: httpCode(res.status) };
    if (res.status === 404 || res.status === 405 || res.status === 501) return { ready: true, detail: 'unchecked', error: '', models: [] };
    if (!res.ok) return { ...none, error: httpCode(res.status) };
    const body = (await res.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
    const models = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string').sort().slice(0, 500);
    return { ready: true, detail: '', error: '', models };
  } catch (err) {
    return { ...none, error: errorCode(err) };
  }
}

/** Claude Code's own sign-out for an account's folder, quietly: the folder goes right after. */
export function claudeLogout(executable: string, env: Record<string, string>): Promise<string | null> {
  return new Promise((resolve) => {
    if (!executable) return resolve('no-claude');
    // A parent shell may inject an API key or alternate endpoint. Those can make Claude
    // appear connected even after its own saved sign-in has been removed.
    const cleanEnv = { ...env };
    for (const key of ACCESS_VARS) delete cleanEnv[key];
    execFile(executable, ['auth', 'logout'], { env: cleanEnv, timeout: 20_000, windowsHide: true }, (err) =>
      resolve(err ? (err.killed ? 'timeout' : 'signout-failed') : null),
    );
  });
}
