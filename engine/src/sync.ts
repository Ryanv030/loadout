// The sync: makes each agent's own settings match the catalog.
//
// What it writes is always the same short pointer, "mcp-connect <name>" for a remote server and
// "mcp-run <name>" for a local one. The address, the command and every key stay in the catalog and the
// Keychain, so no agent's file holds a detail or a secret.
//
// Where it writes: once per agent, in the agent's own list for every folder. Every agent holds a pointer
// to every catalog server. Which folders a server is on for is not written into any agent's file: the
// bridge and the launcher apply the catalog's rule to the folder a session runs in, the same for every
// agent, and a change to it needs no sync.
//
// What it touches:
// - a pointer it wrote before (kept in sync-state.json)
// - an entry set up by hand that has the SAME NAME as a catalog server: in the agent's list for every
//   folder, as a "this folder only" copy, or in the project file of a folder the catalog names. The
//   catalog's pointer takes its place; the old entry stays in the backup.
// Everything else is left alone. A server whose login is not in place, or that does not answer through
// the new path, is held back and stays exactly as it is today.
//
// Files inside ~/.claude.json and ~/.codex/config.toml are changed through each agent's own `mcp`
// commands, never by rewriting the file: live sessions write those files too.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parse } from 'smol-toml';
import { AGENTS, catalogPath, expandHome, loadCatalog, loginRefs } from './catalog.ts';
import { keyPresent, loadSettings, missingNote, settingsPath, vaultAllowed, vaultProblems } from './keys.ts';
import type { Settings } from './keys.ts';
import type { AgentId, Catalog, Server } from './catalog.ts';
import { antigravityFiles, parseAntigravityJson, readAntigravityFile } from './adapters/antigravity.ts';
import { claudeFiles, tilde } from './adapters/claude-code.ts';
import { codexFile } from './adapters/codex.ts';
import { describe } from './adapters/types.ts';
import { pointer, probeAll } from './probe.ts';
import { THREAD_ENV } from './threads.ts';
import { resolveCommand } from './run.ts';
import { readRecord } from './store.ts';

type Json = Record<string, any>;
type Place = 'everywhere' | 'project file' | 'this folder only' | 'approval';
export type Change = { agent: AgentId; server: string; action: 'add' | 'replace' | 'remove' | 'approve' | 'unapprove' | 'unshadow'; place: Place; file: string; folder?: string; was?: string };
export type Held = { agent: AgentId; server: string; where: string; why: string };
type Kept = { agent: AgentId; server: string; place: Place; folder?: string };
export type Plan = { agents?: AgentId[]; changes: Change[]; held: Held[]; kept: Kept[]; notes: string[] };

// What the sync has written, so it can take its own entries back out later and never anyone else's.
type State = { v: 1; 'claude-code': { user: string[]; project: Record<string, string[]>; approved: string[] }; codex: { servers: string[] }; antigravity: { servers: string[] } };
const dataDir = () => dirname(catalogPath());
const stateFile = () => join(dataDir(), 'sync-state.json');
function readState(): State {
  const empty: State = { v: 1, 'claude-code': { user: [], project: {}, approved: [] }, codex: { servers: [] }, antigravity: { servers: [] } };
  try {
    const s = JSON.parse(readFileSync(stateFile(), 'utf8')) as Partial<State>;
    return s.v === 1
      ? {
          v: 1,
          'claude-code': s['claude-code'] ?? empty['claude-code'],
          codex: s.codex?.servers ? s.codex : empty.codex,
          antigravity: s.antigravity?.servers ? s.antigravity : empty.antigravity,
        }
      : empty;
  } catch {
    return empty;
  }
}

const readJson = (path: string): Json => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Json;
  } catch {
    return {};
  }
};
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

