// The saved login for one server: the client registration and the tokens. Kept in the Keychain.
// Discovery results are not secret and are kept in a cache file.
import { createHash } from 'node:crypto';
import { mkdirSync, rmdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { kcRead, kcWrite, kcDelete, service } from './keychain.ts';

export type StoredTokens = { access_token: string; token_type: string; refresh_token?: string; expires_in?: number; scope?: string; issuer?: string; [k: string]: unknown };
export type LoginRecord = { v: 1; client?: Record<string, unknown>; tokens?: StoredTokens; expiresAt?: number; savedAt?: number };

function cacheDir(sub: string): string {
  const d = join(homedir(), 'Library', 'Caches', service(), sub);
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

// Where the shared bridge keeps its sockets, its process id and its log. Only this user may open it.
export function runDir(): string {
  // Short on purpose: macOS allows about 100 characters for a socket's full path.
  const d = process.env.MCP_CATALOG_RUN_DIR ?? join(homedir(), `.${service()}`, 'run');
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

// A small file that changes whenever a saved login changes. Reading it costs nothing, so a long-running
// process checks it and goes back to the Keychain only when the login really changed.
const stampFile = (name: string) => join(cacheDir('stamps'), name);
export function stampOf(name: string): string {
  try {
    return readFileSync(stampFile(name), 'utf8');
  } catch {
    return '';
  }
}
function bumpStamp(name: string): void {
  writeFileSync(stampFile(name), randomBytes(8).toString('hex'), { mode: 0o600 });
}

// The Keychain tool takes about 4,000 characters on one input line, so a record is saved in parts:
// "<name>.0", "<name>.1", ... hold the text, and "<name>" holds how many parts and a checksum.
// A reader that catches a write half way sees a checksum that does not match, and reads again.
const PART = 3000;
type Head = { parts: number; sha: string };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const unb64 = (text: string) => Buffer.from(text, 'base64').toString('utf8');
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function readOnce(name: string): { rec?: LoginRecord; torn: boolean } {
  const headRaw = kcRead(name);
  if (!headRaw) return { torn: false };
  let head: Head;
  try {
    head = JSON.parse(unb64(headRaw)) as Head;
  } catch {
    return { torn: false };
  }
  if (!Number.isInteger(head.parts) || head.parts < 1 || head.parts > 40) return { torn: false };
  let text = '';
  for (let i = 0; i < head.parts; i++) {
    const part = kcRead(`${name}.${i}`);
    if (part === undefined) return { torn: true };
    text += part;
  }
  if (sha(text) !== head.sha) return { torn: true };
  try {
    const rec = JSON.parse(unb64(text)) as LoginRecord;
    return { rec: rec && rec.v === 1 ? rec : undefined, torn: false };
  } catch {
    return { torn: false };
  }
}

export function readRecord(name: string): LoginRecord | undefined {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = readOnce(name);
    if (!r.torn) return r.rec;
    pause(60);
  }
  return undefined;
}

// Call inside withLock: two writers at once would mix their parts.
export function writeRecord(name: string, rec: LoginRecord): void {
  const text = b64(JSON.stringify(rec));
  const parts = Math.max(1, Math.ceil(text.length / PART));
  for (let i = 0; i < parts; i++) kcWrite(`${name}.${i}`, text.slice(i * PART, (i + 1) * PART));
  kcWrite(name, b64(JSON.stringify({ parts, sha: sha(text) } satisfies Head)));
  for (let i = parts; kcRead(`${name}.${i}`) !== undefined; i++) kcDelete(`${name}.${i}`);
  bumpStamp(name);
}

export function deleteRecord(name: string): void {
  kcDelete(name);
  for (let i = 0; kcRead(`${name}.${i}`) !== undefined; i++) kcDelete(`${name}.${i}`);
  bumpStamp(name);
}

export function readDiscovery(name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(cacheDir('discovery'), `${name}.json`), 'utf8'));
  } catch {
    return undefined;
  }
}

export function writeDiscovery(name: string, state: unknown): void {
  writeFileSync(join(cacheDir('discovery'), `${name}.json`), JSON.stringify(state), { mode: 0o600 });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One process at a time may change a server's saved login. A lock older than 30 seconds is taken over.
export async function withLock<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
  const lock = join(cacheDir('locks'), `${name}.lock`);
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock);
      } catch {
        /* the other holder just released it */
      }
      if (Date.now() > deadline) throw new Error(`could not get the login lock for ${name}`);
      await sleep(40 + Math.random() * 60);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      /* already gone */
    }
  }
}
