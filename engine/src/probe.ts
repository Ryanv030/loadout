// A live check of one catalog server through the exact command an agent would start for it:
// connect, say hello, ask for its tools. The sync runs this before it moves a server, so a server is
// only moved once it has answered through the new path.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Server } from './catalog.ts';

const binDir = join(fileURLToPath(new URL('..', import.meta.url)), 'bin');

// What an agent's settings hold for a catalog server: one command and the server's name.
export function pointer(name: string, server: Server): { command: string; args: string[] } {
  return { command: join(binDir, server.remote ? 'mcp-connect' : 'mcp-run'), args: [name] };
}

export type Probe = { name: string; ok: true; tools: number; ms: number } | { name: string; ok: false; why: string; ms: number };

export async function probe(name: string, server: Server, timeoutMs: number = server.remote ? 30_000 : 120_000): Promise<Probe> {
  const started = Date.now();
  const p = pointer(name, server);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  // A check asks "does this server answer", wherever it is run from: it is not held to the folder rule
  // or to a thread's switches, and it is not written to any thread's list.
  env.MCP_CATALOG_PROBE = '1';
  const transport = new StdioClientTransport({ command: p.command, args: p.args, env, stderr: 'pipe' });
  let lastLine = '';
  transport.stderr?.on('data', (chunk: Buffer) => {
    const lines = String(chunk).split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length) lastLine = lines[lines.length - 1];
  });
  const client = new Client({ name: 'mcp-catalog-probe', version: '0.0.1' });
  let timer: NodeJS.Timeout | undefined;
  try {
    const work = (async () => {
      await client.connect(transport);
      return (await client.listTools()).tools.length;
    })();
    const tools = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
      }),
    ]);
    return { name, ok: true, tools, ms: Date.now() - started };
  } catch (err) {
    // The server's own last words are usually the useful part. Trimmed, and never a value from the Keychain:
    // the launcher and the bridge do not print one.
    const said = lastLine ? ` (${lastLine.slice(0, 160)})` : '';
    return { name, ok: false, why: `${(err as Error).message.split('\n')[0]}${said}`, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
  }
}

export async function probeAll(servers: [string, Server][], atOnce = 4): Promise<Probe[]> {
  const out: Probe[] = [];
  const queue = [...servers];
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) out.push(await probe(next[0], next[1]));
    }),
  );
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
