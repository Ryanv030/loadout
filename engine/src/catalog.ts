// The catalog: the one place a server is described. What it is, how it logs in, and where it is on.
// It is the user's own data, so it lives outside this repo, at ~/.mcp-catalog/catalog.json.
// It never holds a secret: a key is a pointer, to a Keychain item (<service>/<item>) or to a 1Password item
// (op://<vault id>/<item id>/<field>, see src/keys.ts), and loading refuses anything else.
//
// {
//   "version": 1,
//   "callbackPort": 47823,
//   "servers": {
//     "<name>": {
//       "group": "Linear",                       optional: what it belongs to, for grouping
//       "tags": ["tickets", "work"],              optional: the jobs it is for. Lower case words; mcp-catalog tags lists them
//       "note": "plain words",                   optional
//       "remote": { "url": "https://...", "transport": "http" | "sse" }     one of remote / local
//       "local":  { "command": "npx", "args": [...], "env": { "NAME": "plain value" } }
//       "login":  { "kind": "none" }
//               | { "kind": "sign-in", "hint": "...", "expect": { "tool": "...", "contains": "..." }, "profile": "...", "scope": "...", "clientName": "..." }   remote only
//                 ("profile": the Dia profile the sign-in page opens in; without it, the default browser decides)
//                 ("scope": what the sign-in asks for, in place of what the server lists. A server that lists only
//                  its own scope gives no refresh token, so its login lapses within the hour: name the server's
//                  scope and "offline_access" here, e.g. "openid offline_access". After adding or changing it, sign in
//                  again with `mcp-catalog login <name> --force --new-client`: a saved login keeps the scope it got)
//                 ("clientName": the app name the sign-in registers with, in place of "mcp-catalog (local bridge)".
//                  For a server that lets only apps it knows register, e.g. Meta Ads takes a name with "Claude"
//                  in it. After adding or changing it, sign in with `mcp-catalog login <name> --force --new-client`)
//                 ("client": { "id": "<keychain service>/<item>", "secret": "<keychain service>/<item>" }: an app made
//                  ahead of time on the sign-in server, for a server that lets no app register itself, such as
//                  Google's. The sign-in uses it in place of registering one. Both halves stay in the Keychain)
//                 ("authParams": { "access_type": "offline", ... }: extra fields the sign-in page is opened with.
//                  Google gives a refresh token only with access_type=offline. The fields the sign-in itself sets
//                  (client_id, redirect_uri, scope, state and the like) cannot be named here)
//               | { "kind": "key", "header": "Authorization", "format": "Bearer {key}", "secret": "<keychain service>/<item>" }   remote only
//               | { "kind": "env-keys", "env": { "ENV_NAME": "<keychain service>/<item>" } }             local only
//                 (any "<keychain service>/<item>" above can be "op://<vault id>/<item id>/<field>" instead: a key kept in
//                  1Password. `mcp-catalog keys refresh` copies it into the Keychain; see src/keys.ts)
//       "on": "everywhere" | ["~/Code/some/folder", ...]     one rule, the same for every agent. A folder means it
//                                                             and everything under it. [] is off.
//                                                             Every agent holds a pointer to every server; the bridge
//                                                             and the launcher apply this rule to the folder a session
//                                                             runs in.
//       "except": ["~/Code/some/folder/inside", ...]         optional: folders where the server is off although
//                                                             "on" covers them. Each covers itself and everything
//                                                             under it. Absent or [] means no exception.
//   A local.env value written as ${NAME} is not a value: it means "take NAME from the session that starts it".
//     }
//   }
// }
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isKeyRef, keyLocation } from './keys.ts';

export const AGENTS = ['claude-code', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENTS)[number];

export type Login =
  | { kind: 'none' }
  | { kind: 'sign-in'; hint?: string; expect?: { tool: string; contains: string }; profile?: string; scope?: string; clientName?: string; client?: { id: string; secret: string }; authParams?: Record<string, string> }
  | { kind: 'key'; header: string; format?: string; secret: string }
  | { kind: 'env-keys'; env: Record<string, string> };

