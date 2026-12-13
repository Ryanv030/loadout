import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import { catalogPaths } from './paths';
import { parseCatalog } from './servers';

import { realCatalogCommandIo } from './io';
import { createSignIns, type SignIns } from './sign-ins';

export const catalogReader = { home: homedir(), readFile: (path: string) => readFile(path, 'utf8') };

const held = globalThis as { __mcpSignIns?: SignIns };

export const signIns = (): SignIns =>
  (held.__mcpSignIns ??= createSignIns({
    io: realCatalogCommandIo,
    catalog: async () => parseCatalog(await catalogReader.readFile(catalogPaths(catalogReader.home, process.env).catalog)),
    now: Date.now,
  }));

export const signInStates = () => signIns().signInStates();
export const recheckSignIns = () => signIns().recheck();
