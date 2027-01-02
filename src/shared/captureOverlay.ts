import type { Box, Size } from './captureGeometry';

/** What the selection window of a screen gets: the screen's picture (4 bytes a pixel, blue first) and what to do. */
export interface OverlayPicture extends Size {
  pixels: Uint8Array;
  hint: string;
}

/** What that window can say, and nothing else of the app (preload/capturePreload.ts). */
export interface OverlayApi {
  onPicture(cb: (picture: OverlayPicture) => void): void;
  ready(): void;
  drawn(): void;
  /** `view`: the window's size, the zone's own unit. */
  zone(zone: Box, view: Size): void;
  wholeScreen(): void;
  cancel(): void;
}
