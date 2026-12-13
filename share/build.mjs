// Only this distribution folder belongs in the public preview repository.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const root = import.meta.dirname;
const repo = resolve(root, '..');
const out = join(repo, 'out/loadout-share');
const read = path => readFileSync(path, 'utf8');
const result = await build({
  root, configFile: false, envDir: false, publicDir: false, logLevel: 'warn',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  css: { postcss: resolve(root, '..') },
  build: {
    write: false, target: 'es2022', cssCodeSplit: false, minify: true,
    lib: { entry: join(root, 'viewer.tsx'), formats: ['iife'], name: 'Loadout' },
    rolldownOptions: { onwarn(warning, warn) {
      if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' || !warning.message.includes('use client')) warn(warning);
    } },
  },
});
const files = [result].flat().flatMap(bundle => bundle.output);
const script = files.find(file => file.type === 'chunk')?.code;
const css = files.find(file => file.fileName.endsWith('.css'))?.source;
if (files.length !== 2 || !script || !css || /<\/script/i.test(script) || /<\/style/i.test(css)) throw Error('Unexpected resource in the single-file viewer');
const digest = createHash('sha256').update(script).digest('base64');
const icon = readFileSync(resolve(root, '../mac/icon.svg')).toString('base64');
const notices = ['react', 'react-dom', 'scheduler', 'tailwindcss', 'lucide-react', '@fontsource-variable/nunito']
  .map(name => name + '\n' + read(join(repo, 'node_modules', name, 'LICENSE')));
notices.push(read(join(root, '../src/marks/README.md')));
const text = notices.join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Explore MCP servers by service and origin. Try a sample or inspect a JSON configuration locally in your browser.">
<title>Loadout · MCP server explorer</title>
<link rel="icon" href="data:image/svg+xml;base64,${icon}">
<style>${css}</style>
</head>
<body class="ag">
<main id="root" class="lo"><p>Open this file in a modern browser with JavaScript enabled to explore Loadout.</p></main>
<details class="credits"><summary>Third-party notices</summary><pre>${text}</pre></details>
<script>${script}</script>
</body>
</html>
`;
const forbidden = /\/Users\/|process\.env|\.env\.local|\/api\/mcp|sourceMappingURL|\bfetch\(|\bXMLHttpRequest\b|\bWebSocket\b|localStorage|sessionStorage|mcp-catalog|node:child_process/i;
const match = html.match(forbidden);
if (match) throw Error('Review public output at offset ' + match.index + ': ' + match[0]);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, '.nojekyll'), '');

console.log('Built', join(out, 'index.html'), Buffer.byteLength(html), 'bytes');
