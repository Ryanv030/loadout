import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

import { catalogPaths } from './paths';
import { settingsFile } from './sources';
import { allowVault, readSettings, vaultSetup } from './vault-setup';

export const desktopEnvironment = (home: string) => ({
  HOME: home, NODE_ENV: process.env.NODE_ENV, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', LANG: 'en_US.UTF-8',
});

async function desktopList(account?: string) {
  const args = account ? ['vault', 'list', '--account', account] : ['account', 'list'];
  const { stdout } = await promisify(execFile)('op', [...args, '--format=json'], {
    env: desktopEnvironment(homedir()), timeout: 60_000, maxBuffer: 512 * 1024, encoding: 'utf8',
  });
  return JSON.parse(stdout) as unknown;
}

const handlers = new Map<string, ReturnType<typeof vaultSetup>>();

export async function vaultAction(body: Record<string, unknown>) {
  const catalog = catalogPaths(homedir(), process.env).catalog;
  const file = settingsFile(catalog);
  if (!isAbsolute(file) || !isAbsolute(catalog) || file === catalog) return Response.json({ error: 'Check your catalog and settings paths.' }, { status: 400 });
  let handle = handlers.get(file);
  if (!handle) {
    handle = vaultSetup({ list: desktopList, read: () => readSettings(file), save: (before, vault) => allowVault(file, before, vault), now: Date.now });
    handlers.set(file, handle);
  }
  return handle(body);
}
