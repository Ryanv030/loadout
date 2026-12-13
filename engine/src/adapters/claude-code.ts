// Claude Code. Checked against `claude mcp list` on 2026-11-28 (2.1.332):
// - user servers come from ~/.claude.json and apply everywhere
// - "local" servers are stored in ~/.claude.json under one exact folder path and apply in that folder only
// - .mcp.json is found from subfolders too, but each folder approves its servers separately
// - on and off (disabledMcpServers) is stored per exact folder path
// - enabledMcpjsonServers in the user's ~/.claude/settings.json approves a project server by name in every
//   folder that sees the file, which is how a server is put on for a folder and everything under it
// - claude.ai connectors live on the account. No file lists them; only the per-folder off switches are local.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe } from './types.ts';
import type { Adapter, KnownFolder, RawServer, Report, Row } from './types.ts';

type Json = Record<string, any>;
const readJson = (path: string): Json => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Json;
  } catch {
    return {};
  }
};
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const servers = (v: unknown): Record<string, Json> => (v && typeof v === 'object' ? (v as Record<string, Json>) : {});

function wildcard(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(value);
}

// Where Claude Code keeps its two user files. CLAUDE_CONFIG_DIR moves both, which is how the tests run
// against a throwaway copy instead of the real ones.
export function claudeFiles(home?: string): { state: string; settings: string; plugins: string } {
  const dir = home === undefined ? process.env.CLAUDE_CONFIG_DIR : undefined;
  if (dir) return { state: join(dir, '.claude.json'), settings: join(dir, 'settings.json'), plugins: join(dir, 'plugins', 'installed_plugins.json') };
  const h = home ?? homedir();
  return { state: join(h, '.claude.json'), settings: join(h, '.claude', 'settings.json'), plugins: join(h, '.claude', 'plugins', 'installed_plugins.json') };
}

export class ClaudeCode implements Adapter {
  agent = 'Claude Code';
  id = 'claude-code';
  private home: string;
  private files: { state: string; settings: string; plugins: string };
  constructor(home?: string) {
    this.home = home ?? homedir();
    this.files = claudeFiles(home);
  }

