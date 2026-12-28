import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Block } from './providers/blocks';

/** Image types a tool result shows, by their extension: the API's four. */
export const TOOL_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp)$/i;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** A copy unread this long is removed; a conversation replayed later writes it again from its transcript. */
const KEEP_MS = 7 * 24 * 3600_000;
/** Past this, the oldest go first; never those of the last day, which a conversation on screen may show. */
const MAX_BYTES = 500 * 1024 * 1024;
const SPARED_MS = 24 * 3600_000;

export type ToolImage = { data: string; ext: string } | { path: string };

/**
 * The images a tool result holds, for the conversation to show: the bytes the model saw when the block keeps them,
 * else the image file the call read (`file_path` in its input, given as the step's JSON detail). Never sent back to it.
 */
export function imagesOf(content: unknown, detail: string): ToolImage[] {
  if (!Array.isArray(content)) return [];
  const images = (content as Block[]).filter((b) => b.type === 'image');
  if (images.length === 0) return [];
  const out: ToolImage[] = [];
  for (const b of images) {
    const src = (b.source ?? {}) as Block;
    const ext = EXT[String(src.media_type)];
    if (src.type === 'base64' && ext && typeof src.data === 'string' && src.data.length > 0) out.push({ data: src.data, ext });
  }
  if (out.length > 0) return out;
  let path: unknown;
  try {
    path = (JSON.parse(detail) as Block).file_path;
  } catch { /* Not a JSON input: no file to fall back on. */ }
  return typeof path === 'string' && TOOL_IMAGE_EXT.test(path) ? [{ path }] : [];
}

/** Tool result images written once to disk, named by their content: the items carry a path, never the bytes. */
export class ToolImageStore {
  constructor(readonly dir: string) {}

  /** The files to show for a result, or undefined when it holds no image. Never throws: an image is not worth a turn. */
  paths(content: unknown, detail: string): string[] | undefined {
    const found = imagesOf(content, detail);
    if (found.length === 0) return undefined;
    const paths: string[] = [];
    for (const image of found) {
      if ('path' in image) {
        paths.push(image.path);
        continue;
      }
      const file = join(this.dir, `${createHash('sha256').update(image.data).digest('hex').slice(0, 32)}.${image.ext}`);
      try {
        if (existsSync(file)) utimesSync(file, new Date(), new Date());
        else {
          mkdirSync(this.dir, { recursive: true });
          writeFileSync(file, Buffer.from(image.data, 'base64'));
        }
        paths.push(file);
      } catch { /* Disk full or read-only: no thumbnail. */ }
    }
    return paths.length > 0 ? paths : undefined;
  }

  async prune(now = Date.now(), maxBytes = MAX_BYTES): Promise<void> {
    const kept: { file: string; at: number; bytes: number }[] = [];
    // One at a time: thousands of files, and nobody waits for this.
    for (const name of await readdir(this.dir).catch(() => [])) {
      const file = join(this.dir, name);
      const s = await stat(file).catch(() => null);
      if (s?.isFile()) kept.push({ file, at: s.mtimeMs, bytes: s.size });
    }
    let total = kept.reduce((n, f) => n + f.bytes, 0);
    for (const f of kept.sort((a, b) => a.at - b.at)) {
      const age = now - f.at;
      if (age <= KEEP_MS && (total <= maxBytes || age <= SPARED_MS)) break;
      await rm(f.file, { force: true }).catch(() => undefined);
      total -= f.bytes;
    }
  }
}
