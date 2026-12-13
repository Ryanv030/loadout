import { join, posix } from 'node:path';

import { tilde } from './paths';

// The catalog's one rule for where a server is on: "everywhere", or a list of folders, each covering itself and
// everything under it, less the folders in its "except" list, each of which
// also covers itself and everything under it. Pure: the same reading of a folder list as mcp-catalog's
// own `checkPlacement` and `placedIn`, so a list the app writes always passes
// the catalog's check, and the page says what the bridge will do.

export type Placement = 'everywhere' | string[];

// The rule as written, or null when it is neither "everywhere" nor a list of strings.
export function parsePlacement(v: unknown): Placement | null {
  if (v === 'everywhere') return v;
  return Array.isArray(v) && v.every((f) => typeof f === 'string') ? [...v] : null;
}

// The folders a server is off in although its rule covers them. Absent is none; null when it is
// not a list of strings.
export function parseExcept(v: unknown): string[] | null {
  if (v === undefined) return [];
  return Array.isArray(v) && v.every((f) => typeof f === 'string') ? [...v] : null;
}

const homeOf = (home: string) => home.replace(/\/+$/, '') || '/';

// A listed folder as a full path: `~` is the home folder, as mcp-catalog expands it.
export function expandHome(home: string, f: string): string {
  const h = homeOf(home);
  return f === '~' ? h : f.startsWith('~/') ? join(h, f.slice(2)) : f;
}

// A folder the way the catalog writes it: `~/...` under the home folder, else the full path.
export const catalogSpelling = (home: string, folder: string) => tilde(homeOf(home), folder);