export type Server = {
  group?: string;
  tags?: string[];
  note?: string;
  remote?: { url: string; transport?: 'http' | 'sse' };
  local?: { command: string; args?: string[]; env?: Record<string, string> };
  login: Login;
  on: Placement;
  except?: string[];
};
export type Placement = 'everywhere' | string[];

export type Catalog = { version: 1; callbackPort: number; servers: Record<string, Server> };

// What the bridge and the sign-in code need to know about a remote server they serve.
// `key` is set for a server that logs in with a Keychain key; a sign-in server has none.
export type ServerEntry = {
  url: string;
  transport: 'http' | 'sse';
  login: 'none' | 'sign-in' | 'key';
  note?: string;
  signInHint?: string;
  signInProfile?: string;
  signInScope?: string;
  signInClientName?: string;
  // An app made ahead of time on the sign-in server, for a server such as Google's that lets no app
  // register itself. Both halves are Keychain pointers, read only when a sign-in or renewal needs them.
  signInClient?: { id: { service: string; item: string }; secret: { service: string; item: string } };
  // Extra fields the sign-in page is opened with, such as Google's access_type=offline.
  signInParams?: Record<string, string>;
  expect?: { tool: string; contains: string };
  key?: { header: string; format: string; service: string; item: string };
};

const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// OAuth scope names (RFC 6749 3.3), separated by single spaces.
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+)*$/;
const TAG = /^[a-z0-9][a-z0-9-]{0,30}$/;
// Fields the sign-in sets itself, which "authParams" may not change.
const OWN_AUTH_PARAMS = ['response_type', 'client_id', 'client_secret', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'resource'];
const AUTH_PARAM = /^[a-z][a-z0-9_]{0,39}$/;
export const CREDENTIAL_NAME = /authorization|api[-_]?key|token|secret|password|cookie/i;

export function catalogPath(): string {
  return process.env.MCP_CATALOG_FILE ?? join(homedir(), '.mcp-catalog', 'catalog.json');
}

export const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

// A plain value that is shaped like a secret, whatever it is named. Returns why, or nothing.
export function looksSecret(value: string): string | undefined {
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}$/.test(value.trim())) return /:\/\/[^/\s:@]+:[^/\s@]+@/.test(value) ? 'holds an address with a password in it' : undefined;
  if (/:\/\/[^/\s:@]+:[^/\s@]+@/.test(value)) return 'holds an address with a password in it';
  if (/^(sk|pk|rk|ghp|gho|xox[abps]|shp(at|ss)|sb_secret)[-_][A-Za-z0-9_-]{16,}/.test(value) || /^eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./.test(value)) return 'is shaped like an access key';
  return undefined;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

// A folder as the disk has it, so two spellings of one folder compare equal. A folder that is not there
// is compared as written.
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

// Does the listed folder `f` (as the catalog writes it) cover the full path `here`: is `here` that folder
// or somewhere under it? Both are compared as the disk has them.
function covers(f: string, here: string): boolean {
  const at = real(expandHome(f));
  const is = real(here);
  return is === at || is.startsWith(at.endsWith('/') ? at : `${at}/`);
}