  read(folder: string): Report {
    const state = readJson(this.files.state);
    const here: Json = state.projects?.[folder] ?? {};
    const settings = [readJson(this.files.settings), readJson(join(folder, '.claude', 'settings.json')), readJson(join(folder, '.claude', 'settings.local.json'))];
    const off = new Set(list(here.disabledMcpServers));
    // Approval counts from the user's settings and the folder's settings.local.json only. The shared
    // .claude/settings.json of a project cannot approve its own servers (tested 2026-11-28).
    const canApprove = [settings[0], settings[2]];
    const approved = new Set([...list(here.enabledMcpjsonServers), ...canApprove.flatMap((s) => list(s.enabledMcpjsonServers))]);
    const rejected = new Set([...list(here.disabledMcpjsonServers), ...settings.flatMap((s) => list(s.disabledMcpjsonServers))]);
    const approveAll = canApprove.some((s) => s.enableAllProjectMcpServers === true);
    const denied: Json[] = settings.flatMap((s) => (Array.isArray(s.deniedMcpServers) ? s.deniedMcpServers : []));
    const isDenied = (name: string, entry: Json) => denied.some((d) => (d.serverName && d.serverName === name) || (d.serverUrl && typeof entry.url === 'string' && wildcard(String(d.serverUrl), entry.url)));

    const rows = new Map<string, Row>();
    const notes: string[] = [];
    const add = (name: string, entry: Json, from: string, file: string, project: boolean) => {
      const row: Row = { agent: this.agent, name, state: 'on', from, file, managed: true, ...describe(entry) };
      if (isDenied(name, entry)) Object.assign(row, { state: 'off', why: 'blocked in settings' });
      else if (off.has(name)) Object.assign(row, { state: 'off', why: 'switched off in this folder' });
      else if (project && rejected.has(name)) Object.assign(row, { state: 'off', why: 'turned down in this folder' });
      else if (project && !approveAll && !approved.has(name)) Object.assign(row, { state: 'waiting', why: 'not approved in this folder' });
      rows.set(name, row); // a later source replaces an earlier one with the same name
    };

    // Lowest priority first: user, then project files from the top folder down, then this folder's own.
    const userFile = this.files.state;
    for (const [name, entry] of Object.entries(servers(state.mcpServers))) add(name, entry, 'everywhere', userFile, false);
    const chain: string[] = [];
    for (let dir = folder; ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.mcp.json'))) chain.unshift(join(dir, '.mcp.json'));
      if (dirname(dir) === dir) break;
    }
    for (const file of chain) {
      const body = readJson(file);
      const where = dirname(file) === folder ? 'project file' : `project file in ${tilde(dirname(file), this.home)}`;
      for (const [name, entry] of Object.entries(servers(body.mcpServers ?? body))) add(name, entry, where, file, true);
    }
    for (const [name, entry] of Object.entries(servers(here.mcpServers))) add(name, entry, 'this folder only', userFile, false);

    // Plugins bring their own servers. Shown, never managed.
    const installed = readJson(this.files.plugins).plugins ?? {};
    const enabledPlugins = Object.assign({}, ...settings.map((s) => s.enabledPlugins ?? {})) as Record<string, unknown>;
    for (const [id, installs] of Object.entries(installed as Record<string, Json[]>)) {
      if (enabledPlugins[id] !== true) continue;
      const install = installs.find((i) => i.scope !== 'user' && i.projectPath === folder) ?? installs.find((i) => i.scope === 'user') ?? installs[0];
      if (!install?.installPath) continue;
      const fromFile = readJson(join(install.installPath, '.mcp.json'));
      const inline = readJson(join(install.installPath, '.claude-plugin', 'plugin.json')).mcpServers;
      const all = { ...servers(fromFile.mcpServers ?? fromFile), ...(inline && typeof inline === 'object' ? servers(inline) : {}) };
      const plugin = id.split('@')[0];
      for (const [name, entry] of Object.entries(all)) {
        const full = `plugin:${plugin}:${name}`;
        rows.set(full, { agent: this.agent, name: full, state: off.has(full) ? 'off' : 'on', why: off.has(full) ? 'switched off in this folder' : undefined, from: `plugin ${plugin}`, managed: false, ...describe(entry) });
      }
    }

    const connectorsOff = [...off].filter((n) => n.startsWith('claude.ai ')).map((n) => n.slice('claude.ai '.length));
    notes.push(`Claude Code also gets your claude.ai connectors. They are set on your account and no file lists them.${connectorsOff.length ? ` Switched off in this folder: ${connectorsOff.sort().join(', ')}.` : ' None is switched off in this folder.'}`);
    const waiting = [...rows.values()].filter((r) => r.state === 'waiting');
    if (waiting.length) notes.push(`Claude Code: ${waiting.length} server(s) from a project file are waiting for approval in this folder. Each folder approves them separately, so a session started here does not have them yet.`);
    const stale = [...approved].filter((n) => chain.length > 0 && ![...rows.values()].some((r) => r.name === n));
    if (stale.length) notes.push(`Claude Code: this folder approves ${stale.length} server name(s) that no project file defines any more: ${stale.sort().join(', ')}.`);
    return { rows: [...rows.values()], notes };
  }

  raw(folder: string): RawServer[] {
    const state = readJson(this.files.state);
    const userFile = this.files.state;
    const here: Json = state.projects?.[folder] ?? {};
    const off = new Set(list(here.disabledMcpServers));
    const out = new Map<string, RawServer>();
    const add = (name: string, entry: Json, where: string, file: string) => out.set(name, { agent: this.agent, name, entry, where, file, off: off.has(name) });
    for (const [name, entry] of Object.entries(servers(state.mcpServers))) add(name, entry, 'everywhere', userFile);
    const chain: string[] = [];
    for (let dir = folder; ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.mcp.json'))) chain.unshift(join(dir, '.mcp.json'));
      if (dirname(dir) === dir) break;
    }
    for (const file of chain) {
      const body = readJson(file);
      for (const [name, entry] of Object.entries(servers(body.mcpServers ?? body))) add(name, entry, dirname(file), file);
    }
    for (const [name, entry] of Object.entries(servers(here.mcpServers))) add(name, entry, folder, userFile);
    return [...out.values()];
  }

  folders(): KnownFolder[] {
    const state = readJson(this.files.state);
    const out: KnownFolder[] = [];
    for (const [path, entry] of Object.entries((state.projects ?? {}) as Record<string, Json>)) {
      const has: string[] = [];
      const own = Object.keys(servers(entry.mcpServers));
      if (own.length) has.push(`its own servers: ${own.join(', ')}`);
      if (list(entry.disabledMcpServers).length) has.push(`${list(entry.disabledMcpServers).length} switched off`);
      if (list(entry.enabledMcpjsonServers).length) has.push(`${list(entry.enabledMcpjsonServers).length} approved`);
      if (list(entry.disabledMcpjsonServers).length) has.push(`${list(entry.disabledMcpjsonServers).length} turned down`);
      if (has.length) out.push({ agent: this.agent, path, exists: existsSync(path), has });
    }
    return out;
  }
}

export const tilde = (path: string, home: string = homedir()) => (path === home ? '~' : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
