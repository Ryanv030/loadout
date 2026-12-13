// mcp-catalog list: what is live where. Computed from each agent's real files every time it runs,
// so it cannot drift from them. Reads only; it changes no file.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { loadCatalog, byTag, placedIn, placementWords, loginRefs } from './catalog.ts';
import type { Catalog } from './catalog.ts';
import { Antigravity } from './adapters/antigravity.ts';
import { ClaudeCode, tilde } from './adapters/claude-code.ts';
import { Codex } from './adapters/codex.ts';
import type { Adapter, KnownFolder, Row } from './adapters/types.ts';
import { readRecord } from './store.ts';
import { keyPresent, missingNote, vaultAllowed } from './keys.ts';
import type { Settings } from './keys.ts';
import type { Server } from './catalog.ts';

// Whether a catalog server's login is in place. Looks for the Keychain item; never reads a key's value.
export function loginState(name: string, s: Server, settings?: Settings): string {
  const l = s.login;
  if (l.kind === 'none') return 'needs no login';
  const missing = loginRefs(l)
    .filter((r) => (!settings || vaultAllowed(r, settings)) && !keyPresent(r))
    .map(missingNote);
  if (l.kind === 'sign-in') {
    if (missing.length) return `SIGN-IN APP MISSING from the Keychain: ${missing.join(', ')}`;
    return readRecord(name)?.tokens?.access_token ? 'signed in' : `NOT signed in (run: mcp-catalog login ${name})`;
  }
  return missing.length ? `KEY MISSING from the Keychain: ${missing.join(', ')}` : 'key is in the Keychain';
}

export const adapters = (): Adapter[] => [new ClaudeCode(), new Codex(), new Antigravity()];

// `here` is the catalog's folder rule for this folder: false means every agent holds the pointer and the
// server offers no tools in a session started here.
export type Line = { name: string; managed: boolean; perAgent: Record<string, Row | undefined>; login: Row['login']; catalog?: string; here?: boolean; couldBe: string[] };
export type CatalogLine = { name: string; group?: string; tags: string[]; note?: string; login: string; on: string; here: boolean; usedBy: string[] };
export type Listing = { folder: string; agents: string[]; lines: Line[]; catalog: CatalogLine[]; notes: string[] };

const addressOf = (url: string) => {
  const u = new URL(url);
  return `${u.host}${u.pathname.replace(/\/$/, '')}`;
};

export function buildListing(folder: string, catalog: Catalog, using: Adapter[] = adapters()): Listing {
  const notes: string[] = [];
  const byName = new Map<string, Line>();
  for (const adapter of using) {
    const report = adapter.read(folder);
    notes.push(...report.notes);
    for (const row of report.rows) {
      const line = byName.get(row.name) ?? { name: row.name, managed: row.managed, perAgent: {}, login: row.login, couldBe: [] };
      line.perAgent[adapter.agent] = row;
      line.managed = line.managed && row.managed;
      if (row.catalog) {
        line.catalog = row.catalog;
        line.here = placedIn(catalog.servers[row.catalog], folder);
      }
      if (row.login === 'in-file') line.login = 'in-file'; // the one worth seeing wins
      if (!row.catalog && row.address) {
        for (const [cname, c] of Object.entries(catalog.servers)) if (c.remote && addressOf(c.remote.url) === row.address && !line.couldBe.includes(cname)) line.couldBe.push(cname);
      }
      byName.set(row.name, line);
    }
  }
  const lines = [...byName.values()].sort((a, b) => Number(b.managed) - Number(a.managed) || a.name.localeCompare(b.name));
  const cat: CatalogLine[] = Object.entries(catalog.servers).map(([name, s]) => {
    const usedBy = lines.flatMap((l) => Object.values(l.perAgent).filter((r) => r && r.catalog === name && r.state === 'on').map((r) => r!.agent));
    return { name, group: s.group, tags: s.tags ?? [], note: s.note, login: loginState(name, s), on: placementWords(s), here: placedIn(s, folder), usedBy };
  });
  if (lines.some((l) => l.login === 'in-file')) notes.unshift('A key is written straight into a settings file for at least one server (marked KEY IN THE FILE). It should move to the Keychain.');
  return { folder, agents: using.map((a) => a.agent), lines, catalog: cat, notes };
}

const LOGIN: Record<Row['login'], string> = {
  catalog: 'the catalog',
  keychain: 'key from the Keychain',
  'in-file': 'KEY IN THE FILE',
  'env-in-file': 'values in the file',
  own: "the agent's own sign-in",
  none: 'nothing',
};
const FROM = (from: string) => (from === 'everywhere' ? 'everywhere' : from === 'this folder only' ? 'this folder' : from.startsWith('project file') ? 'project file' : from.startsWith('plugin') || from.includes('plugin') ? 'plugin' : from);

