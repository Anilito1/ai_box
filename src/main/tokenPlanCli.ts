import { execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseTokenPlanUsage, tokenPlanConsole, tokenPlanFailure, type TokenPlanReading, type TokenPlanState, type TokenPlanView } from '../shared/tokenPlan';

/** After success, one read of the plan every five minutes: the console counts slowly, and each read starts a Node process. */
export const TOKEN_PLAN_GAP_MS = 5 * 60_000;
/** Without the CLI, the card asks again after this: the user may have just fixed it. */
const CARD_RETRY_MS = 30_000;
/** Without the CLI, the background poll looks again only every half hour. */
const IDLE_GAP_MS = 30 * 60_000;
/** Never past the ten minutes the widget's file promises between two updates. */
const RETRY_MINUTES = [1, 2, 5, 10];
const READ_TIMEOUT_MS = 30_000;
/** The browser sign-in: the CLI waits for its local callback; the hub stops waiting after this. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
// Run as a tool in the background: no telemetry, no update check (hence no self-update).
const QUIET = { DO_NOT_TRACK: '1', NO_UPDATE_NOTIFIER: '1' };

/** Model Studio's CLI (`bl`, npm package bailian-cli): the PATH, then the usual folders. On Windows npm puts a .cmd wrapper there: Node runs its script. */
function blExecutable(): Promise<string> {
  const win = process.platform === 'win32';
  const usual = win ? [] : [join(homedir(), '.local', 'bin', 'bl'), '/opt/homebrew/bin/bl', '/usr/local/bin/bl'];
  return new Promise((resolve) => {
    execFile(win ? 'where' : 'which', ['bl'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      const lines = err ? [] : stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const real = (l: string) => (win ? join(dirname(l), 'node_modules', 'bailian-cli', 'dist', 'bailian.mjs') : l);
      resolve([...lines, ...usual].map(real).find((p) => existsSync(p)) ?? '');
    });
  });
}

function run(exe: string, args: string[], timeout: number, started?: (child: ChildProcess) => void): Promise<{ code: number | null; stdout: string }> {
  const [file, argv] = exe.endsWith('.mjs') ? ['node', [exe, ...args]] : [exe, args];
  return new Promise((resolve) => {
    const child = execFile(file, argv, { env: { ...process.env, ...QUIET }, timeout, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout: String(stdout) });
    });
    started?.(child);
  });
}

const consoleArgs = (baseUrl: string) => {
  const where = tokenPlanConsole(baseUrl);
  return where ? ['--console-site', where.site, '--console-region', where.region] : [];
};

/**
 * The Token Plan's quota, read by Model Studio's CLI from the console with the session the user opened there once
 * (`bl auth login --oauth`): the plan's key cannot read it. The CLI's active profile is used as it is; the hub keeps
 * no credential of its own for this and never reads the CLI's files.
 */
export class TokenPlanCli {
  private state: TokenPlanState = 'unchecked';
  private reading: TokenPlanReading | null = null;
  /** The plan's address the state was read for: another address (its region changed) starts afresh. */
  private readFor = '';
  private checkedAt = -Infinity;
  private failures = 0;
  private reading$: Promise<void> | null = null;
  private signInChild: ChildProcess | null = null;
  private signIns = 0;

  constructor(private readonly find: () => Promise<string> = blExecutable) {}

  view(): TokenPlanView {
    return { state: this.state, reading: this.reading, signingIn: this.signInChild !== null };
  }

  /** The widget needs the outcome even when there is no reading or the last good one is cached. */
  lastReading(): Pick<TokenPlanView, 'state' | 'reading'> {
    return { state: this.state, reading: this.reading };
  }

  /** Reads the plan unless it was within `gap`; a read under way is awaited rather than doubled. */
  refresh(baseUrl: string, gap = TOKEN_PLAN_GAP_MS): Promise<void> {
    if (baseUrl !== this.readFor) {
      this.readFor = baseUrl;
      this.state = 'unchecked';
      this.reading = null;
      this.checkedAt = -Infinity;
      this.failures = 0;
    }
    if (this.reading$) return this.reading$;
    // A console auth error can also clear on its own. Card and background share the
    // same backoff. Only a completed interactive login forces an immediate check.
    if (gap && this.failures) gap = RETRY_MINUTES[Math.min(this.failures, RETRY_MINUTES.length) - 1] * 60_000;
    if (Date.now() - this.checkedAt < gap) return Promise.resolve();
    this.checkedAt = Date.now();
    this.reading$ = this.read(baseUrl).then(() => {
      if (baseUrl === this.readFor) this.failures = this.state === 'failed' || this.state === 'signin' ? this.failures + 1 : 0;
    }).finally(() => (this.reading$ = null));
    return this.reading$;
  }

  /** The card's read: the five-minute gap while the plan reads, a short one while it says what to fix. */
  cardRefresh(baseUrl: string): Promise<void> {
    return this.refresh(baseUrl, this.state === 'ok' || this.state === 'nodata' ? TOKEN_PLAN_GAP_MS : CARD_RETRY_MS);
  }

  /** The background read for the widget's file; `changed` on a new reading or failure state. */
  poll(baseUrl: string, changed: () => void): void {
    const before = this.reading;
    const state = this.state;
    const idle = state === 'missing';
    void this.refresh(baseUrl, idle ? IDLE_GAP_MS : TOKEN_PLAN_GAP_MS).then(() => {
      if (this.reading !== before || this.state !== state) changed();
    });
  }

  /**
   * Opens the console sign-in in the browser through the CLI, then reads the plan; true when it now reads. A second
   * call (the page was closed) stops the first one's wait and opens the page again.
   */
  async signIn(baseUrl: string): Promise<boolean> {
    const n = ++this.signIns;
    this.signInChild?.kill();
    this.signInChild = null;
    const exe = await this.find();
    if (n !== this.signIns) return false;
    if (!exe) {
      this.state = 'missing';
      return false;
    }
    await run(exe, ['auth', 'login', '--oauth', ...consoleArgs(baseUrl)], SIGN_IN_TIMEOUT_MS, (child) => (this.signInChild = child));
    if (n !== this.signIns) return false;
    this.signInChild = null;
    // A read begun before the sign-in ended would still say "signed out".
    if (this.reading$) await this.reading$;
    await this.refresh(baseUrl, 0);
    return this.state === 'ok' || this.state === 'nodata';
  }

  private async read(baseUrl: string): Promise<void> {
    const exe = await this.find();
    if (!exe) {
      this.state = 'missing';
      this.reading = null;
      return;
    }
    const { code, stdout } = await run(exe, ['usage', 'token-plan', '--output', 'json', ...consoleArgs(baseUrl)], READ_TIMEOUT_MS);
    if (baseUrl !== this.readFor) return;
    const windows = code === 0 ? parseTokenPlanUsage(stdout) : null;
    if (windows) {
      this.reading = { windows, at: Date.now() };
      this.state = windows.some((w) => w.pct !== null) ? 'ok' : 'nodata';
      return;
    }
    // Offline or a CLI error: the last reading stays, dated (the widget's file drops it once stale).
    this.state = code === 0 ? 'failed' : tokenPlanFailure(code);
    if (this.state === 'signin') this.reading = null;
  }
}
