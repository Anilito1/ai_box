import { dragBox, isClick, toPixels, type At } from '../shared/captureGeometry';
import type { OverlayApi } from '../shared/captureOverlay';

// The window over one screen while the user picks what to capture: the screen's picture, a zone dragged on it. A click
// or Enter takes the whole screen; Escape or the right button gives up. It only says what was picked: the picture is cut
// by main/capture.ts, out of its own copy.

declare global {
  interface Window {
    captureOverlay: OverlayApi;
  }
}

const api = window.captureOverlay;
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const canvas = $('screen') as HTMLCanvasElement;
const zone = $('zone');
const size = $('size');
const view = () => ({ width: window.innerWidth, height: window.innerHeight });
const at = (e: PointerEvent): At => ({ x: e.clientX, y: e.clientY });

let from: At | null = null;
/** Another button than the left one went down: given up, once every button is up. */
let leaving = false;
let drawn = false;

api.onPicture(({ pixels, width, height, hint }) => {
  canvas.width = width;
  canvas.height = height;
  const picture = new ImageData(width, height);
  // Read 4 bytes at a time, from a place that is a multiple of 4.
  const aligned = pixels.byteOffset % 4 ? pixels.slice() : pixels;
  const source = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
  const target = new Uint32Array(picture.data.buffer);
  // Blue first to red first, opaque.
  for (let i = 0; i < source.length; i++) {
    const v = source[i];
    target[i] = 0xff000000 | (v & 0xff00) | ((v >>> 16) & 0xff) | ((v & 0xff) << 16);
  }
  canvas.getContext('2d')?.putImageData(picture, 0, 0);
  $('hint').textContent = hint;
  const show = () => {
    if (drawn) return;
    drawn = true;
    api.drawn();
  };
  // Painted before it shows; a window out of sight may get no frame.
  requestAnimationFrame(() => requestAnimationFrame(show));
  window.setTimeout(show, 120);
});

function drawZone(to: At): void {
  if (!from) return;
  const box = dragBox(from, to, view());
  document.body.classList.add('dragging');
  Object.assign(zone.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
  const px = toPixels(box, view(), { width: canvas.width, height: canvas.height });
  size.textContent = px ? `${px.width} × ${px.height}` : '';
  // Under the zone, inside it when there is no room left.
  const below = box.y + box.height + 30 < window.innerHeight;
  size.style.left = `${Math.min(box.x, window.innerWidth - 100)}px`;
  size.style.top = `${below ? box.y + box.height + 6 : Math.max(0, box.y + box.height - 30)}px`;
}

function dropZone(): void {
  from = null;
  document.body.classList.remove('dragging');
  zone.removeAttribute('style');
}

document.addEventListener('pointerdown', (e) => {
  // Not at once: this window gone, the release would reach the application behind, and open its menu.
  if (e.button !== 0) leaving = true;
  else from = at(e);
  // The drag goes on over another screen; the zone stays in this one.
  document.documentElement.setPointerCapture(e.pointerId);
});
document.addEventListener('pointermove', (e) => {
  // A button pressed while another is held comes as a move.
  if (e.buttons & ~1) leaving = true;
  if (leaving || !(e.buttons & 1)) return dropZone();
  if (from && (document.body.classList.contains('dragging') || !isClick(from, at(e)))) drawZone(at(e));
});
document.addEventListener('pointerup', (e) => {
  if (leaving) return api.cancel();
  if (e.button !== 0 || !from) return;
  const start = from;
  from = null;
  if (isClick(start, at(e))) api.wholeScreen();
  else api.zone(dragBox(start, at(e), view()), view());
});
// The system took the pointer away: the zone is not the one the user wanted.
document.addEventListener('pointercancel', () => {
  if (leaving) return api.cancel();
  dropZone();
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  e.preventDefault();
  if (e.key === 'Escape') api.cancel();
  else if (e.key === 'Enter' && !e.repeat && !from) api.wholeScreen();
});
api.ready();
