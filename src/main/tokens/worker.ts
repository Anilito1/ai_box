// Utility process of the token index (../tokenReader.ts): reading gigabytes of journals and querying them must not
// stall the hub, and leaves nothing behind once it exits. It runs below the sessions' priority.
import { mkdirSync } from 'node:fs';
import { setPriority, constants } from 'node:os';
import { dirname } from 'node:path';
import type { TokenReply, TokenRequest } from '../tokenReader';
import { indexer, type Indexer, type Sources } from './indexer';
import { detail, report } from './query';
import { damaged, dropIndex, openStore, type Store } from './store';

/** At most one new reading of the journals this often, while the screen asks. */
const REFRESH = 5_000;
/** Progress is told this often at most. */
const TELL = 700;

try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Not allowed here: it keeps the normal one.
}

let store: Store | null = null;
let index: Indexer | null = null;
let sources: Sources | null = null;
let db = '';
let readAt = 0;
let toldAt = 0;
let due: NodeJS.Timeout | undefined;
let busy = false;

const send = (reply: TokenReply) => process.parentPort.postMessage(reply);

function tell(): void {
  clearTimeout(due);
  const wait = toldAt + TELL - Date.now();
  if (wait > 0 && busy) return void (due = setTimeout(tell, wait));
  toldAt = Date.now();
  send({ progress: index!.progress(), busy });
}

/** A damaged index is dropped: the next question starts a fresh one. */
function broken(err: unknown): void {
  if (!damaged(err)) return;
  store?.close();
  dropIndex(db);
  process.exit(1);
}

function refresh(): void {
  if (busy || Date.now() - readAt < REFRESH) return;
  busy = true;
  void index!
    .run()
    .catch((err) => {
      broken(err);
      send({ failed: err instanceof Error ? err.message : String(err) });
    })
    .finally(() => {
      busy = false;
      readAt = Date.now();
      tell();
    });
}

process.parentPort.on('message', ({ data }: { data: TokenRequest }) => {
  try {
    if (data.kind === 'open') {
      mkdirSync(dirname(data.db), { recursive: true });
      sources = data.sources;
      db = data.db;
      store = openStore(data.db, data.listed);
      index = indexer(store, () => sources!, tell);
      return;
    }
    refresh();
    const result = data.kind === 'report' ? { report: report(store!, data.scope), progress: index!.progress() } : detail(store!, data.scope, data.category);
    send({ id: data.id, result });
  } catch (err) {
    broken(err);
    // Without an index there is nothing to answer with: the next question starts again.
    if (!index) process.exit(1);
    if ('id' in data) send({ id: data.id, error: err instanceof Error ? err.message : String(err) });
    else send({ failed: err instanceof Error ? err.message : String(err) });
  }
});
