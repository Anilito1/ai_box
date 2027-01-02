import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { addIdea, ideasText, parseIdeas, removeIdea, setIdeaState, toIdeasAction, type Idea, type IdeasResult } from '../shared/ideas';
import { StateWriter } from './stateWriter';

const FILE = 'ideas.json';

/** A name beside `file` that no earlier damaged copy has taken. */
function asideName(file: string): string {
  let name = `${file}.corrupt`;
  for (let n = 2; existsSync(name); n++) name = `${file}.corrupt-${n}`;
  return name;
}

/**
 * The user's notebook of ideas, in one file of the data folder. Nothing here reaches the network. A damaged file is set
 * aside, never written over; one that cannot be read now (locked, no right) is left as it is, and read again at the
 * next action: until then nothing is saved.
 */
export class Ideas {
  private readonly file: string;
  private readonly writer: StateWriter;
  /** Null until the file has been read. */
  private ideas: Idea[] | null = null;

  constructor(dataDir: string) {
    this.file = join(dataDir, FILE);
    this.writer = new StateWriter(this.file);
  }

  run(raw: unknown): IdeasResult {
    const ideas = (this.ideas ??= this.read());
    if (!ideas) return { ok: false, error: 'unreadable', ideas: [] };
    const action = toIdeasAction(raw);
    if (!action) return { ok: false, error: 'invalid', ideas };
    if (action.type === 'list') return { ok: true, ideas };
    const next =
      action.type === 'add'
        ? addIdea(ideas, action.text, randomUUID(), Date.now())
        : action.type === 'state'
          ? setIdeaState(ideas, action.id, action.state)
          : removeIdea(ideas, action.id);
    if (!next.ok) return { ...next, ideas };
    try {
      this.writer.writeSync(ideasText(next.ideas));
    } catch {
      // Disk full or file locked: the list stays what the file says, and the window says so.
      return { ok: false, error: 'write', ideas };
    }
    this.ideas = next.ideas;
    return { ok: true, ideas: next.ideas };
  }

  private read(): Idea[] | null {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
    }
    const parsed = parseIdeas(raw);
    if (parsed?.whole) return parsed.ideas;
    try {
      if (!parsed) {
        renameSync(this.file, asideName(this.file));
        return [];
      }
      // Some entries are good: the whole file is copied aside, then only they stay (else each start would copy it again).
      copyFileSync(this.file, asideName(this.file));
      this.writer.writeSync(ideasText(parsed.ideas));
      return parsed.ideas;
    } catch {
      return null;
    }
  }
}
