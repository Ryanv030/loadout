// Codex. Checked against `codex mcp list --json` on 2026-11-28 (0.172.0):
// - servers are the [mcp_servers.<name>] tables of ~/.codex/config.toml, off with `enabled = false`
// - they apply in every folder. A .codex/config.toml inside a project was not picked up by `codex mcp list`
//   in a test, trusted or not, so Codex is treated as having no per-folder switch until that is shown otherwise.
// - Codex plugins add servers that no table lists. They are read from Codex itself when it is installed.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { describe } from './types.ts';
import type { Adapter, KnownFolder, RawServer, Report, Row } from './types.ts';

type Json = Record<string, any>;

// CODEX_HOME moves Codex's settings folder, which is how the tests run against a throwaway copy.
export function codexFile(home?: string): string {
  const dir = home === undefined ? process.env.CODEX_HOME : undefined;
  return join(dir ?? join(home ?? homedir(), '.codex'), 'config.toml');
}

export class Codex implements Adapter {
  agent = 'Codex';
  id = 'codex';
  private home: string;
  private askCodex: boolean;
  private file: string;
  constructor(home?: string, askCodex = true) {
    this.home = home ?? homedir();
    this.file = codexFile(home);
    this.askCodex = askCodex;
  }

  read(_folder: string): Report {
    const file = this.file;
    const rows: Row[] = [];
    const notes: string[] = [];
    let config: Json = {};
    try {
      config = parse(readFileSync(file, 'utf8')) as Json;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') notes.push(`Codex: its settings file could not be read (${(err as Error).message.split('\n')[0]}).`);
    }
    for (const [name, entry] of Object.entries((config.mcp_servers ?? {}) as Record<string, Json>)) {
      const off = entry.enabled === false;
      rows.push({ agent: this.agent, name, state: off ? 'off' : 'on', why: off ? 'switched off everywhere' : undefined, from: 'everywhere', file, managed: true, ...describe(entry) });
    }
    if (this.askCodex) {
      const asked = spawnSync('codex', ['mcp', 'list', '--json'], { encoding: 'utf8', timeout: 5000, cwd: this.home });
      try {
        for (const s of JSON.parse(asked.stdout) as Json[]) {
          if (rows.some((r) => r.name === s.name)) continue;
          const t = s.transport ?? {};
          rows.push({ agent: this.agent, name: String(s.name), state: s.enabled === false ? 'off' : 'on', why: s.enabled === false ? 'switched off by Codex' : undefined, from: 'a Codex plugin', managed: false, ...describe({ command: t.command, url: t.url }) });
        }
      } catch {
        notes.push('Codex: could not ask Codex for its plugin servers, so only the servers in its settings file are shown.');
      }
    }
    notes.push('Codex has one list for every folder. Which folders a catalog server offers tools in is the catalog\'s "on", the same as in every other agent.');
    return { rows, notes };
  }

  raw(_folder: string): RawServer[] {
    const file = this.file;
    try {
      const config = parse(readFileSync(file, 'utf8')) as Json;
      return Object.entries((config.mcp_servers ?? {}) as Record<string, Json>).map(([name, entry]) => ({ agent: this.agent, name, entry, where: 'everywhere', file, off: entry.enabled === false }));
    } catch {
      return [];
    }
  }

  folders(): KnownFolder[] {
    return [];
  }
}