// Every problem in the file, in plain words. An empty list means the catalog is sound.
// Unknown fields are problems too: a misspelt field would otherwise be ignored in silence.
export function problems(raw: unknown): string[] {
  const out: string[] = [];
  const only = (where: string, obj: Obj, allowed: string[]) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) out.push(`${where}: unknown field "${k}" (allowed: ${allowed.join(', ')})`);
  };
  if (!isObj(raw)) return ['the catalog must be one JSON object'];
  only('catalog', raw, ['version', 'callbackPort', 'servers']);
  if (raw.version !== 1) out.push('catalog: "version" must be 1');
  if (!Number.isInteger(raw.callbackPort) || (raw.callbackPort as number) < 1024 || (raw.callbackPort as number) > 65535) out.push('catalog: "callbackPort" must be a whole number from 1024 to 65535');
  if (!isObj(raw.servers)) return [...out, 'catalog: "servers" must be an object'];

  for (const [name, s] of Object.entries(raw.servers)) {
    const at = `server "${name}"`;
    if (!NAME.test(name)) out.push(`${at}: the name may hold lower case letters, digits, - and _ only, 63 at most`);
    if (!isObj(s)) {
      out.push(`${at}: must be an object`);
      continue;
    }
    only(at, s, ['group', 'tags', 'note', 'remote', 'local', 'login', 'on', 'except']);
    if (s.group !== undefined && !isStr(s.group)) out.push(`${at}: "group" must be text`);
    if (s.tags !== undefined) {
      if (!Array.isArray(s.tags)) out.push(`${at}: "tags" must be a list`);
      else {
        for (const t of s.tags) if (typeof t !== 'string' || !TAG.test(t)) out.push(`${at}: tag "${String(t)}" may hold lower case letters, digits and - only, 31 at most`);
        if (new Set(s.tags).size !== s.tags.length) out.push(`${at}: a tag is listed twice`);
      }
    }
    if (s.note !== undefined && !isStr(s.note)) out.push(`${at}: "note" must be text`);
    if ((s.remote === undefined) === (s.local === undefined)) out.push(`${at}: needs exactly one of "remote" or "local"`);

    if (s.remote !== undefined) {
      if (!isObj(s.remote)) out.push(`${at}: "remote" must be an object`);
      else {
        only(`${at} remote`, s.remote, ['url', 'transport']);
        try {
          const u = new URL(String(s.remote.url));
          // Plain http only reaches a program on this Mac, where nothing crosses a network.
          const onThisMac = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
          if (u.protocol !== 'https:' && !onThisMac) out.push(`${at}: the address must use https`);
          if (u.username || u.password) out.push(`${at}: the address must not carry a user name or password`);
          if (u.search) out.push(`${at}: the address must not carry a query string (a key belongs in "login")`);
        } catch {
          out.push(`${at}: "remote.url" is not a web address`);
        }
        if (s.remote.transport !== undefined && s.remote.transport !== 'http' && s.remote.transport !== 'sse') out.push(`${at}: "remote.transport" must be "http" or "sse"`);
      }
    }
    if (s.local !== undefined) {
      if (!isObj(s.local)) out.push(`${at}: "local" must be an object`);
      else {
        only(`${at} local`, s.local, ['command', 'args', 'env']);
        if (!isStr(s.local.command)) out.push(`${at}: "local.command" must be text`);
        if (s.local.args !== undefined && !(Array.isArray(s.local.args) && s.local.args.every((a) => typeof a === 'string'))) out.push(`${at}: "local.args" must be a list of text`);
        else for (const [i, a] of ((s.local.args ?? []) as string[]).entries()) if (looksSecret(a)) out.push(`${at}: argument ${i + 1} ${looksSecret(a)}. A key never goes in the catalog`);
        if (s.local.env !== undefined) {
          if (!isObj(s.local.env)) out.push(`${at}: "local.env" must be an object`);
          else
            for (const [k, v] of Object.entries(s.local.env)) {
              if (!ENV_NAME.test(k)) out.push(`${at}: "${k}" is not a valid environment name`);
              if (typeof v !== 'string') out.push(`${at}: local.env "${k}" must be text`);
              else if (looksSecret(v)) out.push(`${at}: local.env "${k}" ${looksSecret(v)}. A key never goes in the catalog`);
              if (CREDENTIAL_NAME.test(k)) out.push(`${at}: local.env "${k}" is named like a key. A key never goes in the catalog: put it in login as { "kind": "env-keys", "env": { "${k}": "<keychain service>/<item>" } }`);
            }
        }
      }
    }

    if (!isObj(s.login) || !isStr(s.login.kind)) out.push(`${at}: "login" needs a "kind": none, sign-in, key or env-keys`);
    else {
      const l = s.login;
      const remote = s.remote !== undefined;
      if (l.kind === 'none') only(`${at} login`, l, ['kind']);
      else if (l.kind === 'sign-in') {
        only(`${at} login`, l, ['kind', 'hint', 'expect', 'profile', 'scope', 'clientName', 'client', 'authParams']);
        if (!remote) out.push(`${at}: a "sign-in" login is for a remote server`);
        if (l.hint !== undefined && !isStr(l.hint)) out.push(`${at}: login "hint" must be text`);
        if (l.profile !== undefined && !(isStr(l.profile) && l.profile.length <= 80 && !/[\u0000-\u001f\u007f]/.test(l.profile))) out.push(`${at}: login "profile" must be a browser profile name (text, at most 80 characters)`);
        if (l.scope !== undefined && !(isStr(l.scope) && l.scope.length <= 2000 && SCOPE.test(l.scope))) out.push(`${at}: login "scope" must be scope names separated by single spaces`);
        if (l.clientName !== undefined && !(isStr(l.clientName) && l.clientName.trim().length > 0 && l.clientName.length <= 80 && !/[\u0000-\u001f\u007f]/.test(l.clientName))) out.push(`${at}: login "clientName" must be an app name (text, at most 80 characters)`);
        if (l.client !== undefined) {
          if (!isObj(l.client)) out.push(`${at}: login "client" must be { "id": "<service>/<item>", "secret": "<service>/<item>" }`);
          else {
            only(`${at} login client`, l.client, ['id', 'secret']);
            for (const half of ['id', 'secret'] as const)
              if (!isStr(l.client[half]) || !isKeyRef(String(l.client[half]))) out.push(`${at}: login client "${half}" must point at a key (${KEY_FORMS}), never hold the value itself`);
          }
          if (l.clientName !== undefined) out.push(`${at}: login "clientName" names the app a sign-in registers, and a "client" made ahead of time registers none. Keep one`);
        }
        if (l.authParams !== undefined) {
          if (!isObj(l.authParams)) out.push(`${at}: login "authParams" must be an object of names and text values`);
          else
            for (const [k, v] of Object.entries(l.authParams)) {
              if (!AUTH_PARAM.test(k)) out.push(`${at}: login authParams "${k}" is not a field name (lower case letters, digits and _)`);
              else if (OWN_AUTH_PARAMS.includes(k)) out.push(`${at}: login authParams "${k}" is set by the sign-in itself and cannot be named here`);
              if (!(isStr(v) && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v))) out.push(`${at}: login authParams "${k}" must be text, at most 200 characters`);
              else if (looksSecret(v)) out.push(`${at}: login authParams "${k}" ${looksSecret(v)}. A key never goes in the catalog`);
            }
        }
        if (l.expect !== undefined && !(isObj(l.expect) && isStr(l.expect.tool) && isStr(l.expect.contains) && Object.keys(l.expect).length === 2)) out.push(`${at}: login "expect" needs exactly "tool" and "contains"`);
      } else if (l.kind === 'key') {
        only(`${at} login`, l, ['kind', 'header', 'format', 'secret']);
        if (!remote) out.push(`${at}: a "key" login is for a remote server. A local server takes "env-keys"`);
        if (!isStr(l.header) || !/^[A-Za-z0-9-]+$/.test(String(l.header))) out.push(`${at}: login "header" must be a header name`);
        if (l.format !== undefined && !(isStr(l.format) && l.format.includes('{key}'))) out.push(`${at}: login "format" must contain {key}`);
        if (!isStr(l.secret) || !isKeyRef(String(l.secret))) out.push(`${at}: login "secret" must point at a key (${KEY_FORMS}), never hold the key itself`);
      } else if (l.kind === 'env-keys') {
        only(`${at} login`, l, ['kind', 'env']);
        if (remote) out.push(`${at}: an "env-keys" login is for a local server`);
        if (!isObj(l.env) || Object.keys(l.env).length === 0) out.push(`${at}: login "env" must name at least one environment variable`);
        else
          for (const [k, v] of Object.entries(l.env)) {
            if (!ENV_NAME.test(k)) out.push(`${at}: "${k}" is not a valid environment name`);
            if (!isStr(v) || !isKeyRef(String(v))) out.push(`${at}: login env "${k}" must point at a key (${KEY_FORMS}), never hold the key itself`);
            if (isObj(s.local) && isObj(s.local.env) && k in s.local.env) out.push(`${at}: "${k}" is set both as a plain value and as a key`);
          }
      } else out.push(`${at}: login kind "${String(l.kind)}" is not one of none, sign-in, key, env-keys`);
    }

    // A list of folders, held to one set of rules wherever it appears. Returns the folders that pass, so a
    // later rule only looks at sound ones.
    const checkFolders = (where: string, v: unknown[]): string[] => {
      const seen = new Set<string>();
      const sound: string[] = [];
      for (const f of v) {
        if (!isStr(f) || !(f.startsWith('/') || f === '~' || f.startsWith('~/'))) out.push(`${where}: folder "${String(f)}" must start with / or ~/`);
        else if (f.length > 1 && f.endsWith('/')) out.push(`${where}: folder "${f}" must not end with /`);
        else if (seen.has(expandHome(f))) out.push(`${where}: folder "${f}" is listed twice`);
        else {
          seen.add(expandHome(f));
          sound.push(f);
        }
      }
      // A folder inside another listed folder adds nothing, and hides which one is meant.
      for (const x of seen) for (const y of seen) if (x !== y && x.startsWith(`${y}/`)) out.push(`${where}: folder "${x}" is already covered by "${y}"`);
      return sound;
    };
    let on: Placement | undefined;
    if (isObj(s.on)) out.push(`${at}: "on" is one rule for every agent: "everywhere", a list of folders, or [] for off. The form with one answer per agent is no longer read`);
    else if (s.on === undefined) out.push(`${at}: needs "on": "everywhere", a list of folders, or [] for off`);
    else if (s.on === 'everywhere') on = 'everywhere';
    else if (!Array.isArray(s.on)) out.push(`${at} "on" must be "everywhere" or a list of folders ([] for off)`);
    else on = checkFolders(`${at} "on"`, s.on);

    if (s.except !== undefined) {
      if (!Array.isArray(s.except)) out.push(`${at} "except" must be a list of folders ([] for none)`);
      else {
        const except = checkFolders(`${at} "except"`, s.except);
        // An exception the "on" rule does not reach would do nothing, and says something that is not so.
        if (on !== undefined && on !== 'everywhere')
          for (const f of except) if (!on.some((o) => covers(o, expandHome(f)))) out.push(`${at} "except": folder "${f}" is not inside any folder "on" names, so it changes nothing`);
      }
    }
  }
  return out;
}

