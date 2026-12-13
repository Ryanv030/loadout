import { dirname, isAbsolute, join } from 'node:path';

import { readPlacements } from './entries';
import { cleanText, isObject } from './servers';
import type { CatalogPaths } from './paths';

export type Vault = { id: string; name: string };
export type Source = { label: string; allowed: boolean; servers: string[]; fields: number };
export type Sources = { vaults: Source[]; unavailable: boolean };
export const vaultId = /^[a-z0-9]{26}$/;
export const settingsFile = (catalog: string) => process.env.MCP_CATALOG_SETTINGS ?? join(dirname(catalog), 'settings.json');

export function vaultName(name: unknown) {
  const label = cleanText(name, 100)?.trim();
  return label && !/op:\/\/|[a-z0-9]{26}/i.test(label) ? label : null;
}

export function parseSettings(text: string) {
  const data: unknown = JSON.parse(text);
  if (!isObject(data) || (data.allowedVaults !== undefined && !Array.isArray(data.allowedVaults))) throw Error('Invalid settings');
  const vaults = new Map<string, string>();
  for (const entry of data.allowedVaults ?? []) {
    if (!isObject(entry) || typeof entry.id !== 'string' || !vaultId.test(entry.id)) throw Error('Invalid vault');
    vaults.set(entry.id, vaultName(entry.name) ?? 'Unnamed vault');
  }
  return { data, vaults };
}

export async function settingsText(read: (path: string) => Promise<string>, path: string) {
  try {
    return await read(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function catalogWithSources(io: Parameters<typeof readPlacements>[0], paths: CatalogPaths) {
  const refs = new Map<string, { names: Set<string>; fields: Set<string> }>();
  const catalog = await readPlacements(io, paths, (server, id, ref) => {
    const group = refs.get(id) ?? { names: new Set<string>(), fields: new Set<string>() };
    group.names.add(server);
    group.fields.add(ref);
    refs.set(id, group);
  });
  let allowed = new Map<string, string>();
  let unavailable = false;
  try {
    const file = settingsFile(paths.catalog);
    if (!isAbsolute(file) || !isAbsolute(paths.catalog) || file === paths.catalog) throw Error('Invalid settings path');
    allowed = parseSettings((await settingsText(path => io.readFile(path), file)) ?? '{}').vaults;
  } catch {
    unavailable = true;
  }
  const ids = new Set([...allowed.keys(), ...refs.keys()]);
  const vaults = [...ids].map((id, index) => {
    const group = refs.get(id);
    const name = allowed.get(id);
    const repeated = name && [...allowed.values()].filter(label => label === name).length > 1;
    const label = name ? (repeated ? name + ' (' + (index + 1) + ')' : name) : 'Unlisted vault ' + (index + 1);
    return { label, allowed: allowed.has(id), servers: [...(group?.names ?? [])].sort(), fields: group?.fields.size ?? 0 };
  });
  return { catalog, sources: { vaults, unavailable } };
}