// Why a server cannot be moved yet, or nothing when it can.
export function notReady(name: string, s: Server, settings: Settings = loadSettings()): string | undefined {
  const l = s.login;
  const disallowed = loginRefs(l).filter((r) => !vaultAllowed(r, settings));
  if (disallowed.length) return `1Password vault not allowed: ${disallowed.join(', ')}. Allow it in ${settingsPath()} first`;
  const missing = loginRefs(l).filter((r) => !keyPresent(r)).map(missingNote);
  if (missing.length) return `${l.kind === 'sign-in' ? 'sign-in app' : 'key'} missing from the Keychain: ${missing.join(', ')}`;
  if (l.kind === 'sign-in' && !readRecord(name)?.tokens?.access_token) return `waiting on a sign-in (mcp-catalog login ${name})`;
  if (s.local && !resolveCommand(s.local.command)) return `the program "${s.local.command}" was not found`;
  return undefined;
}

const isOurs = (entry: Json | undefined) => typeof entry?.command === 'string' && ['mcp-connect', 'mcp-run'].includes(basename(entry.command));
const isCurrent = (entry: Json | undefined, ptr: { command: string; args: string[] }) => entry?.command === ptr.command && Array.isArray(entry.args) && entry.args.length === 1 && entry.args[0] === ptr.args[0] && entry.enabled !== false && entry.disabled !== true;
// Codex hands a server only the variables its entry names, so a pointer there must name the ones that say
// which thread a connection belongs to. Without them a per-thread switch never reaches Codex.
const passesThread = (entry: Json | undefined) => THREAD_ENV.every((v) => Array.isArray(entry?.env_vars) && entry.env_vars.includes(v));
function codexPassThread(file: string, name: string): void {
  const lines = readFileSync(file, 'utf8').split('\n');
  const at = lines.findIndex((l) => [`[mcp_servers.${name}]`, `[mcp_servers."${name}"]`].includes(l.trim()));
  if (at < 0) throw new Error(`Codex did not write an entry for ${name}`);
  lines.splice(at + 1, 0, `env_vars = [${THREAD_ENV.map((v) => JSON.stringify(v)).join(', ')}]`);
  const text = lines.join('\n');
  if (!passesThread(((parse(text) as Json).mcp_servers ?? {})[name])) throw new Error(`could not add the thread line to Codex's entry for ${name}`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: statSync(file).mode & 0o777 });
  renameSync(tmp, file);
}
const WAS: Record<string, string> = { own: "the agent's own sign-in", keychain: 'a key helper', 'in-file': 'a key written in the file', 'env-in-file': 'set up by hand', none: 'set up by hand', catalog: 'an older catalog pointer' };
const wasWords = (entry: Json) => (entry.enabled === false || entry.disabled === true ? 'switched off, ' : '') + WAS[describe(entry.url === undefined && typeof entry.serverUrl === 'string' ? { ...entry, url: entry.serverUrl } : entry).login];

