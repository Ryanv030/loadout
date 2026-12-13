import type { CatalogServerGroup, CatalogServerItem, ServerPlacement } from './catalog';
import type { SignInStates } from './sign-ins';
import { filterCatalog, matchesFilter, stateMap, type ServerFilter } from './sign-ins-view';
import { serviceName } from './services';
import type { Origin } from './origin';
import type { Source } from './sources';

export const quantity = (count: number, noun: string) => count + ' ' + noun + (count === 1 ? '' : 's');

export function scopeLabel(placement: ServerPlacement) {
  if (placement.kind === 'client') return 'Client managed';
  if (placement.kind === 'off') return 'Off everywhere';
  if (placement.kind === 'unknown') return 'Custom rule';
  const label = placement.kind === 'everywhere' ? 'Everywhere' : placement.folders.length === 1 ? placement.folders[0].label : quantity(placement.folders.length, 'folder');
  return placement.except.length ? label + ' except ' + placement.except.length : label;
}

export type View = 'all' | 'attention' | 'never';
export type Filter = Exclude<ServerFilter, View> | 'all' | 'off' | 'browser' | 'remote' | Origin['kind'] | 'unknown';
export type Selection = { filter: Filter; view: View; query: string; source?: Source };
export const everything: Selection = { filter: 'all', view: 'all', query: '' };

export function serverRows(groups: CatalogServerGroup[], data: SignInStates, selection: Selection) {
  const { filter, view, query, source } = selection;
  const states = stateMap(data);
  const scoped = filterCatalog(groups, data, view, query);
  const rows = scoped.flatMap(group => group.rows);
  function matches(row: CatalogServerItem) {
    if (source && !source.servers.includes(row.name)) return false;
    switch (filter) {
      case 'off': return row.placement.kind === 'off';
      case 'browser': return row.signIn;
      case 'remote': return !row.local;
      case 'unknown': return !row.origin;
      case 'package': case 'provider': case 'script': return row.origin?.kind === filter;
      default: return matchesFilter(row, states.get(row.name), filter);
    }
  }
  const rank = (row: CatalogServerItem) => {
    const state = row.signIn && states.get(row.name);
    return state === 'sign-in' ? 0 : state === 'down' ? 1 : 2;
  };
  return rows.filter(matches)
    .sort((left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name));
}

export type Stack = { id: string; title: string; rows: CatalogServerItem[]; matches: CatalogServerItem[] };

function stackId(row: CatalogServerItem) {
  // A suite like Google Workspace is several products. A service such as
  // Brevo is one product with separate servers for individual capabilities.
  const group = row.group?.toLowerCase();
  const origin = row.origin;
  if (row.group && group !== 'google' && group !== 'shopify') return 'group:' + row.group;
  if (origin?.kind === 'provider') return 'host:' + origin.host;
  if (origin?.kind === 'package') return 'package:' + origin.package;
  return 'server:' + row.name;
}

// Keep stacks stable while filtering. A filtered tile opens the exact matches,
// never a different connection that happens to share the same display name.
export function serviceStacks(groups: CatalogServerGroup[], matches: CatalogServerItem[]): Stack[] {
  const stacks = new Map<string, Stack>();
  for (const row of groups.flatMap(group => group.rows)) {
    const id = stackId(row);
    const stack = stacks.get(id);
    if (stack) stack.rows.push(row);
    else stacks.set(id, { id, title: serviceName(row), rows: [row], matches: [] });
  }
  for (const row of matches) stacks.get(stackId(row))?.matches.push(row);
  const titles = new Set<string>();
  const repeated = new Set<string>();
  for (const stack of stacks.values()) {
    const origin = stack.rows[0].origin;
    if (stack.rows.length > 1) {
      if (stack.id.startsWith('group:')) stack.title = stack.id.slice(6);
      else if (origin?.kind === 'provider' && origin.provider === 'Brevo') stack.title = 'Brevo';
    }
    if (titles.has(stack.title)) repeated.add(stack.title);
    titles.add(stack.title);
  }
  for (const stack of stacks.values()) {
    if (repeated.has(stack.title)) stack.title += ' · ' + stack.rows[0].name;
  }
  return [...stacks.values()].sort((a, b) => a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en'));
}

export function sharedScope(rows: CatalogServerItem[]) {
  if (!rows.length) return null;
  const first = rows[0].placement;
  if (rows.length === 1) return scopeLabel(first);
  const rule = JSON.stringify(first);
  return rows.every(row => JSON.stringify(row.placement) === rule) ? scopeLabel(first) : null;
}

export type AccessChange = { server: string; line: string };

export async function submit<T>(endpoint: string, fields: Record<string, string>): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/mcp/' + endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields), signal: AbortSignal.timeout(75_000),
    });
  } catch {
    throw Error('Could not reach Loadout. Reload to check the latest state.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw Error(result?.error || 'Could not complete the request. Try again.');
  return result;
}