function cell(row: Row | undefined, here?: boolean): string {
  if (!row) return '-';
  if (row.state === 'on' && here === false) return 'no tools here (folder rule)';
  const word = row.state === 'waiting' ? 'not approved' : row.state;
  return `${word} (${FROM(row.from)})`;
}

function table(head: string[], body: string[][]): string {
  const width = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(width[i]))).join('  ').trimEnd();
  return [fmt(head), fmt(width.map((w) => '-'.repeat(w))), ...body.map(fmt)].join('\n');
}

export function printListing(l: Listing): string {
  const out: string[] = [];
  out.push(`MCP servers for a session started in ${tilde(l.folder)}`, '');
  const body = l.lines.map((line) => [
    line.name,
    ...l.agents.map((a) => cell(line.perAgent[a], line.here)),
    LOGIN[line.login],
    !line.managed ? 'not managed' : line.catalog ? `yes: ${line.catalog}` : line.couldBe.length ? `no (could be ${line.couldBe.join(' or ')})` : 'no',
  ]);
  out.push(table(['SERVER', ...l.agents.map((a) => a.toUpperCase()), 'LOGS IN WITH', 'IN THE CATALOG'], body));
  const count = (agent: string, state: Row['state']) => l.lines.filter((x) => x.perAgent[agent]?.state === state && !(state === 'on' && x.here === false)).length;
  const held = (agent: string) => l.lines.filter((x) => x.perAgent[agent]?.state === 'on' && x.here === false).length;
  out.push('', l.agents.map((a) => `${a}: ${count(a, 'on')} on, ${count(a, 'off')} off${count(a, 'waiting') ? `, ${count(a, 'waiting')} not approved` : ''}${held(a) ? `, ${held(a)} with no tools here` : ''}`).join('.  ') + '.');
  out.push('', 'In the catalog:');
  if (!l.catalog.length) out.push('  (empty)');
  else out.push(...table(['SERVER', 'GROUP', 'TAGS', 'LOGIN', 'ON FOR', 'HERE', 'POINTER IN'], l.catalog.map((c) => [c.name, c.group ?? '-', c.tags.join(', ') || '-', c.login, c.on.replaceAll(homedir(), '~'), c.here ? 'on' : 'off', c.usedBy.length ? c.usedBy.join(', ') : 'no agent yet'])).split('\n').map((x) => `  ${x}`));
  if (l.notes.length) out.push('', 'Notes:', ...l.notes.map((n) => `  - ${n}`));
  return out.join('\n');
}

// mcp-catalog tags: every tag with its servers, or one tag with where each of its servers is on.
export function printTags(catalog: Catalog, tag?: string): string {
  const tags = byTag(catalog);
  if (tag === undefined) {
    if (![...tags.keys()].some(Boolean)) return 'No server in the catalog has a tag yet.';
    return table(['TAG', 'SERVERS'], [...tags].map(([t, names]) => [t || '(no tag)', names.join(', ')]));
  }
  const names = tags.get(tag);
  if (!names) throw new Error(`no server has the tag "${tag}" (tags in use: ${[...tags.keys()].filter(Boolean).join(', ') || 'none'})`);
  return table(['SERVER', 'TAGS', 'LOGIN', 'ON FOR'], names.map((n) => [n, (catalog.servers[n].tags ?? []).join(', '), loginState(n, catalog.servers[n]), placementWords(catalog.servers[n]).replaceAll(homedir(), '~')]));
}

export function knownFolders(using: Adapter[] = adapters()): KnownFolder[] {
  return using.flatMap((a) => a.folders()).sort((x, y) => Number(x.exists) - Number(y.exists) || x.path.localeCompare(y.path));
}

export function printFolders(folders: KnownFolder[]): string {
  const gone = folders.filter((f) => !f.exists);
  const out = ['Folders an agent holds server settings for', ''];
  out.push(table(['FOLDER', 'AGENT', 'THERE?', 'WHAT IT HOLDS'], folders.map((f) => [tilde(f.path), f.agent, f.exists ? 'yes' : 'GONE', f.has.join('; ')])));
  out.push('', `${folders.length} folders, ${gone.length} of them no longer exist. Settings for a folder that is gone do nothing.`);
  return out.join('\n');
}

export function runList(opts: { folder?: string; json: boolean; folders: boolean }): string {
  if (opts.folders) {
    const f = knownFolders();
    return opts.json ? JSON.stringify(f, null, 2) : printFolders(f);
  }
  const folder = realpathSync(opts.folder ?? process.cwd());
  const listing = buildListing(folder, loadCatalog());
  if (!opts.json) return printListing(listing);
  // The machine form drops the internal address field as well: names and states only.
  return JSON.stringify(listing, (k, v) => (k === 'address' || k === 'file' ? undefined : v), 2);
}
