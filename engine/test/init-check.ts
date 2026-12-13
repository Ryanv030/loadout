import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const home = mkdtempSync(join(tmpdir(), 'loadout-clock-'));
const file = join(home, 'catalog.json');
const env = { HOME: home, PATH: process.env.PATH!, MCP_CATALOG_FILE: file, MCP_CATALOG_THREADS_DIR: join(home, 'threads') };
const cli = (...args: string[]) => execFileSync('./bin/mcp-catalog', args, { env, encoding: 'utf8', stdio: 'pipe' });
const client = new Client({ name: 'loadout-test', version: '1.0.0' });
try {
  cli('init', home);
  const before = readFileSync(file, 'utf8');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => cli('init', home));
  assert.equal(before, readFileSync(file, 'utf8'));
  assert.match(cli('check'), /sound, 1 server/);
  assert.match(cli('probe', 'loadout-clock'), /1 of 1 answered/);
  await client.connect(new StdioClientTransport({ command: join(process.cwd(), 'bin/mcp-run'), args: ['loadout-clock'], cwd: home, env }));
  const result = await client.callTool({ name: 'current_time', arguments: {} });
  assert.match(JSON.stringify(result.content), /T\d\d:\d\d:\d\d\.\d{3}Z/);
  console.log('ok  initialized a private catalog and called current_time through the real launcher');
} finally {
  await client.close();
  rmSync(home, { recursive: true, force: true });
}
