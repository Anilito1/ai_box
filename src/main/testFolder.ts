import { rm } from 'node:fs/promises';

/**
 * Removes a test's folder, its hubs closed first. Windows refuses while a file in it is open, and a save under way
 * closes its own a moment later: tried again for a few seconds.
 */
export const dropFolder = (dir: string): Promise<void> => rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 50 });
