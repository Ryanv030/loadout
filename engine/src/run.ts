// mcp-catalog run <name>: starts a local catalog server. An agent's settings hold only "mcp-run <name>";
// the command, its settings and its keys come from the catalog and the Keychain at this moment.
// This process then becomes the server (it is replaced, not kept as a parent), so it costs no memory.
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { expandHome, placedIn, secretRefs } from './catalog.ts';
import type { Catalog } from './catalog.ts';
import { fileURLToPath } from 'node:url';
import { keyLocation, missingNote, readLocation } from './keys.ts';
import { noteSeen, serverOn, threadFromEnv } from './threads.ts';
import { CONNECT_ATTEMPT_TIMEOUT_MS } from './upstream.ts';

// Where programs usually live on this Mac, for an agent started with a bare PATH (from the Dock, say).
const extraDirs = () => [dirname(process.execPath), join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

export function searchPath(env: NodeJS.ProcessEnv = process.env): string[] {
  const have = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return [...have, ...extraDirs().filter((d) => !have.includes(d))];
}

export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const runnable = (p: string) => {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (command.includes('/')) {
    const p = expandHome(command);
    return runnable(p) ? p : undefined;
  }
  for (const dir of searchPath(env)) if (runnable(join(dir, command))) return join(dir, command);
  return undefined;
}

// ${NAME} and ${NAME:-fallback} mean "take NAME from the session that starts the server".
const REF = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}$/;

export type Launch = { file: string; argv: string[]; env: Record<string, string>; unset: string[] };

export function launchSpec(catalog: Catalog, name: string, from: NodeJS.ProcessEnv = process.env): Launch {
  const server = catalog.servers[name];
  if (!server) throw new Error(`no server named "${name}" in the catalog`);
  if (!server.local) throw new Error(`"${name}" is a remote server. It connects with: mcp-connect ${name}`);
  const file = resolveCommand(server.local.command, from);
  if (!file) throw new Error(`could not find the program "${server.local.command}" for ${name}`);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && !k.startsWith('OP_')) env[k] = v;
  env.PATH = searchPath(from).join(delimiter);

  // Clear all the names the catalog reserves for credentials before adding assignments.
  for (const [, item] of secretRefs(catalog)) delete env[item];
  for (const other of Object.values(catalog.servers)) if (other.login.kind === 'env-keys') for (const k of Object.keys(other.login.env)) delete env[k];

  const unset: string[] = [];
  for (const [k, v] of Object.entries(server.local.env ?? {})) {
    const ref = REF.exec(v.trim());
    if (!ref) env[k] = expandHome(v);
    else if (!ref[1].startsWith('OP_') && from[ref[1]] !== undefined) env[k] = from[ref[1]] as string;
    else if (ref[2] !== undefined) env[k] = ref[2];
    else unset.push(`${k} (wants ${ref[1]} from the session, which does not have it)`);
  }
  if (server.login.kind === 'env-keys') {
    const missing: string[] = [];
    for (const [k, ref] of Object.entries(server.login.env)) {
      const v = readLocation(keyLocation(ref));
      if (v === undefined) missing.push(missingNote(ref));
      else env[k] = v;
    }
    if (missing.length) throw new Error(`missing from the Keychain: ${missing.join(', ')}. Not starting ${name}`);
  }
  // Node's Happy Eyeballs default (250 ms) aborts IPv4 handshakes on high-latency links before they finish.
  const existingNodeOpts = env.NODE_OPTIONS?.trim() ?? '';
  if (!/--(?:no-network-family-autoselection|network-family-autoselection-attempt-timeout)\b/.test(existingNodeOpts)) {
    const flag = `--network-family-autoselection-attempt-timeout=${CONNECT_ATTEMPT_TIMEOUT_MS}`;
    env.NODE_OPTIONS = existingNodeOpts ? `${existingNodeOpts} ${flag}` : flag;
  }
  return { file, argv: [server.local.command, ...(server.local.args ?? []).map(expandHome)], env, unset };
}

export function run(catalog: Catalog, name: string): never {
  // Not on for the folder this session runs in, or switched off for this thread: the program is not
  // started. The agent is handed a connection to the shared bridge that answers and offers no tools.
  const thread = threadFromEnv();
  const free = process.env.MCP_CATALOG_PROBE === '1'; // a check through `mcp-catalog probe`
  const server = catalog.servers[name];
  const why = !server?.local || free ? undefined : !placedIn(server, process.cwd()) ? 'folder' : thread && !serverOn(thread, name) ? 'thread' : undefined;
  if (why) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('OP_')) env[k] = v;
    process.execve!(fileURLToPath(new URL('../bin/mcp-connect', import.meta.url)), ['mcp-connect', '--parked', name, why], env);
  }
  const spec = launchSpec(catalog, name);
  for (const u of spec.unset) console.error(`[mcp-run ${name}] not set: ${u}`);
  // A local server never passes through the bridge, so the thread's list of servers is added to here.
  if (thread && !free) noteSeen(thread, name, process.cwd(), process.env.CLAUDE_CODE_SESSION_ID);
  process.execve!(spec.file, spec.argv, spec.env);
  throw new Error('could not start the program');
}
