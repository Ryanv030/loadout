// Antigravity (Gemini). Checked live on 2026-12-07 against antigravity 1.5.19 (`agy` CLI and T3 Code's
// `antigravity acp`):
// - standalone `agy` CLI and Antigravity IDE read ~/.gemini/config/mcp_config.json
// - T3 Code runs `antigravity acp --gemini-dir ~/.t3/userdata/providers/antigravity/<id> --app-data-dir antigravity-acp`,
//   which reads ONLY <gemini-dir>/config/mcp_config.json and ignores ~/.gemini/config/mcp_config.json
// - servers are under `mcpServers` ({ command, args, env?, disabled? } or { url | serverUrl, headers?, disabled? })
// - `agy mcp disable <name>` sets `disabled: true`; empty (0-byte) files are valid and mean no servers
// - one global list per `--gemini-dir` (no workspace/per-folder mcp_config.json overrides); `antigravity acp`
//   passes cwd and T3CODE_THREAD_ID / MCP_CATALOG_THREAD straight through to stdio servers
// - enabled plugins under `<config-dir>/plugins/<name>/mcp_config.json` add unmanaged servers
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { tilde } from './claude-code.ts';
import { describe } from './types.ts';
import type { Adapter, KnownFolder, RawServer, Report, Row } from './types.ts';

type Json = Record<string, any>;

const serversMap = (v: unknown): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json>) : {};

// Strip // and /* */ comments outside strings and trailing commas before } or ], matching Antigravity's
// JSONC parser for mcp_config.json.
function stripJsonc(raw: string): string {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      if (i < raw.length) out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

// Parse an Antigravity JSON/JSONC config file. Empty (0-byte) and whitespace-only files mean {}.
export function parseAntigravityJson(raw: string): Json {
  const cleaned = raw.replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    parsed = JSON.parse(stripJsonc(cleaned));
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('expected a JSON object');
  }
  return parsed as Json;
}

function canonicalPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    try {
      return join(realpathSync(dirname(file)), basename(file));
    } catch {
      return file;
    }
  }
}

