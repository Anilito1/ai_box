import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { clipboard } from 'electron';
import { imageType } from '../shared/sketchClip';
import type { SketchClip, SketchPicture } from '../shared/types';

// The sketch window's screenshots: the picture in the clipboard (read here, where no page permission applies) and,
// on a Wayland desktop with grim and slurp, an area of the screen picked like the desktop's own screenshot key does.
// On Wayland the clipboard is only readable while one of the app's windows has the keyboard focus.

/** The fingerprint of the last picture the sketch window took, so a screenshot already drawn on is not offered again. */
let taken = '';

/** The size and three slices of the picture: enough to tell two screenshots apart, cheap to take every few seconds. */
function fingerprint(bytes: Uint8Array): string {
  const slice = 1 << 16;
  const hash = createHash('sha1').update(String(bytes.length));
  for (const at of [0, Math.max(0, (bytes.length - slice) >> 1), Math.max(0, bytes.length - slice)]) hash.update(bytes.subarray(at, at + slice));
  return hash.digest('hex');
}

async function readClip(): Promise<SketchPicture | null> {
  for (const item of await clipboard.read()) {
    const type = imageType(item.types);
    if (!type) continue;
    const blob = await item.getType(type);
    if (!(blob instanceof Blob)) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length === 0) continue;
    return { bytes, type, hash: fingerprint(bytes) };
  }
  return null;
}

/** What the clipboard holds: no picture, the one taken last, or a new one. */
export async function peekClip(): Promise<SketchClip> {
  const pic = await readClip().catch(() => null);
  return !pic ? 'none' : pic.hash === taken ? 'used' : 'fresh';
}

/** The clipboard's picture (with `onlyFresh`, only one not taken yet); markTaken once it is the page. */
export async function takeClip(onlyFresh: boolean): Promise<SketchPicture | null> {
  const pic = await readClip().catch(() => null);
  return !pic || (onlyFresh && pic.hash === taken) ? null : pic;
}

export function markTaken(hash: string): void {
  taken = hash;
}

const onPath = (name: string) =>
  (process.env.PATH ?? '').split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

let canCapture: boolean | null = null;
/** An area of the screen can be picked: a Wayland desktop with grim and slurp (what Hyprland and Sway setups use). */
export function screenCapture(): boolean {
  canCapture ??= process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY && onPath('grim') && onPath('slurp');
  return canCapture;
}

const run = (cmd: string, args: string[]) =>
  new Promise<Buffer | null>((resolve) => {
    execFile(cmd, args, { encoding: 'buffer', maxBuffer: 512 << 20, timeout: 5 * 60_000 }, (err, out) => resolve(err ? null : out));
  });

/** The user picks an area (Escape cancels: null), then the picture of it, as PNG. */
export async function captureArea(): Promise<SketchPicture | null> {
  if (!screenCapture()) return null;
  const area = (await run('slurp', ['-d']))?.toString().trim();
  if (!area) return null;
  const png = await run('grim', ['-g', area, '-']);
  return png?.length ? { bytes: new Uint8Array(png), type: 'image/png', hash: '' } : null;
}
