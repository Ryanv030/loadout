// What every agent adapter reports. An adapter reads one agent's own files and never prints a value from
// them: no env value, header, argument or address beyond the host name leaves this layer.
export type State = 'on' | 'off' | 'waiting';

export type Row = {
  agent: string;
  name: string;
  state: State;
  why?: string; // why it is off or waiting, in plain words
  from: string; // where it is defined
  file?: string; // the file that defines it
  kind: 'local' | 'remote';
  target: string; // host name for a remote server, program name for a local one
  address?: string; // remote only: host and path, no query. Used to match catalog entries, never printed.
  login: 'catalog' | 'keychain' | 'in-file' | 'env-in-file' | 'own' | 'none';
  catalog?: string; // the catalog name, when it runs through bin/mcp-connect
  managed: boolean; // false for servers the sync can never own (plugins, connectors)
};

export type KnownFolder = { agent: string; path: string; exists: boolean; has: string[] };

export type Report = { rows: Row[]; notes: string[] };

// One server exactly as an agent's file defines it. Only the import reads these; nothing prints them.
export type RawServer = { agent: string; name: string; entry: Record<string, any>; where: 'everywhere' | string; file: string; off: boolean };

export interface Adapter {
  agent: string;
  id: string;
  // Every server this agent's files define that the sync could own, for a session in `folder`.
  raw(folder: string): RawServer[];
  // What a session of this agent started in `folder` gets.
  read(folder: string): Report;
  // Every folder this agent holds server settings for.
  folders(): KnownFolder[];
}

type Entry = { type?: string; command?: string; args?: unknown[]; env?: Record<string, unknown>; url?: string; headers?: unknown; headersHelper?: unknown; http_headers?: unknown; env_http_headers?: unknown; bearer_token_env_var?: unknown };

// True when a headers or env block carries something named like a credential with a value written out.
// Looks at names and at whether the value is a ${reference}; the value itself is never kept or shown.
const CREDENTIAL = /authorization|api[-_]?key|token|secret|password|cookie/i;
function holdsKey(block: unknown): boolean {
  if (!block || typeof block !== 'object') return false;
  return Object.entries(block as Record<string, unknown>).some(([k, v]) => CREDENTIAL.test(k) && typeof v === 'string' && v.length > 0 && !/^\$\{[^}]+\}$/.test(v.trim()));
}

const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;

// Works out the printable facts of one server entry, in the shape Claude Code and Codex both use.
export function describe(entry: Entry): Pick<Row, 'kind' | 'target' | 'address' | 'login' | 'catalog'> {
  if (typeof entry.url === 'string') {
    let host = '(bad address)';
    let address: string | undefined;
    try {
      const u = new URL(entry.url);
      host = u.host;
      address = `${u.host}${u.pathname.replace(/\/$/, '')}`;
    } catch {
      /* keep the placeholder */
    }
    const keyInFile = holdsKey(entry.headers) || holdsKey(entry.http_headers);
    const keyFromOutside = entry.headersHelper !== undefined || entry.env_http_headers !== undefined || entry.bearer_token_env_var !== undefined;
    return { kind: 'remote', target: host, address, login: keyInFile ? 'in-file' : keyFromOutside ? 'keychain' : 'own' };
  }
  const command = base(String(entry.command ?? ''));
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  // What the sync writes: a pointer to a catalog server. The catalog and the Keychain hold the rest.
  if (command === 'mcp-connect' || command === 'mcp-run') return { kind: 'local', target: command, login: 'catalog', catalog: args[0] };
  if (command === 'with-secrets') {
    const real = args[args.indexOf('--') + 1];
    return { kind: 'local', target: real ? base(real) : 'with-secrets', login: 'keychain' };
  }
  const envCount = entry.env && typeof entry.env === 'object' ? Object.keys(entry.env).length : 0;
  return { kind: 'local', target: command || '(no command)', login: holdsKey(entry.env) ? 'in-file' : envCount ? 'env-in-file' : 'none' };
}