// Every mcp_config.json file Antigravity reads on this machine: the global ~/.gemini/config/mcp_config.json
// plus one per T3 Code provider instance under ~/.t3/userdata/providers/antigravity/*/config/mcp_config.json.
// ANTIGRAVITY_CONFIG_DIR (one dir, or colon-separated dirs) overrides this for tests against throwaway copies.
export function antigravityFiles(home?: string): string[] {
  const envDir = home === undefined ? process.env.ANTIGRAVITY_CONFIG_DIR : undefined;
  const candidates: string[] = [];
  if (envDir !== undefined) {
    for (const dir of envDir.split(':').filter(Boolean)) {
      candidates.push(join(dir, 'mcp_config.json'));
    }
  } else {
    const h = home ?? homedir();
    candidates.push(join(h, '.gemini', 'config', 'mcp_config.json'));
    const t3Root = join(h, '.t3', 'userdata', 'providers', 'antigravity');
    if (existsSync(t3Root)) {
      try {
        const entries = readdirSync(t3Root, { withFileTypes: true })
          .filter((d) => !d.name.startsWith('.') && (d.isDirectory() || d.isSymbolicLink()))
          .map((d) => d.name)
          .sort();
        for (const name of entries) {
          candidates.push(join(t3Root, name, 'config', 'mcp_config.json'));
        }
      } catch {
        /* ignore unreadable T3 providers dir */
      }
    }
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const file of candidates) {
    const key = canonicalPath(file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

export function readAntigravityFile(file: string): { body: Json; error?: string } {
  try {
    return { body: parseAntigravityJson(readFileSync(file, 'utf8')) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { body: {} };
    return { body: {}, error: (err as Error).message.split('\n')[0] };
  }
}

const isOff = (entry: Json) => entry.disabled === true || entry.enabled === false;
const describeEntry = (entry: Json) =>
  describe(entry.url === undefined && typeof entry.serverUrl === 'string' ? { ...entry, url: entry.serverUrl } : entry);

export class Antigravity implements Adapter {
  agent = 'Antigravity';
  id = 'antigravity';
  private home: string;
  private files: string[];
  constructor(home?: string) {
    this.home = home ?? homedir();
    this.files = antigravityFiles(home);
  }

  read(_folder: string): Report {
    const rows = new Map<string, Row>();
    const notes: string[] = [];
    const perServer = new Map<string, { file: string; entry: Json; off: boolean }[]>();

    for (const file of this.files) {
      const { body, error } = readAntigravityFile(file);
      if (error) {
        notes.push(`Antigravity: ${tilde(file, this.home)} could not be read (${error}).`);
        continue;
      }
      for (const [name, entry] of Object.entries(serversMap(body.mcpServers))) {
        if (!entry || typeof entry !== 'object') continue;
        const list = perServer.get(name) ?? [];
        list.push({ file, entry, off: isOff(entry) });
        perServer.set(name, list);
      }

      // Enabled plugin MCP servers in <config-dir>/plugins/<plugin>/mcp_config.json (shown, never managed).
      const configDir = dirname(file);
      const pluginsDir = join(configDir, 'plugins');
      if (existsSync(pluginsDir)) {
        const cfg = readAntigravityFile(join(configDir, 'config.json')).body;
        const pluginFlags = serversMap(cfg.plugins);
        try {
          for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
            if (pluginFlags[entry.name]?.enabled === false) continue;
            const pluginMcp = join(pluginsDir, entry.name, 'mcp_config.json');
            if (!existsSync(pluginMcp)) continue;
            const { body: pBody } = readAntigravityFile(pluginMcp);
            for (const [sname, sentry] of Object.entries(serversMap(pBody.mcpServers))) {
              if (!sentry || typeof sentry !== 'object') continue;
              const off = isOff(sentry);
              const full = `plugin:${entry.name}:${sname}`;
              rows.set(full, {
                agent: this.agent,
                name: full,
                state: off ? 'off' : 'on',
                why: off ? 'switched off in plugin config' : undefined,
                from: `plugin ${entry.name}`,
                file: pluginMcp,
                managed: false,
                ...describeEntry(sentry),
              });
            }
          }
        } catch {
          /* ignore unreadable plugins dir */
        }
      }
    }

    for (const [name, hits] of perServer) {
      const active = hits.find((h) => !h.off) ?? hits[0];
      const allOff = hits.every((h) => h.off);
      rows.set(name, {
        agent: this.agent,
        name,
        state: allOff ? 'off' : 'on',
        why: allOff ? 'switched off everywhere' : undefined,
        from: 'everywhere',
        file: active.file,
        managed: true,
        ...describeEntry(active.entry),
      });
      if (this.files.length > 1) {
        const missing = this.files.filter((f) => !hits.some((h) => h.file === f));
        const mixed = !allOff && hits.some((h) => h.off);
        if (missing.length || mixed) {
          notes.push(
            `Antigravity: ${name} differs across config files (in ${hits.map((h) => `${tilde(h.file, this.home)}${h.off ? ' [off]' : ''}`).join(', ')}${missing.length ? `; missing from ${missing.map((f) => tilde(f, this.home)).join(', ')}` : ''}).`,
          );
        }
      }
    }

    notes.push('Antigravity has one list for every folder. Which folders a catalog server offers tools in is the catalog\'s "on", the same as in every other agent.');
    return { rows: [...rows.values()], notes };
  }

  raw(_folder: string): RawServer[] {
    const out = new Map<string, RawServer>();
    for (const file of this.files) {
      const { body, error } = readAntigravityFile(file);
      if (error) continue;
      for (const [name, entry] of Object.entries(serversMap(body.mcpServers))) {
        if (!entry || typeof entry !== 'object') continue;
        const off = isOff(entry);
        const prev = out.get(name);
        if (!prev || (prev.off && !off)) {
          out.set(name, { agent: this.agent, name, entry, where: 'everywhere', file, off });
        }
      }
    }
    return [...out.values()];
  }

  folders(): KnownFolder[] {
    return [];
  }
}