// Things that are allowed but worth a look. They never stop the catalog loading.
export function warnings(catalog: Catalog): string[] {
  const out: string[] = [];
  for (const [name, s] of Object.entries(catalog.servers)) {
    if (Array.isArray(s.on)) for (const f of s.on) if (!existsSync(expandHome(f))) out.push(`server "${name}": folder ${f} does not exist`);
    for (const f of s.except ?? []) if (!existsSync(expandHome(f))) out.push(`server "${name}": except folder ${f} does not exist`);
  }
  return out;
}

export function loadCatalog(): Catalog {
  const path = catalogPath();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`there is no catalog yet at ${path}`);
    throw new Error(`the catalog at ${path} is not valid JSON: ${(err as Error).message}`);
  }
  const found = problems(raw);
  if (found.length) throw new Error(`the catalog at ${path} has ${found.length} problem(s):\n  - ${found.join('\n  - ')}`);
  return raw as Catalog;
}

// The servers the shared bridge serves: every remote one. An agent reaches each through bin/mcp-connect.
export function bridged(catalog: Catalog): Record<string, ServerEntry> {
  const out: Record<string, ServerEntry> = {};
  for (const [name, s] of Object.entries(catalog.servers)) {
    if (!s.remote || s.login.kind === 'env-keys') continue;
    const entry: ServerEntry = { url: s.remote.url, transport: s.remote.transport ?? 'http', login: s.login.kind, note: s.note };
    if (s.login.kind === 'sign-in') {
      Object.assign(entry, { signInHint: s.login.hint, signInProfile: s.login.profile, signInScope: s.login.scope, signInClientName: s.login.clientName, expect: s.login.expect });
      if (s.login.client) entry.signInClient = { id: keychainRef(s.login.client.id), secret: keychainRef(s.login.client.secret) };
      if (s.login.authParams) entry.signInParams = { ...s.login.authParams };
    }
    if (s.login.kind === 'key') {
      entry.key = { header: s.login.header, format: s.login.format ?? '{key}', ...keychainRef(s.login.secret) };
    }
    out[name] = entry;
  }
  return out;
}

