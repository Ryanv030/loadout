// mcp-catalog bridge <name>: one connection in its own process. The shared background bridge
// (daemon.ts) is what agents normally use; this stays for tests and as the fallback when it cannot start.
import { loadCatalog, getServer } from './catalog.ts';
import { startSession } from './session.ts';
import { threadFromEnv } from './threads.ts';
import { sharedFor, tuneNetwork, upstream } from './upstream.ts';

export async function bridge(name: string): Promise<void> {
  tuneNetwork();
  // Standard output carries the protocol. Nothing else may write to it.
  console.log = (...args: unknown[]) => console.error(...args);
  const log = (line: string) => console.error(`[mcp-catalog ${name}] ${line}`);
  const catalog = loadCatalog();
  const server = getServer(catalog, name);
  const session = await startSession(name, upstream(name, server, sharedFor(name, server, catalog.callbackPort, log)), process.stdin, process.stdout, log, { thread: threadFromEnv(), folder: process.cwd(), free: process.env.MCP_CATALOG_PROBE === '1' });
  process.on('SIGTERM', () => void session.close());
  process.on('SIGINT', () => void session.close());
  log('ready');
  await session.closed;
  process.exit(0);
}
