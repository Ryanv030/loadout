import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { CatalogCommandIo } from './sign-ins';

// Run mcp-catalog directly: the binary itself with an argument list, never a shell and never a
// command string. A probe's or status's output is capped and it is killed at
// its limit (both only read). A sign-in runs detached from the request; the
// last 8 KB it writes to stderr is held only so its ending can be put in one
// of a few fixed words (`signInTry`), and it is stopped if it is still there after 6 minutes
// (mcp-catalog itself gives up after 5), then killed 5 seconds later if it
// ignored that.
const MAX_BUFFER = 1024 * 1024;
export const LOGIN_LIMIT_MS = 6 * 60_000;
const STDERR_KEPT = 8 * 1024;

export const mcpCatalogBin = () => process.env.MCP_CATALOG_BIN ?? join(homedir(), '.local/bin/mcp-catalog');

export function catalogEnvironment(env: NodeJS.ProcessEnv) {
  const child = { ...env };
  for (const name of Object.keys(child)) if (name.startsWith('OP_')) delete child[name];
  return child;
}

export const realCatalogCommandIo: CatalogCommandIo = {
  run: (args, { timeoutMs }) =>
    new Promise((resolve, reject) => {
      const child = execFile(mcpCatalogBin(), args, { env: catalogEnvironment(process.env), timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (err, stdout) => {
        if (!err) return resolve({ code: 0, stdout });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: unknown };
        if (e.killed || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ code: -1, stdout: '' });
        if (typeof e.code === 'number') return resolve({ code: e.code, stdout });
        reject(new Error('mcp-catalog could not be run'));
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end();
    }),
  start: (args) => {
    const child = spawn(mcpCatalogBin(), args, { env: catalogEnvironment(process.env), detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    child.stderr?.on('error', () => {});
    const spawned = new Promise<boolean>((resolve) => {
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });
    const done = new Promise<{ code: number; stderr: string }>((resolve) => {
      let hard: ReturnType<typeof setTimeout> | undefined;
      const limit = setTimeout(() => {
        child.kill('SIGTERM');
        hard = setTimeout(() => child.kill('SIGKILL'), 5_000);
        hard.unref();
      }, LOGIN_LIMIT_MS);
      limit.unref();
      const end = (code: number) => {
        clearTimeout(limit);
        clearTimeout(hard);
        resolve({ code, stderr });
      };
      child.once('error', () => end(-1));
      // `close`, not `exit`: by then everything it wrote has been read.
      child.once('close', (code) => end(code ?? -1));
    });
    child.unref();
    return { spawned, done };
  },
};
