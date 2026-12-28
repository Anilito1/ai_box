import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { basename, dirname, sep } from 'node:path';
import { SCRATCH_DIR } from '../shared/purge';
import { LOW_BYTES, type DraftOffer, type SpaceNotice } from '../shared/space';
import { foldersInUse } from './folderUse';
import { folderBytes } from './oldTrees';

/** Smaller scratch is not worth a question: the ephemeral files window lists it all the same. */
const WORTH_BYTES = 10 * 1024 * 1024;

export interface SpaceOptions {
  dataDir: string;
  /** The app's own folder of scratch, for the workers of a folder too wide to be a project. */
  scratchRoot: string;
  trash(path: string): Promise<void>;
  /** Scratch of the workers the hub still keeps, asleep ones included. */
  kept(): string[];
  send(notice: SpaceNotice): void;
  inUse?: (folders: string[]) => Promise<Set<string>>;
  free?: (path: string) => Promise<number | null>;
}

/** What is left on the disk of `path`, or null when the system does not say. */
export const freeBytes = (path: string): Promise<number | null> =>
  statfs(path).then(
    (s) => s.bavail * s.bsize,
    () => null,
  );

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return '';
  }
};

/** The disk's room: the scratch a removed worker leaves is offered to the trash, and a nearly full disk is told. */
export class Space {
  private readonly offers = new Map<string, string[]>();

  constructor(private readonly opts: SpaceOptions) {}

  /** Workers were removed: says what their scratch takes, once, when it is worth asking. */
  async removed(gone: { name: string; dirs: string[] }[]): Promise<void> {
    const names: string[] = [];
    const paths: string[] = [];
    let bytes = 0;
    for (const { name, dirs } of gone) {
      let own = 0;
      for (const dir of this.scratch(dirs)) {
        if (paths.includes(dir)) continue;
        paths.push(dir);
        own += await folderBytes(dir);
      }
      if (own > 0) names.push(name);
      bytes += own;
    }
    if (bytes < WORTH_BYTES) return;
    const offer: DraftOffer = { id: randomUUID(), names, bytes };
    this.offers.set(offer.id, paths);
    this.opts.send({ kind: 'drafts', ...offer });
  }

  /** The user agreed: true when all of it went to the trash. */
  async take(id: string): Promise<boolean> {
    // Looked at again: a new worker of the same name may write there by now.
    const paths = this.offers.get(id) ?? [];
    const dirs = this.scratch(paths);
    this.offers.delete(id);
    const busy = await (this.opts.inUse ?? foldersInUse)(dirs);
    let all = dirs.length > 0;
    for (const dir of paths) {
      if (!dirs.includes(dir) || busy.has(dir)) all = false;
      else await this.opts.trash(dir).catch(() => (all = false));
    }
    return all;
  }

  leave(id: string): void {
    this.offers.delete(id);
  }

  /** The hub's state could not be written (null: it is again). */
  saving(err: unknown): void {
    if (err === null) return this.opts.send({ kind: 'saved' });
    const code = (err as NodeJS.ErrnoException)?.code;
    this.opts.send({ kind: 'unsaved', full: code === 'ENOSPC' || code === 'EDQUOT' });
  }

  async check(): Promise<void> {
    const free = await (this.opts.free ?? freeBytes)(this.opts.dataDir);
    if (free !== null && free < LOW_BYTES) this.opts.send({ kind: 'low', free });
  }

  /** Those of `dirs` that stand, are a worker's own scratch folder (never a link elsewhere), and no worker's anymore. */
  private scratch(dirs: string[]): string[] {
    const kept = this.opts.kept().map(real).filter(Boolean);
    const root = real(this.opts.scratchRoot);
    return [...new Set(dirs.map(real).filter(Boolean))].filter((dir) => {
      const parent = dirname(dir);
      const own = parent === root || parent.endsWith(`${sep}${SCRATCH_DIR.split('/').join(sep)}`);
      return own && !!basename(dir) && !kept.some((k) => k === dir || k.startsWith(dir + sep) || dir.startsWith(k + sep));
    });
  }
}
