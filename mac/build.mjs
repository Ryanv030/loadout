import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';
import sharp from 'sharp';
import { build } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));
const repo = resolve(root, '..');
const out = join(repo, 'out/loadout');
const stage = join(out, 'stage');
const read = path => readFileSync(path, 'utf8');
const { version } = JSON.parse(read(join(root, '../package.json')));
const { version: electronVersion } = JSON.parse(read(join(repo, 'node_modules/electron/package.json')));
const base = { root, configFile: false, envDir: false, publicDir: false, logLevel: 'warn' };

rmSync(stage, { recursive: true, force: true });
await build({
  ...base,
  css: { postcss: resolve(root, '..') },
  build: { outDir: join(stage, 'ui'), emptyOutDir: true, target: 'esnext', assetsInlineLimit: 0,
    rolldownOptions: { onwarn(warning, warn) {
      if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' || !warning.message.includes('use client')) warn(warning);
    } }, },
});
await build({
  ...base,
  ssr: { noExternal: true },
  build: {
    ssr: join(root, 'main.ts'), outDir: stage, emptyOutDir: false, minify: true, target: 'node24',
    rolldownOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'main.cjs' } },
  },
});
const main = read(join(stage, 'main.cjs'));
for (const [, module] of main.matchAll(/require\(["']([^"']+)["']\)/g)) {
  if (!module.startsWith('node:') && module !== 'electron') throw Error('Unbundled dependency: ' + module);
}
for (const file of readdirSync(stage, { recursive: true })) {
  if (file.endsWith('.map') || (/\.(?:js|cjs|css|html)$/.test(file) && /\/Users\/|\.env\.local/.test(read(join(stage, file))))) {
    throw Error('Review packaged file: ' + file);
  }
}

writeFileSync(join(stage, 'package.json'), JSON.stringify({
  name: 'loadout', productName: 'Loadout', main: 'main.cjs', private: true, version,
}));
const notices = ['react', 'react-dom', 'scheduler', 'tailwindcss', 'lucide-react', '@fontsource-variable/nunito', 'electron']
  .map(name => name + '\n' + read(join(repo, 'node_modules', name, 'LICENSE')));
notices.push(read(join(root, '../src/marks/README.md')));
writeFileSync(join(stage, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'));

const iconset = join(out, 'Loadout.iconset');
mkdirSync(iconset, { recursive: true });
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    await sharp(join(root, 'icon.svg')).resize(size * scale)
      .png().toFile(join(iconset, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'));
  }
}
execFileSync('iconutil', ['-c', 'icns', iconset]);
const [folder] = await packager({
  dir: stage, out, name: 'Loadout', executableName: 'Loadout', appBundleId: 'app.loadout.desktop.preview',
  appCategoryType: 'public.app-category.developer-tools', appVersion: version, electronVersion,
  platform: 'darwin', arch: process.arch, icon: join(out, 'Loadout.icns'),
  overwrite: true, asar: true, prune: false,
  download: process.env.electron_config_cache ? { cacheRoot: process.env.electron_config_cache } : undefined,
});
const bundle = join(folder, 'Loadout.app');
const archive = 'Loadout-' + version + '-preview-' + process.arch + '.zip';
execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle]);
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, join(out, archive)]);
writeFileSync(join(out, archive + '.sha256'), execFileSync('shasum', ['-a', '256', archive], { cwd: out }));
console.log('Built', bundle, 'and', join(out, archive));
