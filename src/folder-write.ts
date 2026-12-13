import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import { parsePlacements, ruleLists } from './entries';
import {
  catalogFolders,
  folderState,
  isOnHere,
  keptExcept,
  listedPaths,
  lostByOn,
  parseExcept,
  parsePlacement,
  placementProblems,
  plainFolder,
  realOf,
  switchedExcept,
  switchedList,
  type Placement,
} from './placement';
import { tilde } from './paths';
import { oneAtATime, writeLock, type SwitchOutcome } from './writes';
import { SERVER_NAME } from './servers';

// Change one folder rule per write. A server on there through its `on` list (as the folder
// itself) is switched in that list. A server on there by "everywhere" or by a
// folder above is switched off in its `except` list, and back on by taking the
// folder out of it. The whole file is parsed, that one server's rule is changed,
// and the file is written back the way the catalog is kept, to a new temp
// file beside it that is then renamed over it, so the bridge never reads half
// a write. The file is read again just before the rename, and left alone if it
// is no longer what was read: an edit made in between, by hand or by
// mcp-catalog, is never written over. Nothing in the file reaches a reason or
// a line but the server's name and the folder.
export type FolderWriteIo = {
  readFile(file: string): Promise<string>;
  writeFile(file: string, text: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(file: string): Promise<void>;
  // What is at a path, links not followed for `entry`, followed for `folder`.
  kind(path: string, follow: boolean): Promise<'file' | 'dir' | 'other' | 'missing'>;
  // A folder as the disk has it, links followed, the way the bridge compares folders.
  realpath(path: string): Promise<string>;
  home: string;
  // A new name part for each temp file, so two writes never share one.
  unique(): string;
  lock?(file: string): Promise<() => Promise<void>>;
};

export const realFolderWriteIo: FolderWriteIo = {
  readFile: (file) => readFile(file, 'utf8'),
  // `wx`: the temp file must be new. Something already at that name (a link included) is an error,
  // never a file to write through.
  writeFile: (file, text, mode) => writeFile(file, text, { mode, flag: 'wx' }),
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
  kind: async (path, follow) => {
    try {
      const s = follow ? await stat(path) : await lstat(path);
      return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      throw err;
    }
  },
  realpath: (path) => realpath(path),
  home: homedir(),
  unique: () => randomUUID(),
  lock: writeLock,
};

const no = (status: number, reason: string): SwitchOutcome => ({ ok: false, status, reason });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// `body` is the request's fields, already past the write guard. `known` gives the folders the page
// lists from Claude Code's files; it is asked only once the catalog and the server check out.
export async function setFolderSwitch(
  io: FolderWriteIo,
  catalogFile: string,
  known: () => Promise<readonly string[]>,
  body: Record<string, unknown>,
): Promise<SwitchOutcome> {
  const keys = Object.keys(body).sort();
  if (keys.join(',') !== 'folder,server,to') return no(400, 'This takes exactly folder, server and to');
  const { folder, server, to } = body;
  if (typeof server !== 'string' || !SERVER_NAME.test(server)) return no(400, 'server must be a catalog server name');
  if (to !== 'on' && to !== 'off') return no(400, 'to must be on or off');
  if (typeof folder !== 'string' || !plainFolder(folder)) return no(400, 'folder must be a full path to a folder, with no trailing /');

  return oneAtATime(catalogFile, async () => {
    let entryKind: Awaited<ReturnType<FolderWriteIo['kind']>>;
    try {
      entryKind = await io.kind(catalogFile, false);
    } catch {
      return no(409, 'The catalog cannot be read');
    }
    if (entryKind === 'missing') return no(404, 'There is no catalog file');
    // A rename would put a plain file where a link was, so a catalog kept behind a link is left alone.
    if (entryKind !== 'file') return no(409, 'The catalog is not a plain file, so it was left alone');
    let text: string;
    try {
      text = await io.readFile(catalogFile);
    } catch {
      return no(409, 'The catalog cannot be read');
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return no(409, 'The catalog is not JSON, so it was left alone');
    }
    if (!isObject(data) || data.version !== 1 || !isObject(data.servers)) return no(409, 'The catalog is not in the shape Loadout knows, so it was left alone');
    const servers = data.servers;
    const entry = has(servers, server) ? servers[server] : undefined;
    if (!isObject(entry)) return no(404, `${server} is not in the catalog`);
    const on = parsePlacement(entry.on);
    const except = parseExcept(entry.except);
    if (on === null || except === null) return no(409, `${server}'s folder list is not one Loadout knows, so the catalog was left alone`);

    // The same reading of the file as the page's, so the two offer the same folders.
    const asPage = parsePlacements(text);
    if (!asPage) return no(409, 'The catalog is not in the shape Loadout knows, so it was left alone');
    const placements = ruleLists(asPage.values());
    let listed: readonly string[];
    try {
      listed = await known();
    } catch {
      return no(500, 'Could not list the folders the page offers');
    }
    if (!listed.includes(folder) && !catalogFolders(io.home, placements).includes(folder)) return no(400, 'That folder is not one the page offers');
    let folderKind: Awaited<ReturnType<FolderWriteIo['kind']>>;
    try {
      folderKind = await io.kind(folder, true);
    } catch {
      folderKind = 'other';
    }
    if (folderKind === 'missing') return no(404, 'That folder does not exist');
    if (folderKind !== 'dir') return no(400, 'That path is not a folder');

    const where = tilde(io.home, folder);
    const real = await realOf([folder, ...listedPaths(io.home, [on, except])], io.realpath);
    const state = folderState(io.home, on, folder, real, except);
    if (state.kind === 'exceptAbove') return no(409, `${server} is off here through ${state.folder}, a folder above this one, so it has no switch here`);
    if ((to === 'on') === isOnHere(state)) return { ok: true, line: `${server} was already ${to} in ${where}` };

    let nextOn: Placement = on;
    let nextExcept: string[];
    if (state.kind === 'except' || state.kind === 'everywhere' || state.kind === 'through') {
      // On here by a rule wider than this folder: the except list says where it is off.
      nextExcept = switchedExcept(io.home, on, except, folder, to, real);
    } else {
      if (on === 'everywhere') return no(409, `${server}'s folder list is not one Loadout knows, so the catalog was left alone`);
      if (to === 'on' && lostByOn(io.home, on, folder, real).length)
        return no(409, `${server} is also on in a folder under this one that is a link to somewhere else, so this change is left to the catalog file`);
      nextOn = switchedList(io.home, on, folder, to, real);
      // An except folder the list no longer covers would fail the catalog's check.
      nextExcept = keptExcept(io.home, nextOn, except, real);
    }
    if ((Array.isArray(nextOn) && placementProblems(io.home, nextOn).length) || placementProblems(io.home, nextExcept).length)
      return no(409, `${server}'s folder list would not pass the catalog's own check, so the catalog was left alone`);
    entry.on = nextOn;
    if (nextExcept.length) entry.except = nextExcept;
    else delete entry.except;

    const unlock = await io.lock?.(catalogFile).catch(() => null);
    if (unlock === null) return no(409, 'Could not lock the catalog for editing. Try again.');
    const tmp = `${catalogFile}.${io.unique()}.tmp`;
    try {
      await io.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 0o600);
      const now = await io.readFile(catalogFile).catch(() => null);
      if (now !== text) {
        await io.remove(tmp).catch(() => {});
        return no(409, 'The catalog changed while this was being saved, so it was left alone. Try again');
      }
      await io.rename(tmp, catalogFile);
    } catch (err) {
      // Something already at the temp name is not this write's to remove.
      if ((err as { code?: unknown } | null)?.code !== 'EEXIST') await io.remove(tmp).catch(() => {});
      return no(500, 'Could not write the catalog');
    } finally {
      await unlock?.();
    }
    return { ok: true, line: `${server} is ${to} in ${where}` };
  });
}
