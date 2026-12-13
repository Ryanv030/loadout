import type { CatalogEntry } from './entries';
import { expandHome, keptExcept, plainFolder } from './placement';
import { tilde } from './paths';

// Display model shared by the grid and server details.
// every catalog server grouped by its catalog group, with its tags, whether it
// runs locally on this Mac, whether it uses a browser sign-in, its Keychain
// item pointer names (<service>/<item> only, never values), and where it is
// enabled. Pure and read-only: no remote URL, command, arguments, env, raw
// secret, or note ever reaches a row.

const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_FOLDER_CHARS = 300;

export type PlacementFolder = {
  path: string;
  display: string;
  label: string;
  linked: boolean;
};

export type ServerPlacement =
  | { kind: 'everywhere'; except: PlacementFolder[] }
  | { kind: 'folders'; folders: PlacementFolder[]; except: PlacementFolder[] }
  | { kind: 'off' }
  | { kind: 'client' }
  | { kind: 'unknown' };

export type CatalogServerItem = {
  name: string;
  group: string | null;
  tags: string[];
  local: boolean;
  signIn: boolean;
  keyRefs: string[];
  onePassword?: boolean;
  origin?: CatalogEntry['origin'];
  placement: ServerPlacement;
};

export type CatalogServerGroup = {
  group: string | null;
  rows: CatalogServerItem[];
};

const shortLabel = (path: string, display: string) => {
  if (display === '~') return '~';
  return path.replace(/\/+$/, '').split('/').pop() || display;
};

function toFolders(home: string, list: readonly string[], agentFolders?: ReadonlySet<string>): PlacementFolder[] {
  const seen = new Set<string>();
  const out: PlacementFolder[] = [];
  for (const raw of list) {
    if (raw.length === 0 || raw.length > MAX_FOLDER_CHARS || CONTROL.test(raw)) continue;
    if (!(raw.startsWith('/') || raw === '~' || raw.startsWith('~/'))) continue;
    const path = expandHome(home, raw);
    if (!plainFolder(path) || seen.has(path)) continue;
    seen.add(path);
    const display = tilde(home, path);
    out.push({
      path,
      display,
      label: shortLabel(path, display),
      linked: agentFolders ? agentFolders.has(path) : false,
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label) || a.display.localeCompare(b.display));
}

function placementOf(home: string, entry: CatalogEntry, agentFolders?: ReadonlySet<string>): ServerPlacement {
  if (entry.on === null || entry.except === null) return { kind: 'unknown' };
  const activeExcept = keptExcept(home, entry.on, entry.except);
  if (entry.on === 'everywhere') {
    return { kind: 'everywhere', except: toFolders(home, activeExcept, agentFolders) };
  }
  if (entry.on.length === 0) return { kind: 'off' };
  const folders = toFolders(home, entry.on, agentFolders);
  if (folders.length === 0) return { kind: 'unknown' };
  return { kind: 'folders', folders, except: toFolders(home, activeExcept, agentFolders) };
}

// Every catalog server grouped by `group` (a-z, ungrouped last), sorted by name within each group.
export function catalogGroups(
  home: string,
  servers: Map<string, CatalogEntry>,
  agentFolders?: ReadonlySet<string>,
): CatalogServerGroup[] {
  const byGroup = new Map<string | null, CatalogServerItem[]>();
  for (const s of servers.values()) {
    const list = byGroup.get(s.group) ?? [];
    list.push({
      name: s.name,
      group: s.group,
      tags: s.tags,
      local: s.local,
      signIn: s.signIn,
      keyRefs: s.keyRefs,
      ...(s.origin ? { origin: s.origin } : {}),
      ...(s.onePassword ? { onePassword: true } : {}),
      placement: placementOf(home, s, agentFolders),
    });
    byGroup.set(s.group, list);
  }
  return [...byGroup]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([group, rows]) => ({ group, rows: rows.sort((x, y) => x.name.localeCompare(y.name)) }));
}
