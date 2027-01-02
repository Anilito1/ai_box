import { contextBridge, ipcRenderer } from 'electron';
import type { OverlayApi, OverlayPicture } from '../shared/captureOverlay';

// The selection window over a screen (main/capture.ts): its picture in, the zone out. None of the hub's own channels.
const api: OverlayApi = {
  onPicture: (cb) => {
    ipcRenderer.on('capture:picture', (_e, picture: OverlayPicture) => cb(picture));
  },
  ready: () => ipcRenderer.send('capture:ready'),
  drawn: () => ipcRenderer.send('capture:drawn'),
  zone: (zone, view) => ipcRenderer.send('capture:zone', zone, view),
  wholeScreen: () => ipcRenderer.send('capture:screen'),
  cancel: () => ipcRenderer.send('capture:cancel'),
};

contextBridge.exposeInMainWorld('captureOverlay', api);