export function getServer(catalog: Catalog, name: string): ServerEntry {
  const s = bridged(catalog)[name];
  if (s) return s;
  if (catalog.servers[name]) throw new Error(`"${name}" is a local server, so the bridge does not serve it. It starts with: mcp-run ${name}`);
  throw new Error(`no server named "${name}" in the catalog`);
}

const keychainRef = (ref: string) => keyLocation(ref);
const KEY_FORMS = '<keychain service>/<item>, or op://<vault id>/<item id>/<field>';

// Every key a server's login points at, as written in the catalog. Never reads a value.
export function loginRefs(login: Login): string[] {
  if (login.kind === 'key') return [login.secret];
  if (login.kind === 'env-keys') return Object.values(login.env);
  if (login.kind === 'sign-in' && login.client) return [login.client.id, login.client.secret];
  return [];
}

// Every Keychain item any server reads a key from, as [service, item]. The launcher uses the item names to
// keep one server's keys out of another server's environment.
export function secretRefs(catalog: Catalog): [string, string][] {
  const out: [string, string][] = [];
  for (const s of Object.values(catalog.servers)) {
    for (const r of loginRefs(s.login)) {
      const loc = keyLocation(r);
      out.push([loc.service, loc.item]);
    }
  }
  return out;
}

// Each tag with the servers that carry it, both in a-z order. Servers with no tag come under ''.
export function byTag(catalog: Catalog): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [name, s] of Object.entries(catalog.servers)) for (const t of s.tags?.length ? s.tags : ['']) out.set(t, [...(out.get(t) ?? []), name].sort());
  return new Map([...out].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))));
}

