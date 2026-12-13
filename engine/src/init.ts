import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogPath, problems, type Catalog } from './catalog.ts';

export function init(folder: string) {
  const path = realpathSync(folder);
  if (path === '/' || !statSync(path).isDirectory()) throw Error('Choose a project directory.');
  const catalog: Catalog = {
    version: 1,
    callbackPort: 47823,
    servers: {
      'loadout-clock': {
        group: 'Loadout Clock',
        tags: ['time'],
        local: { command: process.execPath, args: [fileURLToPath(new URL('../clock.mjs', import.meta.url))] },
        login: { kind: 'none' },
        on: [path],
      },
    },
  };
  if (problems(catalog).length) throw Error('Choose a folder that can be used in the catalog.');
  const file = catalogPath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
