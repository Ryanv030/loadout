// The shared background bridge. One process for every agent session on this Mac.
// It listens on one local socket per catalog server, inside a folder only this user can open.
// An agent connects through bin/mcp-connect, which costs about 1 MB instead of a whole Node process.
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog, catalogPath, bridged, getServer } from './catalog.ts';
import type { Catalog } from './catalog.ts';
import { startParked, startSession } from './session.ts';
import type { Session } from './session.ts';
import { sharedFor, tuneNetwork, upstream } from './upstream.ts';
import type { Shared } from './upstream.ts';
import { runDir, withLock } from './store.ts';

const IDLE_EXIT_MS = 30 * 60_000;
const srcDir = fileURLToPath(new URL('.', import.meta.url));
const pidFile = () => join(runDir(), 'daemon.pid');
const logFile = () => join(runDir(), 'daemon.log');
export const socketPath = (name: string) => join(runDir(), `${name}.sock`);
// Not a name a catalog server can have (those start with a letter or a digit).
export const PARKED = '_parked';

export function runningPid(): number | undefined {
  try {
    const pid = Number(readFileSync(pidFile(), 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return undefined;
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

// What the code and the catalog looked like when this process started. When either changes, the
// process stops taking new connections and a fresh one takes over, so old code is never left running.
function codeStamp(): string {
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts')).map((f) => join(srcDir, f));
  return files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('|');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Start the background process if it is not running, and wait until it is listening. Safe to call from
// many agents at the same moment: one of them starts it, the rest wait for it.
export async function ensureDaemon(): Promise<number> {
  const first = runningPid();
  if (first) return first;
  return withLock('daemon-start', async () => {
    const again = runningPid();
    if (again) return again;
    try {
      unlinkSync(pidFile());
    } catch {
      /* none */
    }
    const out = openSync(logFile(), 'a', 0o600);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(srcDir, 'cli.ts'), 'daemon', 'run'], {
      detached: true, // its own session, so an agent shutting down cannot take it with it
      stdio: ['ignore', out, out],
      env: { ...process.env },
    });
    child.unref();
    for (let i = 0; i < 100; i++) {
      const pid = runningPid();
      if (pid) return pid;
      await sleep(50);
    }
    throw new Error(`the shared bridge did not start. See ${logFile()}`);
  });
}

export async function stopDaemon(): Promise<boolean> {
  const pid = runningPid();
  if (!pid) return false;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 60 && runningPid() === pid; i++) await sleep(50);
  return true;
}

export async function runDaemon(): Promise<void> {
  tuneNetwork();
  const log = (line: string) => console.error(`${new Date().toISOString()} ${line}`);
  console.log = (...args: unknown[]) => console.error(...args);
  const startedWith = codeStamp();
  const listeners = new Map<string, Server>();
  // One login per server, shared by every connection to it.
  const logins = new Map<string, { made: string; shared: Shared }>();
  const sessions = new Set<Session>();
  let retiring = false;
  let idleSince = Date.now();
  let catalogSeen = '';

  const upstreamFor = (catalog: Catalog, name: string) => {
    const server = getServer(catalog, name);
    const made = JSON.stringify(server);
    let have = logins.get(name);
    if (!have || have.made !== made) {
      have = { made, shared: sharedFor(name, server, catalog.callbackPort, (line) => log(`[${name}] ${line}`)) };
      logins.set(name, have);
    }
    return upstream(name, server, have.shared);
  };

  const onConnection = (name: string, socket: Socket) => {
    idleSince = Date.now();
    let session: Session | undefined;
    socket.on('error', () => socket.destroy());
    void (async () => {
      try {
        session = name === PARKED ? await startParked(socket, socket, log) : await startSession(name, upstreamFor(loadCatalog(), name), socket, socket, (line) => log(`[${name}] ${line}`));
        sessions.add(session);
        await session.closed;
      } catch (err) {
        log(`[${name}] connection failed: ${(err as Error).message}`);
      } finally {
        if (session) sessions.delete(session);
        socket.destroy();
        idleSince = Date.now();
        if (retiring && sessions.size === 0) process.exit(0);
      }
    })();
  };

  const listenOn = (name: string) => {
    const path = socketPath(name);
    try {
      unlinkSync(path);
    } catch {
      /* none left over */
    }
    const server = createServer((socket) => onConnection(name, socket));
    server.on('error', (e) => log(`[${name}] socket error: ${e.message}`));
    server.listen(path, () => chmodSync(path, 0o600));
    listeners.set(name, server);
  };

  // One socket per server in the catalog. Called at start and whenever the catalog file changes.
  const syncListeners = () => {
    // The socket for local servers switched off for their thread. It does not depend on the catalog.
    if (!listeners.has(PARKED)) listenOn(PARKED);
    let catalog: Catalog;
    try {
      const stamp = String(statSync(catalogPath()).mtimeMs);
      if (stamp === catalogSeen) return;
      catalog = loadCatalog();
      catalogSeen = stamp;
    } catch (err) {
      log(`catalog could not be read, keeping the servers already open: ${(err as Error).message}`);
      return;
    }
    for (const [name, server] of listeners) {
      if (name === PARKED || bridged(catalog)[name]) continue;
      server.close();
      listeners.delete(name);
      logins.delete(name);
      try {
        unlinkSync(socketPath(name));
      } catch {
        /* gone */
      }
      log(`[${name}] removed from the catalog, socket closed`);
    }
    for (const name of Object.keys(bridged(catalog))) {
      if (!listeners.has(name)) listenOn(name);
    }
  };

  const stopListening = () => {
    for (const [name, server] of listeners) {
      server.close();
      try {
        unlinkSync(socketPath(name));
      } catch {
        /* gone */
      }
    }
    listeners.clear();
    try {
      if (Number(readFileSync(pidFile(), 'utf8')) === process.pid) unlinkSync(pidFile());
    } catch {
      /* gone */
    }
  };

  // Retire: stop taking new connections now, leave when the open ones finish.
  const retire = (why: string) => {
    if (retiring) return;
    retiring = true;
    log(`retiring: ${why}. ${sessions.size} open connection(s) will finish here`);
    stopListening();
    if (sessions.size === 0) process.exit(0);
  };

  const stopNow = async () => {
    retiring = true;
    stopListening();
    await Promise.race([Promise.all([...sessions].map((s) => s.close())), sleep(2500)]);
    process.exit(0);
  };

  process.on('SIGTERM', () => void stopNow());
  process.on('SIGINT', () => void stopNow());
  process.on('SIGHUP', () => syncListeners());
  process.on('uncaughtException', (e) => log(`uncaught: ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log(`unhandled: ${(e as Error)?.stack ?? e}`));

  syncListeners();
  // The process id file is written last: a waiting agent reads it as "the sockets are ready".
  await sleep(30);
  writeFileSync(pidFile(), String(process.pid), { mode: 0o600 });
  log(`started, pid ${process.pid}, servers: ${[...listeners.keys()].join(', ') || 'none'}`);

  setInterval(() => {
    if (retiring) return;
    let now = '';
    try {
      now = codeStamp();
    } catch {
      return;
    }
    if (now !== startedWith) return retire('the code changed');
    if (!existsSync(pidFile())) return retire('the process id file is gone');
    syncListeners();
    if (sessions.size === 0 && Date.now() - idleSince > IDLE_EXIT_MS) retire('no connections for 30 minutes');
  }, 5_000);
}
