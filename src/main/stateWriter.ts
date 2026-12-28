import { closeSync, fsyncSync, openSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { open, unlink, utimes } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Atomic saves of one file: temp file, fsync, rename, so a crash mid-save leaves the previous content whole.
 * `write` returns at once and does the disk work off the main thread, one save at a time, the latest text winning.
 * `writeSync` is on disk when it returns, and no save started before it can land after it.
 * A text identical to the one on disk is not written again: only its date moves, which the next start reads as
 * the time the previous run was last seen (restore in sessions.ts).
 */
export class StateWriter {
  private onDisk: string | null = null;
  private generation = 0;
  private next: string | null = null;
  private busy = false;
  private run: Promise<void> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly onError: (err: unknown) => void = (err) => console.error('state save failed:', err instanceof Error ? err.message : err),
    private readonly onSaved: () => void = () => undefined,
  ) {}

  write(text: string): void {
    this.next = text;
    if (this.busy) return;
    this.busy = true;
    this.run = this.drain();
  }

  /** The hub still runs, with nothing worth a save: the date alone moves (see above). */
  seen(): void {
    if (!this.busy) void touch(this.path);
  }

  writeSync(text: string): void {
    this.next = null;
    if (text !== this.onDisk || !touchSync(this.path)) {
      const tmp = `${this.path}.tmp-sync`;
      const fd = openSync(tmp, 'w', 0o600);
      try {
        writeFileSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.path);
      this.onDisk = text;
      // The rename must survive power loss too (some platforms do not support directory fsync).
      try {
        const dir = openSync(dirname(this.path), 'r');
        try { fsyncSync(dir); } finally { closeSync(dir); }
      } catch { /* file data already synced */ }
    }
    // A save already under way holds an older state.
    this.generation++;
    this.onSaved();
  }

  /** Resolves once no save is under way. */
  async idle(): Promise<void> {
    while (this.busy) await this.run;
  }

  private async drain(): Promise<void> {
    try {
      while (this.next !== null) {
        const text = this.next;
        this.next = null;
        if (text === this.onDisk && (await touch(this.path))) continue;
        const generation = this.generation;
        const tmp = `${this.path}.tmp`;
        try {
          const file = await open(tmp, 'w', 0o600);
          try {
            await file.writeFile(text);
            await file.sync();
          } finally {
            await file.close();
          }
          // Checked and renamed in the same tick: a writeSync cannot slip in between.
          if (generation !== this.generation) {
            await unlink(tmp).catch(() => undefined);
            continue;
          }
          renameSync(tmp, this.path);
          this.onDisk = text;
          await syncDir(this.path);
          this.onSaved();
        } catch (err) {
          this.onError(err);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

/** False when the file is gone (or cannot be touched): it must be written again. */
function touchSync(file: string): boolean {
  try {
    const now = new Date();
    utimesSync(file, now, now);
    return true;
  } catch {
    return false;
  }
}

async function touch(file: string): Promise<boolean> {
  try {
    const now = new Date();
    await utimes(file, now, now);
    return true;
  } catch {
    return false;
  }
}

async function syncDir(file: string): Promise<void> {
  try {
    const dir = await open(dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } catch { /* file data already synced */ }
}
