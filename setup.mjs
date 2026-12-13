// Build locally and install for the current user only. No server or client
// settings are read or changed. Keep the checkout at its original path.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readlinkSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

if (process.platform !== 'darwin' || process.versions.node.split('.')[0] !== '24') {
  throw Error('Loadout needs macOS and Node.js 24.');
}
if (process.getuid() === 0) throw Error('Run setup as your own user without sudo.');
const root = import.meta.dirname;
const home = homedir();
const apps = join(home, 'Applications');
const bin = join(home, '.local/bin');
const app = join(apps, 'Loadout.app');
const cli = join(bin, 'mcp-catalog');
const runtime = join(root, 'engine/node');
const command = join(root, 'engine/bin/mcp-catalog');
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const matches = (path, target) => stat(path)?.isSymbolicLink() && readlinkSync(path) === target;

if (stat(cli) && !matches(cli, command)) throw Error('An existing mcp-catalog installation was found. Nothing changed.');
if (stat(runtime) && !matches(runtime, process.execPath)) throw Error('This checkout already points to a different Node executable. Nothing changed.');
if (stat(app)) throw Error('~/Applications/Loadout.app already exists. Move it aside before installing a new build.');
if (stat(join(home, '.mcp-catalog/catalog.json')) && !process.argv.includes('--existing-catalog')) {
  throw Error('An existing catalog was found. Review its origin before opting in with --existing-catalog.');
}
if (stat(join(root, 'out'))?.isSymbolicLink()) throw Error('Refusing a linked build output directory.');

await import('./mac/build.mjs');
const bundle = join(root, 'out/loadout/Loadout-darwin-' + process.arch, 'Loadout.app');
mkdirSync(apps, { recursive: true });
mkdirSync(bin, { recursive: true });
const created = [];
const link = (target, path) => {
  if (!matches(path, target)) {
    symlinkSync(target, path);
    created.push(path);
  }
};
mkdirSync(app);
try {
  execFileSync('/usr/bin/ditto', [bundle, app]);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  link(process.execPath, runtime);
  link(command, cli);
  if (realpathSync(cli) !== realpathSync(command)) throw Error('Check the mcp-catalog link.');
} catch (error) {
  for (const path of created.reverse()) unlinkSync(path);
  try { rmdirSync(app); } catch { console.error('Review the incomplete copy in ~/Applications/Loadout.app.'); }
  throw error;
}
console.log('Installed ~/Applications/Loadout.app and ~/.local/bin/mcp-catalog. Keep the checkout here.');
console.log('Open Loadout and choose Create my catalog, or open an existing trusted catalog.');
