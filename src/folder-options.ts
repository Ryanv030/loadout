import { readPlacements, ruleLists } from './entries';
import { realFolderWriteIo, type FolderWriteIo } from './folder-write';
import { catalogPaths, tilde } from './paths';
import { catalogFolders, expandHome, folderState, hasFolderSwitch, isOnHere, listedPaths, plainFolder, realOf, switchedList, type FolderState } from './placement';
import { SERVER_NAME } from './servers';

export type FolderOption = {
  path: string;
  display: string;
  on: boolean;
  locked: boolean;
  inherited: boolean;
  kind: FolderState['kind'];
  parent?: string;
  temporary: boolean;
  replaces: string[];
};

export function temporaryFolder(path: string) {
  return /\/(?:\.?worktrees?|\.t3\/scratch|scratch-workspaces)(?:\/|$)/i.test(path) ||
    /^\/(?:private\/)?(?:tmp|var\/folders)\//.test(path);
}

export async function folderOptions(io: FolderWriteIo, server: string, known: () => Promise<readonly string[]>) {
  const catalog = await readPlacements(io, catalogPaths(io.home, process.env));
  if (catalog.status !== 'ok') return null;
  const entry = catalog.servers.get(server);
  if (!entry || !entry.on || !entry.except) return null;
  const { on, except } = entry;
  const offered = new Set([...await known(), ...catalogFolders(io.home, ruleLists(catalog.servers.values()))]);
  const options = [...offered].filter(plainFolder);
  const existing = await Promise.all(options.map(path => io.kind(path, true).catch(() => 'missing')));
  const folders = options.filter((_, index) => existing[index] === 'dir');
  const real = await realOf([...folders, ...listedPaths(io.home, [on, except])], io.realpath);
  return folders.map(path => {
    const state = folderState(io.home, on, path, real, except);
    const possible = state.kind === 'off' && on !== 'everywhere' ? on : [];
    const after = switchedList(io.home, possible, path, 'on', real);
    return {
      path, display: tilde(io.home, path), on: isOnHere(state), locked: !hasFolderSwitch(state),
      kind: state.kind, inherited: state.kind === 'through',
      parent: 'folder' in state ? tilde(io.home, expandHome(io.home, state.folder)) : undefined,
      temporary: temporaryFolder(tilde(io.home, path)),
      replaces: possible.filter(folder => !after.includes(folder)).map(folder => tilde(io.home, expandHome(io.home, folder))),
    };
  }).sort((left, right) => Number(right.on) - Number(left.on) || left.display.localeCompare(right.display));
}

export async function accessResponse(server: unknown, known: () => Promise<readonly string[]>) {
  if (typeof server !== 'string' || !SERVER_NAME.test(server)) return Response.json({error: 'Choose a server.'}, {status: 400});
  const options = await folderOptions(realFolderWriteIo, server, known).catch(() => null);
  return options
    ? Response.json({ options }, { headers: { 'Cache-Control': 'no-store' } })
    : Response.json({ error: 'Could not read this server’s folder rules. Reload Loadout and try again.' }, { status: 409 });
}
