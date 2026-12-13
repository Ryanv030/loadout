// Where a server's key comes from. A key in the catalog is a pointer, never a value, written one of two ways:
//   <service>/<item>                                    an item in the macOS Keychain (also written keychain:<service>/<item>)
//   op://<vault id>/<item id>/[<section>/]<field>       an item in 1Password, by permanent ID, so a rename never breaks it
// A 1Password key is not read from 1Password when a server starts. `mcp-catalog keys refresh` reads every one
// the catalog names, once, and keeps a copy in the Keychain (service mcp-catalog-keys), which servers read at
// start. Three rules keep that safe:
//   1. Only allowed vaults. ~/.mcp-catalog/settings.json lists the vault IDs mcp-catalog may read; a pointer
//      into any other vault is refused, at check, at apply and at refresh. IDs, not names: a rename neither
//      breaks nor widens it.
//   2. The list first. Refresh prints every key it is about to read (server, vault, item, field; never a value)
//      and asks before it calls 1Password, so the Touch ID prompt approves a list that was shown.
//   3. Never in the background. Only refresh reads 1Password, and only from a terminal a person types in.
//      A server starting, apply and probe never do.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { catalogPath, loginRefs } from './catalog.ts';
import type { Catalog } from './catalog.ts';
import { kcDeleteFrom, kcExists, kcReadFrom, kcWriteTo } from './keychain.ts';

const ID = '[a-z0-9]{26}';
const PART_NAME = '[A-Za-z0-9_-]{1,40}';
const SAFE = /^[A-Za-z0-9._:-]+$/;
// Same ~4,000-character line limit on `security -i` as store.ts: keep each Keychain write within 3,000 chars.
const PART = 3000;
const MAX_PARTS = 40;
const PARTS_HEAD = /^parts:(\d+):([0-9a-f]{64})$/;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export const OP_REF = new RegExp(`^op://(${ID})/(${ID})/(?:(${PART_NAME})/)?(${PART_NAME})$`);
const KC_REF = /^(?:keychain:)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/;

export type Location = { service: string; item: string };
export type Settings = { allowedVaults: { id: string; name: string }[] };

export const isKeyRef = (ref: string) => OP_REF.test(ref) || KC_REF.test(ref);
export const isOpRef = (ref: string) => OP_REF.test(ref);

export function cacheService(): string {
  const s = process.env.MCP_CATALOG_KEYS_SERVICE ?? 'mcp-catalog-keys';
  if (!SAFE.test(s)) throw new Error('keys: bad Keychain service name');
  return s;
}

// The Keychain item a server reads its key from at start. For a 1Password key, the copy refresh keeps.
export function keyLocation(ref: string): Location {
  const op = OP_REF.exec(ref);
  if (op) return { service: cacheService(), item: op[3] ? `op.${op[1]}.${op[2]}.${op[3]}.${op[4]}` : `op.${op[1]}.${op[2]}.${op[4]}` };
  const kc = KC_REF.exec(ref);
  if (kc) return { service: kc[1], item: kc[2] };
  throw new Error(`not a key pointer: ${ref}`);
}

// One key's value, at the moment a server needs it. A 1Password copy is kept as base64 (split into parts when
// larger than 3,000 chars) so a value with line breaks (a JSON key file) survives the Keychain; a Keychain item
// is read exactly as stored.
export function readLocation(loc: Location, read: (service: string, item: string) => string | undefined = kcReadFrom): string | undefined {
  const v = read(loc.service, loc.item);
  if (v === undefined || loc.service !== cacheService() || !loc.item.startsWith('op.')) return v;
  let b64 = v;
  const head = PARTS_HEAD.exec(v);
  if (head) {
    const count = Number(head[1]);
    if (!Number.isInteger(count) || count < 1 || count > MAX_PARTS) return undefined;
    let joined = '';
    for (let i = 0; i < count; i++) {
      const part = read(loc.service, `${loc.item}.${i}`);
      if (part === undefined) return undefined;
      joined += part;
    }
    if (sha(joined) !== head[2]) return undefined;
    b64 = joined;
  }
  const out = Buffer.from(b64, 'base64').toString('utf8');
  return out === '' ? undefined : out;
}

export const keyPresent = (ref: string) => {
  const loc = keyLocation(ref);
  return kcExists(loc.service, loc.item);
};

// What to do about a key that is not in place, in words.
export const missingNote = (ref: string) => (isOpRef(ref) ? `${ref} (run: mcp-catalog keys refresh)` : ref);

export function settingsPath(): string {
  return process.env.MCP_CATALOG_SETTINGS ?? join(dirname(catalogPath()), 'settings.json');
}

export function loadSettings(path = settingsPath()): Settings {
  if (!existsSync(path)) return { allowedVaults: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${path}: not valid JSON (${(err as Error).message})`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${path}: settings must be a JSON object`);
  const av = (raw as { allowedVaults?: unknown }).allowedVaults;
  if (av !== undefined && !Array.isArray(av)) throw new Error(`${path}: "allowedVaults" must be a list`);
  const list = av ?? [];
  const out: Settings = { allowedVaults: [] };
  for (const v of list) {
    const id = (v as { id?: unknown })?.id;
    const name = (v as { name?: unknown })?.name;
    if (typeof id !== 'string' || !new RegExp(`^${ID}$`).test(id)) throw new Error(`${path}: every allowed vault needs an "id" (26 lower case letters and digits, from: op vault list)`);
    out.allowedVaults.push({ id, name: typeof name === 'string' ? name : id });
  }
  return out;
}

export type OpKey = { server: string; ref: string; vault: string; item: string; section?: string; field: string };

