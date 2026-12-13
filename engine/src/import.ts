// mcp-catalog import: drafts catalog entries from the servers the agents already have, so nothing is
// retyped. It writes a draft file beside the catalog and never changes the catalog or any agent's file.
// It never copies a key: where a file holds one, the draft gets a marked gap and a line saying so.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CREDENTIAL_NAME, catalogPath, loadCatalog, looksSecret, problems } from './catalog.ts';
import type { Catalog, Placement, Server } from './catalog.ts';
import { adapters } from './list.ts';
import type { RawServer } from './adapters/types.ts';

export const GAP = 'FILL-IN'; // not a valid Keychain pointer, so the draft cannot pass the check until it is replaced
const tilde = (p: string) => (p === homedir() ? '~' : p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p);

// Asks the server, with no login, whether it wants one.
async function wantsSignIn(url: string, sse: boolean): Promise<boolean | undefined> {
  try {
    const res = sse
      ? await fetch(url, { headers: { accept: 'text/event-stream' }, signal: AbortSignal.timeout(8000) })
      : await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-catalog-import', version: '0.0.1' } } }),
          signal: AbortSignal.timeout(8000),
        });
    await res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403) return true;
    if (res.ok) return false;
    return undefined;
  } catch {
    return undefined;
  }
}

// A wrapper script that hands Keychain items to a command as environment variables:
//   with-secrets ENVNAME=ITEM [...] -- command [args]
// The Keychain service is read from the `secret` script beside it.
function unwrap(command: string, args: string[]): { command: string; args: string[]; keys: Record<string, string> } | undefined {
  if (basename(command) !== 'with-secrets') return undefined;
  const cut = args.indexOf('--');
  if (cut < 1 || cut === args.length - 1) return undefined;
  let service = GAP;
  try {
    service = /SERVICE_DEFAULT="([A-Za-z0-9._-]+)"/.exec(readFileSync(join(dirname(command), 'secret'), 'utf8'))?.[1] ?? GAP;
  } catch {
    /* leave the gap */
  }
  const keys: Record<string, string> = {};
  for (const pair of args.slice(0, cut)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z0-9._-]+)$/.exec(pair);
    if (!m) return undefined;
    keys[m[1]] = service === GAP ? GAP : `${service}/${m[2]}`;
  }
  return { command: args[cut + 1], args: args.slice(cut + 2), keys };
}

async function convert(raw: RawServer): Promise<{ server: Omit<Server, 'on'>; gaps: string[] }> {
  const e = raw.entry;
  const gaps: string[] = [];
  if (typeof e.url === 'string') {
    const u = new URL(e.url);
    if (u.search) gaps.push('its address carried a query string, which was dropped: check whether it was a key');
    const url = `${u.origin}${u.pathname}`;
    const sse = e.type === 'sse';
    const remote = sse ? { url, transport: 'sse' as const } : { url };
    const headerBlock = (e.headers ?? e.http_headers) as Record<string, unknown> | undefined;
    const keyHeader = headerBlock && Object.keys(headerBlock).find((k) => CREDENTIAL_NAME.test(k));
    if (keyHeader) {
      gaps.push(`a key is written in ${tilde(raw.file)} under header "${keyHeader}". It was not copied. Put it in the Keychain and point "secret" at it`);
      return { server: { remote, login: { kind: 'key', header: keyHeader, secret: GAP } }, gaps };
    }
    if (e.headersHelper !== undefined || e.env_http_headers !== undefined || e.bearer_token_env_var !== undefined) {
      gaps.push(`its key comes from a helper (${e.headersHelper ? tilde(String(e.headersHelper)) : 'an environment variable'}). Fill in which header and which Keychain item`);
      return { server: { remote, login: { kind: 'key', header: 'Authorization', format: 'Bearer {key}', secret: GAP } }, gaps };
    }
    const asked = await wantsSignIn(url, sse);
    if (asked === undefined) gaps.push('could not tell whether it wants a sign-in (it did not answer plainly). Drafted as sign-in: check');
    return { server: { remote, login: asked === false ? { kind: 'none' } : { kind: 'sign-in' } }, gaps };
  }

  let command = String(e.command ?? '');
  let args: string[] = Array.isArray(e.args) ? e.args.map(String) : [];
  const keys: Record<string, string> = {};
  const wrapped = unwrap(command, args);
  if (wrapped) {
    command = wrapped.command;
    args = wrapped.args;
    Object.assign(keys, wrapped.keys);
    if (Object.values(keys).includes(GAP)) gaps.push('its keys come through a wrapper whose Keychain service could not be read. Fill in the Keychain items');
  }
  args = args.map((a, i) => {
    const flagged = /^--?[\w-]*(token|key|secret|password)[\w-]*=/i.test(a) || (i > 0 && /^--?[\w-]*(token|key|secret|password)[\w-]*$/i.test(args[i - 1]));
    if (!flagged && !looksSecret(a)) return tilde(a);
    gaps.push(`argument ${i + 1} looks like a key and was not copied`);
    return GAP;
  });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries((e.env ?? {}) as Record<string, unknown>)) {
    if (CREDENTIAL_NAME.test(k) || looksSecret(String(v))) {
      keys[k] = GAP;
      gaps.push(`a key is written in ${tilde(raw.file)} as ${k}. It was not copied. Put it in the Keychain and point login.env.${k} at it`);
    } else env[k] = tilde(String(v));
  }
  const local = { command: tilde(command), ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) };
  return { server: { local, login: Object.keys(keys).length ? { kind: 'env-keys', env: keys } : { kind: 'none' } }, gaps };
}

