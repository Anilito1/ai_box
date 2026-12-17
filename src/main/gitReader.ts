import { utilityProcess, type UtilityProcess } from 'electron';
import { git, gitFailure, READ_ENV, readArgv } from './git';

export interface GitJob {
  id: number;
  argv: string[];
  timeout: number;
}

/** The first message is the environment of the runs: fork's own `env` drops empty values, and an empty
 * GIT_CONFIG_VALUE_<n> (a credential helper reset) missing makes git refuse to start. */
export type GitWorkerMessage = { env: NodeJS.ProcessEnv } | GitJob;

export interface GitJobResult {
  id: number;
  stdout: string;
  stderr: string;
  error: { code?: unknown; killed?: boolean } | null;
}

interface Waiting {
  cwd: string;
  args: string[];
  timeout: number;
  resolve: (out: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** A process that keeps dying is not started again: the reads run here, as before. */
const MAX_DEATHS = 3;

/**
 * The repo panel's read-only git commands, run by a small utility process (gitWorker.ts) instead of the main
 * process, whose thread each fork of git would stall: never with the hub's sign-in, never with a prompt.
 */
export class GitReader {
  private child: UtilityProcess | null = null;
  private waiting = new Map<number, Waiting>();
  private lastId = 0;
  private deaths = 0;

  constructor(private readonly script: string) {}

  read = (cwd: string, args: string[], timeout = 15_000): Promise<string> => {
    const child = this.spawn();
    if (!child) return git(cwd, args, { timeout });
    return new Promise<string>((resolve, reject) => {
      const id = ++this.lastId;
      // A process that stops answering must not hold the panel's reads forever.
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(gitFailure({ killed: true }, '', '', args[0]));
      }, timeout + 5_000);
      this.waiting.set(id, { cwd, args, timeout, resolve, reject, timer });
      child.postMessage({ id, argv: readArgv(cwd, args), timeout } satisfies GitWorkerMessage);
    });
  };

  stop(): void {
    const child = this.child;
    this.child = null;
    this.deaths = MAX_DEATHS;
    child?.kill();
  }

  private spawn(): UtilityProcess | null {
    if (this.child || this.deaths >= MAX_DEATHS) return this.child;
    try {
      const child = utilityProcess.fork(this.script, [], { serviceName: 'AI Box git' });
      child.on('message', (result: GitJobResult) => this.answer(result));
      child.on('exit', () => this.died(child));
      child.postMessage({ env: READ_ENV } satisfies GitWorkerMessage);
      this.child = child;
    } catch (err) {
      console.error('git reader unavailable:', err instanceof Error ? err.message : err);
      this.deaths = MAX_DEATHS;
    }
    return this.child;
  }

  private answer(result: GitJobResult): void {
    const job = this.waiting.get(result.id);
    if (!job) return;
    this.waiting.delete(result.id);
    clearTimeout(job.timer);
    if (result.error) job.reject(gitFailure(result.error, result.stdout, result.stderr, job.args[0]));
    else job.resolve(result.stdout);
  }

  /** The reads it had not answered run here. */
  private died(child: UtilityProcess): void {
    if (this.child !== child) return;
    this.child = null;
    this.deaths++;
    const jobs = [...this.waiting.values()];
    this.waiting.clear();
    for (const job of jobs) {
      clearTimeout(job.timer);
      git(job.cwd, job.args, { timeout: job.timeout }).then(job.resolve, job.reject);
    }
  }
}