// Every 1Password key the catalog names, with the server that names it.
export function opKeys(catalog: Catalog): OpKey[] {
  const out: OpKey[] = [];
  for (const [server, s] of Object.entries(catalog.servers))
    for (const ref of loginRefs(s.login)) {
      const m = OP_REF.exec(ref);
      if (m) out.push({ server, ref, vault: m[1], item: m[2], ...(m[3] ? { section: m[3] } : {}), field: m[4] });
    }
  return out;
}

export function vaultAllowed(ref: string, settings: Settings): boolean {
  const m = OP_REF.exec(ref);
  return !m || settings.allowedVaults.some((v) => v.id === m[1]);
}

// The 1Password keys that point outside the allowed vaults, in words.
export function vaultProblems(catalog: Catalog, settings: Settings, path = settingsPath()): string[] {
  return opKeys(catalog)
    .filter((k) => !vaultAllowed(k.ref, settings))
    .map((k) => `${k.server}: ${k.ref} is in a 1Password vault mcp-catalog may not read. Allow it in ${path} first`);
}

export type OpReadResult = { ok: true; value: string } | { ok: false; error: string; stop?: boolean };

export type RefreshDeps = {
  opRead: (ref: string) => OpReadResult;
  write: (loc: Location, text: string) => boolean; // true when the copy reads back the same
  has?: (loc: Location) => boolean;
  del?: (loc: Location) => void;
  ask: (question: string) => Promise<boolean>;
  say: (line: string) => void;
};

function writeCached(loc: Location, base64: string, deps: Pick<RefreshDeps, 'write' | 'has' | 'del'>): boolean {
  const cleanup = (from: number) => {
    if (!deps.has || !deps.del) return;
    for (let i = from; deps.has({ service: loc.service, item: `${loc.item}.${i}` }); i++) {
      deps.del({ service: loc.service, item: `${loc.item}.${i}` });
    }
  };
  if (base64.length <= PART) {
    if (!deps.write(loc, base64)) return false;
    cleanup(0);
    return true;
  }
  const parts = Math.ceil(base64.length / PART);
  if (parts > MAX_PARTS) return false;
  for (let i = 0; i < parts; i++) {
    if (!deps.write({ service: loc.service, item: `${loc.item}.${i}` }, base64.slice(i * PART, (i + 1) * PART))) return false;
  }
  if (!deps.write(loc, `parts:${parts}:${sha(base64)}`)) return false;
  cleanup(parts);
  return true;
}

// Reads every 1Password key the catalog names and keeps a copy in the Keychain. Prints the list and asks
// before it reads anything. Returns how many were copied.
export async function refreshKeys(catalog: Catalog, settings: Settings, deps: RefreshDeps): Promise<number> {
  const keys = opKeys(catalog);
  if (!keys.length) {
    deps.say('The catalog names no 1Password keys. Nothing to read.');
    return 0;
  }
  const bad = vaultProblems(catalog, settings);
  if (bad.length) throw new Error(`refused, nothing read:\n  - ${bad.join('\n  - ')}`);
  const vaultName = (id: string) => settings.allowedVaults.find((v) => v.id === id)?.name ?? id;
  const unique = [...new Map(keys.map((k) => [k.ref, k])).values()];
  deps.say(`mcp-catalog will read ${unique.length} key(s) from 1Password and keep a copy in the Keychain (service ${cacheService()}):`);
  for (const k of unique) {
    const users = keys.filter((x) => x.ref === k.ref).map((x) => x.server);
    const field = k.section ? `${k.section}/${k.field}` : k.field;
    deps.say(`  ${users.join(', ')}: vault "${vaultName(k.vault)}", item ${k.item}, field ${field}`);
  }
  if (!(await deps.ask('Read these from 1Password now? [y/N] '))) {
    deps.say('Nothing read.');
    return 0;
  }
  let n = 0;
  const failed: string[] = [];
  for (const k of unique) {
    const res = deps.opRead(k.ref);
    if (!res.ok) {
      failed.push(`${k.ref}: ${res.error}`);
      if (res.stop) break;
      continue;
    }
    if (res.value === '') {
      failed.push(`${k.ref}: 1Password gave an empty value`);
      continue;
    }
    if (writeCached(keyLocation(k.ref), Buffer.from(res.value, 'utf8').toString('base64'), deps)) n++;
    else failed.push(`${k.ref}: the Keychain copy did not read back the same`);
  }
  deps.say(`Copied ${n} of ${unique.length} key(s).`);
  if (failed.length) throw new Error(`not copied:\n  - ${failed.join('\n  - ')}`);
  return n;
}

// The real 1Password and Keychain, for the command.
export const realDeps = (): RefreshDeps => ({
  opRead: (ref) => {
    const r = spawnSync('op', ['read', '--no-newline', ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code;
      return { ok: false, error: code === 'ENOENT' ? '1Password CLI ("op") was not found in PATH' : r.error.message, stop: true };
    }
    if (r.status === 0) return { ok: true, value: r.stdout };
    const line = (r.stderr || '').trim().split('\n')[0]?.trim() || `op exited with status ${r.status}`;
    const stop = /cancel|denied|biometric|not signed in|account is not signed in|authorization/i.test(line);
    return { ok: false, error: line, stop };
  },
  write: (loc, text) => kcWriteTo(loc.service, loc.item, text),
  has: (loc) => kcExists(loc.service, loc.item),
  del: (loc) => kcDeleteFrom(loc.service, loc.item),
  ask: async (question) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('keys refresh reads 1Password, so it runs only in a terminal a person types in. Run it yourself: mcp-catalog keys refresh');
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return /^y(es)?$/i.test((await rl.question(question)).trim());
    } finally {
      rl.close();
    }
  },
  say: (line) => console.log(line),
});
