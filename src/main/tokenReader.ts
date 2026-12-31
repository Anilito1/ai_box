import { utilityProcess, type UtilityProcess } from 'electron';
import type { Category, TokenDetail, TokenProgress, TokenState } from '../shared/tokens';
import type { Sources } from './tokens/indexer';
import type { Listed } from './tokens/prices';
import type { Scope } from './tokens/query';

export type TokenRequest =
  | { kind: 'open'; db: string; sources: Sources; listed: Listed }
  | { kind: 'report'; id: number; scope: Scope }
  | { kind: 'detail'; id: number; scope: Scope; category: Category };

export type TokenReply =
  | { id: number; result?: TokenState | TokenDetail; error?: string }
  | { progress: TokenProgress; busy: boolean }
  | { failed: string };

/** Without a question and with nothing left to read, the process leaves and its memory with it. */
const IDLE_EXIT = 3 * 60_000;
/** A query of a large index takes seconds at most; past this the process is stuck. */
const ANSWER_MAX = 60_000;

interface Waiting {
  resolve: (result: never) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** The token index, kept by a utility process (tokens/worker.ts) started when the screen asks. */
export class TokenReader {
  private child: UtilityProcess | null = null;
  private waiting = new Map<number, Waiting>();
  private lastId = 0;
  private busy = false;
  private idle: NodeJS.Timeout | undefined;

  constructor(
    private readonly script: string,
    private readonly setup: () => { db: string; sources: Sources; listed: Listed },
    private readonly progressed: (progress: TokenProgress) => void,
  ) {}

  report(scope: Scope): Promise<TokenState> {
    return this.ask({ kind: 'report', id: ++this.lastId, scope });
  }

  detail(scope: Scope, category: Category): Promise<TokenDetail> {
    return this.ask({ kind: 'detail', id: ++this.lastId, scope, category });
  }

  stop(): void {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = null;
    child?.kill();
    this.fail(new Error('stopped'));
  }

  private ask<T>(request: Exclude<TokenRequest, { kind: 'open' }>): Promise<T> {
    const child = this.spawn();
    this.rest();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(request.id);
        reject(new Error('the token index did not answer'));
        this.stop();
      }, ANSWER_MAX);
      this.waiting.set(request.id, { resolve, reject, timer });
      child.postMessage(request);
    });
  }

  private rest(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.busy || this.waiting.size ? this.rest() : this.stop()), IDLE_EXIT);
  }

  private spawn(): UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(this.script, [], { serviceName: 'AI Box tokens' });
    child.on('message', (reply: TokenReply) => this.answer(reply));
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      this.busy = false;
      this.fail(new Error('the token index stopped'));
    });
    child.postMessage({ kind: 'open', ...this.setup() } satisfies TokenRequest);
    return (this.child = child);
  }

  private fail(err: Error): void {
    for (const job of this.waiting.values()) {
      clearTimeout(job.timer);
      job.reject(err);
    }
    this.waiting.clear();
  }

  private answer(reply: TokenReply): void {
    if ('failed' in reply) return console.error('token index:', reply.failed);
    if ('progress' in reply) {
      this.busy = reply.busy;
      return this.progressed(reply.progress);
    }
    const job = this.waiting.get(reply.id);
    if (!job) return;
    this.waiting.delete(reply.id);
    clearTimeout(job.timer);
    if (reply.error !== undefined) job.reject(new Error(reply.error));
    else job.resolve(reply.result as never);
  }
}