// The rule itself: is this server on for a session that runs in `folder`? It is when "on" covers the
// folder and no "except" folder does. A listed folder covers itself and everything under it. A session
// whose folder is not known gets only the "everywhere" servers: an exception needs a folder to apply to.
export function placedIn(server: Server | undefined, folder: string | undefined): boolean {
  if (!server) return false;
  if (!folder || !folder.startsWith('/')) return server.on === 'everywhere';
  const here = real(folder);
  if (server.on !== 'everywhere' && !server.on.some((f) => covers(f, here))) return false;
  return !(server.except ?? []).some((f) => covers(f, here));
}

// The catalog as it is on disk right now, read again only when the file changed. A file that cannot be
// read or is not sound (half way through an edit by hand) leaves the last sound one in force.
let cached: { stamp: number; catalog: Catalog } | undefined;
export function catalogStamp(): number {
  try {
    return statSync(catalogPath()).mtimeMs;
  } catch {
    return 0;
  }
}
export function currentCatalog(): Catalog | undefined {
  const stamp = catalogStamp();
  if (cached?.stamp === stamp) return cached.catalog;
  try {
    cached = { stamp, catalog: loadCatalog() };
  } catch {
    /* keep the last sound one */
  }
  return cached?.catalog;
}

// Plain words for where a server is on, for lists.
export function placementWords(server: Server): string {
  const on = server.on === 'everywhere' ? 'everywhere' : server.on.length ? server.on.join(', ') : 'off';
  return on !== 'off' && server.except?.length ? `${on} except ${server.except.join(', ')}` : on;
}