export type ImportResult = { draftPath: string; drafted: string[]; skipped: string[]; gaps: Record<string, string[]>; problems: string[] };

export async function runImport(folders: string[], skip: string[]): Promise<ImportResult> {
  let existing: Catalog = { version: 1, callbackPort: 47823, servers: {} };
  try {
    existing = loadCatalog();
  } catch {
    /* no catalog yet: start from an empty one */
  }
  const using = adapters();
  const found = new Map<string, { raws: RawServer[] }>();
  for (const folder of folders.map((f) => realpathSync(f))) {
    for (const adapter of using) {
      for (const raw of adapter.raw(folder)) {
        const slot = found.get(raw.name) ?? { raws: [] };
        if (!slot.raws.some((r) => r.agent === raw.agent && r.where === raw.where)) slot.raws.push(raw);
        found.set(raw.name, slot);
      }
    }
  }
  const draft: Catalog = { version: 1, callbackPort: existing.callbackPort, servers: { ...existing.servers } };
  const drafted: string[] = [];
  const skipped: string[] = [];
  const gaps: Record<string, string[]> = {};
  for (const [name, { raws }] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
    const first = raws[0];
    if (basename(String(first.entry.command ?? '')) === 'mcp-connect' || existing.servers[name]) continue; // already the catalog's
    if (skip.includes(name)) {
      skipped.push(name);
      continue;
    }
    const { server, gaps: g } = await convert(first);
    const defs = new Set(raws.map((r) => JSON.stringify(r.entry)));
    if (defs.size > 1) g.push(`defined ${defs.size} different ways across ${raws.map((r) => `${r.agent} (${r.where === 'everywhere' ? 'everywhere' : tilde(r.where)})`).join(', ')}. The first was used: check`);
    // "on" is one rule for every agent: everywhere if any agent has it everywhere, else every folder any
    // agent has it on in. A folder inside another one in the list is left out, the outer one covers it.
    const live = raws.filter((r) => !r.off);
    const folders = [...new Set(live.map((r) => r.where))];
    const on: Placement = live.some((r) => r.where === 'everywhere') ? 'everywhere' : folders.filter((f) => !folders.some((g) => g !== f && f.startsWith(`${g}/`))).map((f) => tilde(f));
    const same = server.remote ? Object.entries(existing.servers).filter(([, s]) => s.remote?.url.replace(/\/$/, '') === server.remote!.url.replace(/\/$/, '')).map(([n]) => n) : [];
    if (same.length) g.push(`has the same address as ${same.join(' and ')}, already in the catalog. It may be one of them under another name`);
    const prefix = name.split(/[-_]/)[0];
    const group = [...found.keys(), ...Object.keys(existing.servers)].filter((n) => n.split(/[-_]/)[0] === prefix).length > 1 ? prefix[0].toUpperCase() + prefix.slice(1) : undefined;
    draft.servers[name] = { ...(group ? { group } : {}), ...server, on };
    drafted.push(name);
    if (g.length) gaps[name] = g;
  }
  const draftPath = join(dirname(catalogPath()), 'catalog.draft.json');
  writeFileSync(draftPath, `${JSON.stringify(draft, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return { draftPath, drafted, skipped, gaps, problems: problems(JSON.parse(readFileSync(draftPath, 'utf8'))) };
}

export function printImport(r: ImportResult): string {
  const out = [`Drafted ${r.drafted.length} server(s) into ${tilde(r.draftPath)}. The catalog and every agent's files are unchanged.`];
  if (r.skipped.length) out.push(`Left out as asked: ${r.skipped.join(', ')}.`);
  const clean = r.drafted.filter((n) => !r.gaps[n]);
  out.push('', `Complete as drafted (${clean.length}): ${clean.join(', ') || 'none'}`);
  const open = Object.entries(r.gaps);
  if (open.length) {
    out.push('', `Need a look (${open.length}):`);
    for (const [name, lines] of open) out.push(`  ${name}`, ...lines.map((l) => `    - ${l}`));
  }
  out.push('', r.problems.length ? `The draft does not pass the check yet (${r.problems.length} gap(s) to fill):\n  - ${r.problems.join('\n  - ')}` : 'The draft passes the check.');
  return out.join('\n');
}

export const draftExists = () => existsSync(join(dirname(catalogPath()), 'catalog.draft.json'));
