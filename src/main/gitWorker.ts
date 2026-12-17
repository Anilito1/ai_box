// Utility process of the repo panel's reads (gitReader.ts). Forking git from the hub's main process stalls its
// thread for a few milliseconds each time, the bigger the process the longer; forking from this small one does not.
import { execFile } from 'node:child_process';
import type { GitJobResult, GitWorkerMessage } from './gitReader';

let env: NodeJS.ProcessEnv | undefined;

process.parentPort.on('message', ({ data }: { data: GitWorkerMessage }) => {
  if ('env' in data) {
    env = data.env;
    return;
  }
  const { id } = data;
  try {
    execFile('git', data.argv, { env, timeout: data.timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const result: GitJobResult = { id, stdout, stderr, error: err ? { code: err.code, killed: err.killed } : null };
      process.parentPort.postMessage(result);
    });
  } catch (err) {
    // An argument execFile refuses (a NUL in a path) fails that read only, not the process.
    const result: GitJobResult = { id, stdout: '', stderr: '', error: { code: (err as NodeJS.ErrnoException).code } };
    process.parentPort.postMessage(result);
  }
});