function planClaude(catalog: Catalog, state: State, keySettings: Settings, only?: Set<string>): Plan {
  const agent: AgentId = 'claude-code';
  const files = claudeFiles();
  const user = readJson(files.state);
  const settings = readJson(files.settings);
  const approved = new Set(list(settings.enabledMcpjsonServers));
  const projects = (user.projects ?? {}) as Record<string, Json>;
  const plan: Plan = { changes: [], held: [], kept: [], notes: [] };
  const mine = state[agent];

  // Project files worth a look: the ones the sync wrote to before, and the folders the catalog names. An
  // "except" folder counts too: a copy there with the same name would switch the server back on there.
  const named = Object.values(catalog.servers).flatMap((s) => [...(Array.isArray(s.on) ? s.on : []), ...(s.except ?? [])].map(expandHome));
  const projectFiles = [...new Set([...Object.keys(mine.project), ...named])].filter((f) => existsSync(join(f, '.mcp.json'))).map((folder) => ({ folder, file: join(folder, '.mcp.json'), body: readJson(join(folder, '.mcp.json')) }));

  for (const [name, s] of Object.entries(catalog.servers)) {
    if (only && !only.has(name)) continue;
    const ptr = pointer(name, s);
    const cur = user.mcpServers?.[name] as Json | undefined;
    if (isCurrent(cur, ptr)) plan.kept.push({ agent, server: name, place: 'everywhere' });
    else {
      const why = notReady(name, s, keySettings);
      if (why) {
        plan.held.push({ agent, server: name, where: 'every folder', why });
        continue;
      }
      plan.changes.push({ agent, server: name, action: cur ? 'replace' : 'add', place: 'everywhere', file: files.state, was: cur ? wasWords(cur) : undefined });
    }
    // The pointer for every folder is, or is about to be, in place. A copy with the same name closer to a
    // folder would win over it there, so those go: "this folder only" copies and project file entries.
    for (const [folder, proj] of Object.entries(projects)) {
      const copy = proj?.mcpServers?.[name];
      if (copy && existsSync(folder)) plan.changes.push({ agent, server: name, action: 'unshadow', place: 'this folder only', file: files.state, folder, was: wasWords(copy) });
      if (existsSync(folder) && (list(proj?.disabledMcpjsonServers).includes(name) || list(proj?.disabledMcpServers).includes(name))) plan.notes.push(`Claude Code: ${name} is switched off by hand in ${tilde(folder)}. It stays off in that exact folder until you switch it back on there.`);
    }
    for (const { folder, file, body } of projectFiles) {
      const copy = body.mcpServers?.[name] as Json | undefined;
      if (copy) plan.changes.push({ agent, server: name, action: 'remove', place: 'project file', file, folder, was: isOurs(copy) ? undefined : wasWords(copy) });
    }
    if (mine.approved.includes(name) && approved.has(name)) plan.changes.push({ agent, server: name, action: 'unapprove', place: 'approval', file: files.settings });
  }

  // The sync's own pointers for servers the catalog no longer has.
  const gone = (name: string) => !catalog.servers[name] && (!only || only.has(name));
  for (const name of mine.user) if (gone(name) && isOurs(user.mcpServers?.[name])) plan.changes.push({ agent, server: name, action: 'remove', place: 'everywhere', file: files.state });
  for (const { folder, file, body } of projectFiles) for (const name of mine.project[folder] ?? []) if (gone(name) && isOurs(body.mcpServers?.[name])) plan.changes.push({ agent, server: name, action: 'remove', place: 'project file', file, folder });
  for (const name of mine.approved) if (gone(name) && approved.has(name)) plan.changes.push({ agent, server: name, action: 'unapprove', place: 'approval', file: files.settings });
  return plan;
}

