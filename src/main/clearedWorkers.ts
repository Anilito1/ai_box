import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Session } from './sessions';

// The ad-hoc workers the user cleared from the sidebar. Their conversations are still on the disk: what it takes to
// start one again is kept here, out of the state file (rewritten every few seconds), so that message_worker reaches it.

/** The oldest go first past this many. */
export const CLEARED_MAX = 300;

const KEPT = [
  'id', 'name', 'mission', 'cwd', 'model', 'modelLabel', 'effort', 'lastMessage', 'metrics', 'createdAt', 'sessionId', 'started',
  'fixedModel', 'fixedEffort', 'note', 'noteDue', 'contextBase', 'activeAt', 'noteSentTo', 'userModel', 'userEffort', 'askedModel', 'askedEffort', 'userUltracode', 'ultracode',
  'instanceOf', 'tree', 'extraTrees', 'isolatedDirs', 'readOnly', 'accountId', 'userAccount', 'convs', 'convOn', 'orders',
] as const satisfies (keyof Session)[];
export type ClearedWorker = Pick<Session, (typeof KEPT)[number]>;

export class ClearedWorkers {
  private list: ClearedWorker[] = [];

  constructor(private readonly file: string) {
    if (!existsSync(file)) return;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(saved)) throw new Error('not a list');
      this.list = saved.filter((w) => typeof w?.id === 'string' && typeof w.name === 'string' && typeof w.cwd === 'string' && Array.isArray(w.extraTrees));
    } catch {
      renameSync(file, `${file}.corrupt`);
    }
  }

  /**
   * Kept as they are now, in place of what was known of them. Not the user's own conversation, a diagnosis nor a sorting: the master
   * has no business starting them again. Nor one that never started: it has no conversation.
   */
  add(sessions: Session[]): void {
    const kept = sessions
      .filter((s) => !s.userOpened && !s.diagOf && !s.triageOf && s.started)
      // Away on a fallback account: that was for a while, its own is the one to come back on.
      .map((s) => ({ ...(Object.fromEntries(KEPT.map((k) => [k, s[k]])) as unknown as ClearedWorker), accountId: s.home ?? s.accountId }));
    if (kept.length === 0) return;
    this.list = [...this.list.filter((w) => !kept.some((k) => k.id === w.id)), ...kept].slice(-CLEARED_MAX);
    this.write();
  }

  /** By its session name, with or without "hub-"; the last cleared when several bore it. */
  find(name: string): ClearedWorker | undefined {
    const wanted = name.trim().toLowerCase();
    return this.list.filter((w) => w.name === wanted || w.name === `hub-${wanted}`).at(-1);
  }

  drop(id: string): void {
    this.list = this.list.filter((w) => w.id !== id);
    this.write();
  }

  private write(): void {
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // Disk full or file locked: still known until the hub closes.
    }
  }
}
