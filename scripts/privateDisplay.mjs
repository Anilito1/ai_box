// A screen of its own for an app a script starts (npm run ui, the tests that drive the app): on Linux, a private X
// server (Xvfb) nobody sees. The window never comes over the user's work or takes their focus, whatever the desktop
// (Wayland ignores a window moved off screen), and still renders, animates, resizes and is captured, without the GPU:
// measure CPU or frame rate with the window on the real screen instead. Elsewhere, or without Xvfb, null.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

/** Abstract X sockets in use ("@/tmp/.X11-unix/X0"), whoever owns them. */
const abstractSockets = () => {
  try {
    return readFileSync('/proc/net/unix', 'utf8');
  } catch {
    return '';
  }
};

/**
 * Never the user's display: from :100 up, a number with no lock, no socket file and no abstract socket. Xvfb's own pick
 * (-displayfd) took the desktop's :0 from a sandbox that does not see its owner's process, and deleted its socket.
 */
export const freeDisplay = (from, inUse = abstractSockets()) => {
  for (let n = from; n < from + 400; n++) {
    if (existsSync(`/tmp/.X${n}-lock`) || existsSync(`/tmp/.X11-unix/X${n}`) || inUse.includes(`@/tmp/.X11-unix/X${n}\n`)) continue;
    return n;
  }
  return 0;
};

/** @returns {Promise<{ env: (env: Record<string, string | undefined>) => Record<string, string | undefined>, args: string[], stop: () => void } | null>} */
export async function privateDisplay() {
  if (process.platform !== 'linux') return null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const n = freeDisplay(100 + Math.floor(Math.random() * 800));
    if (!n) return null;
    // -nolisten unix: only an abstract socket, no file in /tmp/.X11-unix to replace or remove. Not -terminate: the
    // server would end with the first client that leaves, before the app's own.
    const server = spawn('Xvfb', [`:${n}`, '-screen', '0', '2560x1600x24', '-nolisten', 'tcp', '-nolisten', 'unix'], { stdio: 'ignore' });
    // A test whose app did not start ends all the same, instead of waiting for this server for ever.
    server.unref();
    const up = await new Promise((done) => {
      server.once('error', () => done(false));
      server.once('exit', () => done(false));
      const started = Date.now();
      const look = () => {
        if (server.exitCode !== null) return done(false);
        if (abstractSockets().includes(`@/tmp/.X11-unix/X${n}\n`)) return done(true);
        if (Date.now() - started > 5000) return done(false);
        setTimeout(look, 50);
      };
      look();
    });
    if (!up) {
      server.kill();
      // No Xvfb on this machine: no point in another number.
      if (server.pid === undefined) return null;
      continue;
    }
    const stop = () => server.kill();
    // It never keeps the script running: a test that fails before its clean-up ends, and says so.
    server.unref();
    // Gone with the script, even one that fails before its own clean-up.
    process.once('exit', stop);
    return {
      env: (env) => {
        const own = { ...env, DISPLAY: `:${n}` };
        delete own.WAYLAND_DISPLAY;
        delete own.ELECTRON_OZONE_PLATFORM_HINT;
        return own;
      },
      args: ['--ozone-platform=x11'],
      stop,
    };
  }
  return null;
}
