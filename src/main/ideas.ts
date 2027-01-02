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
 * aside, never written over; one that cannot be read now (locked, no right), or that a later version of the app wrote,
 * is left as it is, and read again at the next action: until then nothing is saved.
 */
export class Ideas {
  private readonly file: string;
  private readonly writer: StateWriter;
  /** Null until the file has been read. */
  private ideas: Idea[] | null = null;
  /** The name this run sets a damaged file aside under: a second try does not make a second copy. */
  private aside = '';

  constructor(dataDir: string) {
    this.file = join(dataDir, FILE);
    this.writer = new StateWriter(this.file);
  }

  run(raw: unknown): IdeasResult {
    const ideas = this.ideas ?? this.read();
    if (typeof ideas === 'string') return { ok: false, error: ideas, ideas: [] };
    this.ideas = ideas;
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

  private read(): Idea[] | 'unreadable' | 'newer' {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : 'unreadable';
    }
    const parsed = parseIdeas(raw);
    if (parsed === 'newer') return parsed;
    if (parsed?.whole) return parsed.ideas;
    try {
      this.aside ||= asideName(this.file);
      if (!parsed) {
        renameSync(this.file, this.aside);
        return [];
      }
      // Some entries are good: the whole file is copied aside, then only they stay.
      copyFileSync(this.file, this.aside);
    } catch {
      return 'unreadable';
    }
    try {
      this.writer.writeSync(ideasText(parsed.ideas));
    } catch {
      // The copy is made: the good ideas are shown, and the next save writes them.
    }
    return parsed.ideas;
  }
}
