import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';

import { catalogGroups } from '../src/catalog';
import { accessResponse } from '../src/folder-options';
import { realFolderWriteIo, setFolderSwitch } from '../src/folder-write';
import { mcpCatalogBin, realCatalogCommandIo } from '../src/io';
import { catalogReader, signIns } from '../src/live';
import { catalogPaths } from '../src/paths';
import { exampleWorkspace, idle, inspectClient, type Workspace } from '../src/preview';
import { isObject } from '../src/servers';
import { catalogWithSources } from '../src/sources';
import { vaultAction } from '../src/vault-route';

const failure = (error: string, status = 400) => Response.json({ error }, { status });
const paths = () => catalogPaths(catalogReader.home, process.env);

async function inspectFile(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > 2 * 1024 * 1024) throw Error('Unsupported file');
    return inspectClient(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

type Picker = () => Promise<string | undefined>;

export function backend(pickFile: Picker, pickFolder: Picker = async () => undefined) {
  const folders = new Set<string>();
  const known = async () => [...folders];
  let live = false;
  async function catalog() {
    const config = paths();
    const { catalog, sources } = await catalogWithSources(catalogReader, config);
    if (catalog.status !== 'ok') {
      live = false;
      return failure(catalog.status === 'missing' ? 'No catalog found. Choose Create my catalog to get started.' : 'Check your catalog format and file permissions.');
    }
    const installed = await access(mcpCatalogBin(), constants.X_OK).then(() => true, () => false);
    live = installed;
    const view: Workspace = {
      label: installed ? 'My catalog' : 'My catalog · Install mcp-catalog to enable editing',
      readOnly: !installed, sources,
      initialSignIns: installed ? await signIns().signInStates() : idle,
      catalog: { status: 'ok', groups: catalogGroups(catalogReader.home, catalog.servers) },
    };
    return Response.json(view);
  }
  return async (path: string, method: string, body: unknown) => {
    if (method === 'GET' && live && path === 'sign-ins') return Response.json(await signIns().signInStates());
    if (method !== 'POST' || !isObject(body)) return failure('Invalid request');
    if (path === 'close') {
      folders.clear();
      live = false;
      return Response.json({});
    }
    if (path === 'open') {
      live = false;
      if (body.mode === 'create') {
        if (await access(paths().catalog).then(() => true, () => false)) return failure('A catalog already exists. Choose Open my catalog.');
        const folder = await pickFolder();
        if (!folder) return new Response(null, { status: 204 });
        const result = await realCatalogCommandIo.run(['init', folder], { timeoutMs: 10000 }).catch(() => null);
        if (result?.code !== 0) return failure('Could not create a catalog. Check the Loadout installation and choose an existing project folder.');
        folders.add(folder);
        return catalog();
      }
      if (body.mode === 'catalog') return catalog();
      if (body.mode === 'sample') return Response.json(exampleWorkspace());
      if (body.mode === 'file') {
        const path = await pickFile();
        if (!path) return new Response(null, { status: 204 });
        try {
          return Response.json(await inspectFile(path));
        } catch {
          return failure('Choose a JSON file up to 2 MB with a nonempty mcpServers or servers object. Loadout needs a command or a server URL for each entry.');
        }
      }
      return failure('Choose a workspace.');
    }
    if (!live) return failure('Open your managed catalog first.', 403);
    switch (path) {
      case 'refresh': return catalog();
      case 'sign-ins': return Response.json(await signIns().recheck());
      case 'sign-in': {
        const result = await signIns().startSignIn(body.server);
        return result.ok ? Response.json({ line: result.line }) : failure(result.reason, result.status);
      }
      case 'choose-folder': {
        const folder = await pickFolder();
        if (folder) folders.add(folder);
        return Response.json({ folder });
      }
      case 'folder-options': return accessResponse(body.server, known);
      case 'folder-switch': {
        const result = await setFolderSwitch(realFolderWriteIo, paths().catalog, known, body);
        return result.ok ? Response.json({ line: result.line }) : failure(result.reason, result.status);
      }
      case 'vaults': return vaultAction(body);
      default: return failure('Unknown action', 404);
    }
  };
}
