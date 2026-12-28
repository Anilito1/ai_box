import { join } from 'node:path';
import { app } from 'electron';

// One folder whatever the build is named (a packaged build takes its productName): settings and conversations follow.
// Its own module, so that what main.ts imports first (shellPath.ts) already reads and writes there.
app.setPath(
  'userData',
  app.commandLine.hasSwitch('user-data-dir') ? app.commandLine.getSwitchValue('user-data-dir') : join(app.getPath('appData'), 'claude-hub'),
);