// `inner` is `outer` or under it.
const covers = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`);

// What mcp-catalog's check says about a folder list, in its own words. Empty means sound.
export function placementProblems(home: string, list: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of list) {
    if (typeof f !== 'string' || f.length === 0 || !(f.startsWith('/') || f === '~' || f.startsWith('~/'))) out.push(`folder "${String(f)}" must start with / or ~/`);
    else if (f.length > 1 && f.endsWith('/')) out.push(`folder "${f}" must not end with /`);
    else if (seen.has(expandHome(home, f))) out.push(`folder "${f}" is listed twice`);
    else seen.add(expandHome(home, f));
  }
  for (const x of seen) for (const y of seen) if (x !== y && x.startsWith(`${y}/`)) out.push(`folder "${x}" is already covered by "${y}"`);
  return out;
}

// Where a server stands for one folder. `through` names the listed folder above it, as written.
// `except` is off in this folder by its own line in the except list; `exceptAbove` is off through
// an except folder above it, named as written.
export type FolderState =
  | { kind: 'everywhere' }
  | { kind: 'here' }
  | { kind: 'through'; folder: string }
  | { kind: 'off' }
  | { kind: 'except' }
  | { kind: 'exceptAbove'; folder: string };

// A session in the folder gets the server.
export const isOnHere = (state: { kind: string }) => state.kind === 'everywhere' || state.kind === 'here' || state.kind === 'through';
// The folder card has a switch for it: every state but an except folder above and a rule the app
// does not know.
export const hasFolderSwitch = (state: { kind: string }) => isOnHere(state) || state.kind === 'off' || state.kind === 'except';

// A full path as the disk has it, links followed. The bridge compares folders that way, so the
// app does too wherever it says what a session gets. Without one, folders are compared as written.
export type Real = (path: string) => string;
const asWritten: Real = (p) => p;

// A `Real` for these full paths, each looked up once. A path that cannot be looked up stays as
// written, as in mcp-catalog.
export async function realOf(paths: Iterable<string>, realpath: (path: string) => Promise<string>): Promise<Real> {
  const found = new Map<string, string>();
  await Promise.all(
    [...new Set(paths)]
      .filter((p) => p.startsWith('/'))
      .map(async (p) => {
        try {
          found.set(p, await realpath(p));
        } catch {
          found.set(p, p);
        }
      }),
  );
  return (p) => found.get(p) ?? p;
}

// Every folder the lists name, as full paths, for `realOf`.
export const listedPaths = (home: string, placements: Iterable<Placement | null>) =>
  [...placements].flatMap((on) => (Array.isArray(on) ? on.map((f) => expandHome(home, f)) : []));

// Folders are compared the way the bridge compares them: `~` expanded, then as the disk has them.
// An except folder counts only where the rule covers the folder.
export function folderState(home: string, on: Placement, folder: string, real: Real = asWritten, except: readonly string[] = []): FolderState {
  const here = real(folder);
  const base = ((): FolderState => {
    if (on === 'everywhere') return { kind: 'everywhere' };
    if (on.some((f) => real(expandHome(home, f)) === here)) return { kind: 'here' };
    const above = on.find((f) => covers(real(expandHome(home, f)), here));
    return above === undefined ? { kind: 'off' } : { kind: 'through', folder: above };
  })();
  if (base.kind === 'off') return base;
  if (except.some((f) => real(expandHome(home, f)) === here)) return { kind: 'except' };
  const held = except.find((f) => covers(real(expandHome(home, f)), here));
  return held === undefined ? base : { kind: 'exceptAbove', folder: held };
}

// The list after switching `folder` on or off. On adds it and drops the listed folders it now
// covers, on disk or as written (the catalog's check allows no folder written under another); off
// removes every spelling of that folder, a link to it included.
export function switchedList(home: string, list: readonly string[], folder: string, to: 'on' | 'off', real: Real = asWritten): string[] {
  const here = real(folder);
  const same = (f: string) => real(expandHome(home, f)) === here;
  if (to === 'off') return list.filter((f) => !same(f));
  if (list.some(same)) return [...list];
  return [...list.filter((f) => !covers(folder, expandHome(home, f)) && !covers(here, real(expandHome(home, f)))), catalogSpelling(home, folder)];
}

// The except list after switching `folder` off (added, dropping the except folders it now covers)
// or on (every spelling of it removed), then without the folders `on` no longer covers, which the
// catalog's check refuses.
export function switchedExcept(home: string, on: Placement, except: readonly string[], folder: string, to: 'on' | 'off', real: Real = asWritten): string[] {
  const here = real(folder);
  const same = (f: string) => real(expandHome(home, f)) === here;
  const next =
    to === 'on'
      ? except.filter((f) => !same(f))
      : except.some(same)
        ? [...except]
        : [...except.filter((f) => !covers(folder, expandHome(home, f)) && !covers(here, real(expandHome(home, f)))), catalogSpelling(home, folder)];
  return keptExcept(home, on, next, real);
}

// The except folders the rule still covers.
export function keptExcept(home: string, on: Placement, except: readonly string[], real: Real = asWritten): string[] {
  if (on === 'everywhere') return [...except];
  return except.filter((f) => {
    const at = real(expandHome(home, f));
    return on.some((o) => covers(real(expandHome(home, o)), at));
  });
}

// Listed folders that switching `folder` on would have to drop, being written under it, although
// they lead through a link to somewhere `folder` does not cover. Dropping one would switch the
// server off there, so the app leaves such a list alone.
export function lostByOn(home: string, list: readonly string[], folder: string, real: Real = asWritten): string[] {
  const here = real(folder);
  return list.filter((f) => expandHome(home, f) !== folder && covers(folder, expandHome(home, f)) && !covers(here, real(expandHome(home, f))));
}

const CONTROL = /[\u0000-\u001f\u007f]/;

// A folder the app may offer and switch: a full, plain path, not the root, no trailing slash.
export const plainFolder = (f: string) =>
  f.startsWith('/') && f !== '/' && !f.endsWith('/') && f.length <= 1024 && !CONTROL.test(f) && posix.normalize(f) === f;

// Every folder any server's list names, as full paths, once each, in a-z order.
export function catalogFolders(home: string, placements: Iterable<Placement | null>): string[] {
  const out = new Set<string>();
  for (const on of placements) {
    if (!Array.isArray(on)) continue;
    for (const f of on) {
      if (!(f.startsWith('/') || f === '~' || f.startsWith('~/'))) continue;
      const full = expandHome(home, f);
      if (plainFolder(full)) out.add(full);
    }
  }
  return [...out].sort();
}