function planCodex(catalog: Catalog, state: State, keySettings: Settings, only?: Set<string>): Plan {
  const agent: AgentId = 'codex';
  const file = codexFile();
  let config: Json = {};
  try {
    config = parse(readFileSync(file, 'utf8')) as Json;
  } catch {
    /* no file yet: nothing is set */
  }
  const have = (config.mcp_servers ?? {}) as Record<string, Json>;
  const plan: Plan = { changes: [], held: [], kept: [], notes: [] };
  for (const [name, s] of Object.entries(catalog.servers)) {
    if (only && !only.has(name)) continue;
    const ptr = pointer(name, s);
    if (isCurrent(have[name], ptr) && passesThread(have[name])) {
      plan.kept.push({ agent, server: name, place: 'everywhere' });
      continue;
    }
    const why = notReady(name, s, keySettings);
    if (why) {
      plan.held.push({ agent, server: name, where: 'every folder', why });
      continue;
    }
    plan.changes.push({ agent, server: name, action: have[name] ? 'replace' : 'add', place: 'everywhere', file, was: have[name] ? wasWords(have[name]) : undefined });
    if (Object.values(s.local?.env ?? {}).some((v) => /^\$\{/.test(v.trim()))) plan.notes.push(`Codex: ${name} takes a value from the session, and Codex passes only a short list of its own. That value may be missing there.`);
  }
  for (const name of state.codex.servers) {
    if (only && !only.has(name)) continue;
    if (!catalog.servers[name] && isOurs(have[name])) plan.changes.push({ agent, server: name, action: 'remove', place: 'everywhere', file });
  }
  return plan;
}

function planAntigravity(catalog: Catalog, state: State, keySettings: Settings, only?: Set<string>): Plan {
  const agent: AgentId = 'antigravity';
  const files = antigravityFiles();
  const plan: Plan = { changes: [], held: [], kept: [], notes: [] };
  const loaded = files.map((file) => {
    const { body, error } = readAntigravityFile(file);
    if (error) plan.notes.push(`Antigravity: ${short(file)} could not be read (${error}).`);
    const have = body.mcpServers && typeof body.mcpServers === 'object' && !Array.isArray(body.mcpServers) ? (body.mcpServers as Record<string, Json>) : {};
    return { file, have, error };
  });

  for (const [name, s] of Object.entries(catalog.servers)) {
    if (only && !only.has(name)) continue;
    const ptr = pointer(name, s);
    const pending = loaded.filter((x) => !x.error && !isCurrent(x.have[name], ptr));
    if (!pending.length && loaded.some((x) => !x.error)) {
      plan.kept.push({ agent, server: name, place: 'everywhere' });
      continue;
    }
    if (!pending.length) continue;
    const why = notReady(name, s, keySettings);
    if (why) {
      plan.held.push({ agent, server: name, where: 'every folder', why });
      continue;
    }
    for (const { file, have } of pending) {
      plan.changes.push({ agent, server: name, action: have[name] ? 'replace' : 'add', place: 'everywhere', file, was: have[name] ? wasWords(have[name]) : undefined });
    }
  }
  for (const name of state.antigravity.servers) {
    if (only && !only.has(name)) continue;
    if (catalog.servers[name]) continue;
    for (const { file, have, error } of loaded) {
      if (!error && isOurs(have[name])) plan.changes.push({ agent, server: name, action: 'remove', place: 'everywhere', file });
    }
  }
  return plan;
}

export function makePlan(catalog: Catalog, only?: string[]): Plan {
  const state = readState();
  const keySettings = loadSettings();
  const written = new Set([...state['claude-code'].user, ...Object.values(state['claude-code'].project).flat(), ...state.codex.servers, ...state.antigravity.servers]);
  const agentSet = new Set<AgentId>();
  const serverSet = new Set<string>();
  if (only?.length) {
    for (const n of only) {
      if (catalog.servers[n] || written.has(n)) serverSet.add(n);
      else if ((AGENTS as readonly string[]).includes(n)) agentSet.add(n as AgentId);
      else throw new Error(`no server or agent named "${n}" in the catalog`);
    }
  }
  const agents: AgentId[] = agentSet.size ? AGENTS.filter((a) => agentSet.has(a)) : [...AGENTS];
  const set = serverSet.size ? serverSet : undefined;
  const planners: Record<AgentId, () => Plan> = {
    'claude-code': () => planClaude(catalog, state, keySettings, set),
    codex: () => planCodex(catalog, state, keySettings, set),
    antigravity: () => planAntigravity(catalog, state, keySettings, set),
  };
  const parts = agents.map((a) => planners[a]());
  return { agents, changes: parts.flatMap((p) => p.changes), held: parts.flatMap((p) => p.held), kept: parts.flatMap((p) => p.kept), notes: parts.flatMap((p) => p.notes) };
}

const AGENT: Record<AgentId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const short = (file: string) => tilde(file, homedir());

export function printPlan(plan: Plan, title: string, catalog?: Catalog): string {
  const catalog_has = (name: string) => !catalog || !!catalog.servers[name];
  const out: string[] = [title, ''];
  for (const agent of plan.agents ?? (Object.keys(AGENT) as AgentId[])) {
    const mine = plan.changes.filter((c) => c.agent === agent);
    out.push(`${AGENT[agent]}`);
    if (!mine.length) out.push('  nothing to change');
    const files = [...new Set(mine.map((c) => c.file))];
    for (const file of files) {
      const here = mine.filter((c) => c.file === file);
      out.push(`  ${short(file)}`);
      const approve = here.filter((c) => c.action === 'approve').map((c) => c.server);
      const unapprove = here.filter((c) => c.action === 'unapprove').map((c) => c.server);
      if (approve.length) out.push(`    approve by name (${approve.length}): ${approve.join(', ')}`);
      if (unapprove.length) out.push(`    take back the approval by name, a project file no longer holds it (${unapprove.length}): ${unapprove.join(', ')}`);
      const width = Math.max(0, ...here.map((c) => c.server.length));
      for (const c of here) {
        if (c.action === 'approve' || c.action === 'unapprove') continue;
        const name = c.server.padEnd(width);
        if (c.action === 'add') out.push(`    add      ${name}  a pointer, for every folder`);
        if (c.action === 'replace') out.push(`    replace  ${name}  was: ${c.was}`);
        if (c.action === 'remove') out.push(`    remove   ${name}  ${!catalog_has(c.server) ? 'it is no longer in the catalog' : c.was ? `was: ${c.was}. The pointer in the list for every folder takes its place` : 'the pointer is now in the list for every folder'}`);
        if (c.action === 'unshadow') out.push(`    remove   ${name}  the "this folder only" copy in ${tilde(c.folder!)} (was: ${c.was}); the catalog's takes its place`);
      }
    }
    out.push('');
  }
  if (plan.held.length) {
    out.push('Held back, left exactly as they are today:');
    const seen = new Set<string>();
    const width = Math.max(...plan.held.map((h) => h.server.length));
    for (const h of plan.held) {
      const line = `  ${h.server.padEnd(width)}  ${AGENT[h.agent]}, ${h.where}: ${h.why}`;
      if (!seen.has(line)) out.push(line);
      seen.add(line);
    }
    out.push('');
  }
  out.push(`Already in place: ${plan.kept.length}.`);
  if (plan.notes.length) out.push('', 'Notes:', ...[...new Set(plan.notes)].map((n) => `  - ${n}`));
  return out.join('\n');
}

// ---- apply ----

function writeJsonKeepingShape(file: string, body: Json): void {
  const target = existsSync(file) && lstatSync(file).isSymbolicLink() ? realpathSync(file) : file;
  let indent: string | number = 2;
  let mode = 0o600;
  let tail = '\n';
  if (existsSync(target)) {
    const old = readFileSync(target, 'utf8');
    const m = /^\{\r?\n([ \t]+)"/.exec(old);
    if (m) indent = m[1];
    if (old.length > 0 && !old.endsWith('\n')) tail = '';
    mode = statSync(target).mode & 0o777;
  } else {
    mkdirSync(dirname(target), { recursive: true });
    mode = 0o644;
  }
  const tmp = `${target}.mcp-catalog.tmp`;
  writeFileSync(tmp, JSON.stringify(body, null, indent) + tail, { mode });
  renameSync(tmp, target);
}

function tool(program: string, args: string[], cwd?: string): void {
  const file = resolveCommand(program);
  if (!file) throw new Error(`could not find the "${program}" command`);
  const r = spawnSync(file, args, { cwd, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`${program} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`);
}

export type Result = { plan: Plan; done: Change[]; failed: { change: Change; why: string }[]; backups?: string; probes: { name: string; ok: boolean; detail: string }[] };

export async function apply(opts: { only?: string[]; probe: boolean; say: (line: string) => void }): Promise<Result> {
  const catalog = loadCatalog();
  const badVaults = vaultProblems(catalog, loadSettings());
  if (badVaults.length) throw new Error(`refused, catalog points outside the allowed 1Password vaults:\n  - ${badVaults.join('\n  - ')}`);
  const plan = makePlan(catalog, opts.only);
  const probes: Result['probes'] = [];

  // Every server about to move is first tried through the new path. One that does not answer is held back.
  const moving = [...new Set(plan.changes.filter((c) => c.action === 'add' || c.action === 'replace').map((c) => c.server))];
  if (opts.probe && moving.length) {
    opts.say(`checking ${moving.length} server(s) through the new path before anything is written...`);
    for (const p of await probeAll(moving.map((n) => [n, catalog.servers[n]]))) {
      probes.push({ name: p.name, ok: p.ok, detail: p.ok ? `${p.tools} tools, ${p.ms} ms` : p.why });
      if (p.ok) continue;
      // Everything planned for it waits: its pointer is not written, so the entries it has today stay.
      const mine = plan.changes.filter((c) => c.server === p.name);
      plan.changes = plan.changes.filter((c) => !mine.includes(c));
      for (const agent of new Set(mine.map((c) => c.agent))) plan.held.push({ agent, server: p.name, where: 'every place', why: `did not answer through the new path: ${p.why}` });
    }
  }

  const result: Result = { plan, done: [], failed: [], probes };
  if (!plan.changes.length) return result;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = join(dataDir(), 'backups', stamp);
  const backedUp = new Set<string>();
  const backup = (file: string) => {
    if (backedUp.has(file) || !existsSync(file)) return;
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const to = join(backupDir, file.replace(/^\//, '').replaceAll('/', '__'));
    copyFileSync(file, to);
    // A backup of a settings file is as private as the file itself.
    writeFileSync(to, readFileSync(to), { mode: 0o600 });
    backedUp.add(file);
    result.backups = backupDir;
  };
  const attempt = (changes: Change[], fn: () => void) => {
    try {
      fn();
      result.done.push(...changes);
    } catch (err) {
      for (const change of changes) result.failed.push({ change, why: (err as Error).message });
    }
  };
  const ptrFor = (name: string) => pointer(name, catalog.servers[name]);

  // 1. Claude Code's own state file and Codex's settings: through their own commands, one server at a time.
  // These go first, so a server's pointer for every folder is in place before a closer copy is taken out.
  const wrote = (server: string) => !result.failed.some((f) => f.change.agent === 'claude-code' && f.change.server === server && f.change.place === 'everywhere' && f.change.action !== 'remove');
  for (const c of plan.changes.filter((x) => x.agent === 'claude-code' && (x.place === 'this folder only' || x.place === 'everywhere'))) {
    if (c.place === 'this folder only' && !wrote(c.server)) continue;
    attempt([c], () => {
      backup(c.file);
      if (c.place === 'this folder only') return tool('claude', ['mcp', 'remove', '-s', 'local', c.server], c.folder);
      if (c.action !== 'add') tool('claude', ['mcp', 'remove', '-s', 'user', c.server]);
      if (c.action !== 'remove') tool('claude', ['mcp', 'add-json', '-s', 'user', c.server, JSON.stringify({ type: 'stdio', ...ptrFor(c.server) })]);
    });
  }
  for (const c of plan.changes.filter((x) => x.agent === 'codex')) {
    attempt([c], () => {
      backup(c.file);
      if (c.action !== 'add') tool('codex', ['mcp', 'remove', c.server]);
      if (c.action !== 'remove') {
        const p = ptrFor(c.server);
        tool('codex', ['mcp', 'add', c.server, '--', p.command, ...p.args]);
        codexPassThread(c.file, c.server);
      }
    });
  }
  const antigravityChanges = plan.changes.filter((x) => x.agent === 'antigravity');
  for (const file of new Set(antigravityChanges.map((c) => c.file))) {
    const mine = antigravityChanges.filter((c) => c.file === file);
    attempt(mine, () => {
      backup(file);
      const body = existsSync(file) ? parseAntigravityJson(readFileSync(file, 'utf8')) : {};
      if (!body.mcpServers || typeof body.mcpServers !== 'object' || Array.isArray(body.mcpServers)) body.mcpServers = {};
      for (const c of mine) {
        if (c.action === 'remove') delete body.mcpServers[c.server];
        else body.mcpServers[c.server] = { ...ptrFor(c.server) };
      }
      writeJsonKeepingShape(file, body);
    });
  }

  // 2. Project files (.mcp.json): plain JSON files, edited in place. A server whose pointer for every
  // folder could not be written keeps its project file entry and its approval.
  const stuck = new Set(result.failed.filter((f) => f.change.agent === 'claude-code' && f.change.place === 'everywhere' && f.change.action !== 'remove').map((f) => f.change.server));
  const projectChanges = plan.changes.filter((c) => c.place === 'project file' && !stuck.has(c.server));
  for (const file of new Set(projectChanges.map((c) => c.file))) {
    const mine = projectChanges.filter((c) => c.file === file);
    attempt(mine, () => {
      backup(file);
      const body = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Json) : {};
      body.mcpServers ??= {};
      for (const c of mine) {
        if (c.action === 'remove') delete body.mcpServers[c.server];
        else body.mcpServers[c.server] = { type: 'stdio', ...ptrFor(c.server) };
      }
      writeJsonKeepingShape(file, body);
    });
  }

  // 3. Approval by name in Claude Code's user settings.
  const approvals = plan.changes.filter((c) => c.place === 'approval' && !stuck.has(c.server));
  if (approvals.length) {
    const file = approvals[0].file;
    attempt(approvals, () => {
      backup(file);
      const body = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Json) : {};
      const names = new Set(list(body.enabledMcpjsonServers));
      for (const c of approvals) (c.action === 'approve' ? names.add(c.server) : names.delete(c.server));
      body.enabledMcpjsonServers = [...names];
      writeJsonKeepingShape(file, body);
    });
  }

  // 4. Remember what is ours now: what was just written, and what was already in place.
  const state = readState();
  const add = (arr: string[], name: string) => {
    if (!arr.includes(name)) arr.push(name);
  };
  const drop = (arr: string[], name: string) => {
    const i = arr.indexOf(name);
    if (i >= 0) arr.splice(i, 1);
  };
  const failedAntigravityRemove = new Set(result.failed.filter((f) => f.change.agent === 'antigravity' && f.change.action === 'remove').map((f) => f.change.server));
  const note = (agent: AgentId, server: string, place: Place, folder: string | undefined, present: boolean) => {
    const fn = present ? add : drop;
    if (agent === 'codex') return fn(state.codex.servers, server);
    if (agent === 'antigravity') {
      if (!present && failedAntigravityRemove.has(server)) return;
      return fn(state.antigravity.servers, server);
    }
    if (place === 'everywhere') return fn(state['claude-code'].user, server);
    if (place === 'project file') return fn((state['claude-code'].project[folder!] ??= []), server);
    if (place === 'approval') return fn(state['claude-code'].approved, server);
  };
  for (const k of plan.kept) note(k.agent, k.server, k.place, k.folder, true);
  for (const c of result.done) if (c.action !== 'unshadow') note(c.agent, c.server, c.place, c.folder, c.action === 'add' || c.action === 'replace' || c.action === 'approve');
  for (const [folder, names] of Object.entries(state['claude-code'].project)) if (!names.length) delete state['claude-code'].project[folder];
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  writeFileSync(stateFile(), JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  return result;
}

export function printResult(r: Result): string {
  const out: string[] = [];
  const bad = r.probes.filter((p) => !p.ok);
  if (r.probes.length) out.push(`Checked through the new path: ${r.probes.length - bad.length} of ${r.probes.length} answered.`);
  if (!r.done.length && !r.failed.length) out.push('Nothing was changed.');
  else {
    const moved = new Set(r.done.filter((c) => c.action === 'add' || c.action === 'replace').map((c) => `${c.agent}:${c.server}`)).size;
    out.push(`Changed ${r.done.length} thing(s) in ${new Set(r.done.map((c) => c.file)).size} file(s). ${moved} server(s) now come from the catalog.`);
    for (const file of new Set(r.done.map((c) => c.file))) out.push(`  ${short(file)}: ${r.done.filter((c) => c.file === file).length}`);
    if (r.backups) out.push(`Backups of every file as it was: ${short(r.backups)}`);
  }
  if (r.failed.length) {
    out.push('', 'FAILED, not changed:');
    for (const f of r.failed) out.push(`  ${f.change.server} (${AGENT[f.change.agent]}, ${f.change.action}): ${f.why}`);
  }
  if (r.plan.held.length) {
    out.push('', 'Held back, left exactly as they are today:');
    const seen = new Set<string>();
    for (const h of r.plan.held) {
      const line = `  ${h.server}  ${AGENT[h.agent]}, ${h.where}: ${h.why}`;
      if (!seen.has(line)) out.push(line);
      seen.add(line);
    }
  }
  if (r.plan.notes.length) out.push('', 'Notes:', ...[...new Set(r.plan.notes)].map((n) => `  - ${n}`));
  return out.join('\n');
}
