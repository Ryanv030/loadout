// Per-thread switches. A thread is one agent conversation, named by the app that runs it (T3 Code sets
// T3CODE_THREAD_ID). A thread starts with every server its agent was given; this file records only what
// was switched off or back on for that one thread. The shared bridge reads it, so the switch works the
// same in every agent.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { service } from './keychain.ts';

export const THREAD_ID = /^[A-Za-z0-9_-]{1,80}$/;
// The variables that name a thread. An agent that does not hand its environment to the servers it starts
// (Codex) is told to pass exactly these.
export const THREAD_ENV = ['T3CODE_THREAD_ID', 'MCP_CATALOG_THREAD'];
// The first line bin/mcp-connect sends, before the agent's own messages. Never passed on to a server.
export const HELLO = 'notifications/mcp-catalog/hello';

type ThreadFile = { v: 1; servers: Record<string, 'on' | 'off'> };

export function threadsDir(): string {
  const d = process.env.MCP_CATALOG_THREADS_DIR ?? join(homedir(), `.${service()}`, 'threads');
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

// The name a thread is filed under. An app may name a thread with other characters (T3 Code names a thread
// started by its command `mcp:<uuid>`): each byte outside the set is read as `_`, the same way bin/mcp-connect
// does it. A name over 80 characters is no thread at all (the helper threads a thread starts have those).
export function threadName(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const name = Array.from(Buffer.from(id, 'utf8'), (b) => (/[A-Za-z0-9_-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '_')).join('');
  return THREAD_ID.test(name) ? name : undefined;
}

// The thread a command or a connection started in, when the app that started it says so.
export function threadFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  // An empty MCP_CATALOG_THREAD counts as not set, as it does in bin/mcp-connect.
  return threadName(env.MCP_CATALOG_THREAD || env.T3CODE_THREAD_ID);
}

const fileOf = (thread: string) => {
  if (!THREAD_ID.test(thread)) throw new Error('not a thread id (letters, digits, - and _ only)');
  return join(threadsDir(), `${thread}.json`);
};

export function readThread(thread: string): ThreadFile {
  try {
    const raw = JSON.parse(readFileSync(fileOf(thread), 'utf8')) as ThreadFile;
    if (raw?.v === 1 && raw.servers && typeof raw.servers === 'object') return raw;
  } catch {
    /* no file: nothing was switched for this thread */
  }
  return { v: 1, servers: {} };
}

// Changes whenever the thread's switches change. Cheap enough to ask every second.
export function threadStamp(thread: string): number {
  try {
    return statSync(fileOf(thread)).mtimeMs;
  } catch {
    return 0;
  }
}

export const serverOn = (thread: string, server: string) => readThread(thread).servers[server] !== 'off';

function save(thread: string, file: ThreadFile): void {
  const path = fileOf(thread);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path); // whole file or nothing: the bridge never reads half a write
}

export function setSwitch(thread: string, server: string, to: 'on' | 'off'): void {
  const file = readThread(thread);
  file.servers[server] = to;
  save(thread, file);
}

// A starting set: every server named is on, every other one given is off.
export function setOnly(thread: string, on: string[], everyServer: string[]): void {
  save(thread, { v: 1, servers: Object.fromEntries(everyServer.map((n) => [n, on.includes(n) ? 'on' : 'off'])) });
}

// Back to "every server its agent was given is on".
export function clearThread(thread: string): void {
  save(thread, { v: 1, servers: {} });
}

// What the bridge has seen of a thread: when it last connected, from which folder, to which servers.
// Names and times only. This is what a screen lists threads from.
export type Seen = { thread: string; last: string; folder?: string; session?: string; servers: string[] };
const seenDir = () => {
  const d = join(threadsDir(), 'seen');
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
};
// One writer at a time per record. An agent starts all its servers in the same moment, the local ones each
// in their own process, and every one of them adds itself here: without this, one write would undo another.
// It waits at most a second and a half, then goes on without the lock: this is a record for a screen.
function oneAtATime(path: string, work: () => void): void {
  const lock = `${path}.lock`;
  const until = Date.now() + 1500;
  let held = false;
  for (;;) {
    try {
      mkdirSync(lock);
      held = true;
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 5000) rmdirSync(lock); // left behind by a process that died
      } catch {
        /* gone already */
      }
      if (Date.now() > until) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    work();
  } finally {
    if (held) {
      try {
        rmdirSync(lock);
      } catch {
        /* gone already */
      }
    }
  }
}
export function noteSeen(thread: string, server: string, folder?: string, session?: string): void {
  if (!THREAD_ID.test(thread)) return;
  const path = join(seenDir(), `${thread}.json`);
  try {
    oneAtATime(path, () => {
      let rec: Seen = { thread, last: '', servers: [] };
      try {
        rec = JSON.parse(readFileSync(path, 'utf8')) as Seen;
      } catch {
        /* first time */
      }
      rec.thread = thread;
      rec.last = new Date().toISOString();
      if (folder) rec.folder = folder;
      if (session && THREAD_ID.test(session)) rec.session = session;
      if (!Array.isArray(rec.servers)) rec.servers = [];
      if (!rec.servers.includes(server)) rec.servers.push(server);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(rec) + '\n', { mode: 0o600 });
      renameSync(tmp, path);
    });
  } catch {
    /* a record for a screen, never worth failing a connection over */
  }
}
export function seenThreads(): Seen[] {
  const out: Seen[] = [];
  for (const f of readdirSync(seenDir())) {
    if (!f.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(readFileSync(join(seenDir(), f), 'utf8')) as Seen);
    } catch {
      /* skip a broken record */
    }
  }
  return out.sort((a, b) => b.last.localeCompare(a.last));
}
// Forget threads not seen for this many days: their switch file and their record.
export function forgetOld(days: number): number {
  const before = new Date(Date.now() - days * 86_400_000).toISOString();
  let n = 0;
  for (const s of seenThreads()) {
    if (s.last >= before || !THREAD_ID.test(s.thread)) continue;
    rmSync(join(seenDir(), `${s.thread}.json`), { force: true });
    rmSync(fileOf(s.thread), { force: true });
    n++;
  }
  return n;
}
