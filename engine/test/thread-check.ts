// Per-thread switches, against a small server on this Mac, a throwaway catalog and a throwaway shared
// bridge. No real server, login or agent setting is touched.
//   node test/thread-check.ts
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

const box = mkdtempSync(join(tmpdir(), 'mct-'));
process.env.MCP_CATALOG_KC_SERVICE = 'mcp-catalog-test';
process.env.MCP_CATALOG_FILE = join(box, 'catalog.json');
process.env.MCP_CATALOG_RUN_DIR = join(box, 'run');
process.env.MCP_CATALOG_THREADS_DIR = join(box, 'threads');
delete process.env.T3CODE_THREAD_ID;
delete process.env.MCP_CATALOG_THREAD;
const { stopDaemon } = await import('../src/daemon.ts');

const connect = fileURLToPath(new URL('../bin/mcp-connect', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

// The server counts every tool call that really reaches it.
let reached = 0;
const server = createServer(async (req, res) => {
  const mcp = new McpServer({ name: 'thread-check', version: '0.0.1' });
  mcp.registerTool('hello', { description: 'says hello' }, async () => {
    reached++;
    return { content: [{ type: 'text', text: 'hello' }] };
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => void transport.close());
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
const fixture = fileURLToPath(new URL('./fixtures/local-server.ts', import.meta.url));
writeFileSync(
  process.env.MCP_CATALOG_FILE,
  JSON.stringify({
    version: 1,
    callbackPort: 47999,
    servers: {
      fake: { tags: ['remote-kind'], remote: { url }, login: { kind: 'none' }, on: 'everywhere' },
      onmac: { tags: ['mac-kind'], local: { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fixture] }, login: { kind: 'none' }, on: 'everywhere' },
    },
  }),
  { mode: 0o600 },
);

type Open = { client: Client; changes: () => number; listChanged: boolean | undefined };
const runLocal = fileURLToPath(new URL('../bin/mcp-run', import.meta.url));
async function open(thread?: string, local = false): Promise<Open> {
  const env = { ...process.env } as Record<string, string>;
  if (thread) env.T3CODE_THREAD_ID = thread;
  const client = new Client({ name: 'thread-check', version: '0.0.1' });
  let n = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => void n++);
  await client.connect(new StdioClientTransport(local ? { command: runLocal, args: ['onmac'], env, stderr: 'pipe' } : { command: connect, args: ['fake'], env, stderr: 'pipe' }));
  return { client, changes: () => n, listChanged: client.getServerCapabilities()?.tools?.listChanged };
}
const tools = async (o: Open) => (await o.client.listTools()).tools.length;
const say = async (o: Open) => {
  const r = await o.client.callTool({ name: 'hello', arguments: {} });
  return { text: (r.content as { text?: string }[])[0]?.text ?? '', isError: r.isError === true };
};
const mc = (...args: string[]) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args], { encoding: 'utf8', env: process.env });
const flip = (thread: string, to: 'on' | 'off', server = 'fake') => mc('thread', to, server, `--thread=${thread}`);
const fixtures = () => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(fixture)).length;
const pipes = () => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(box) && /\bnc -U\b/.test(l));

try {
  // 1. Two threads and a session outside any thread all start with the server on.
  const a = await open('thread-a');
  const b = await open('thread-b');
  const none = await open();
  check((await tools(a)) === 1 && (await tools(b)) === 1 && (await tools(none)) === 1, 'thread A, thread B and a session outside any thread all see the server');
  check(a.listChanged === true, 'a connection in a thread is told to listen for "the list changed"');

  // 2. Switched off for thread A in the middle of its connection.
  flip('thread-a', 'off');
  for (let i = 0; i < 40 && a.changes() === 0; i++) await sleep(100);
  check(a.changes() === 1 && b.changes() === 0, `thread A is told its tools changed (${a.changes()} notice), thread B is not (${b.changes()})`);
  check((await tools(a)) === 0, 'thread A now sees no tools from the server');
  check((await tools(b)) === 1 && (await tools(none)) === 1, 'thread B and the session outside a thread still see it');

  // 3. A call from thread A is answered by the bridge and never reaches the server.
  reached = 0;
  const refused = await say(a);
  check(refused.isError && /switched off for this thread/.test(refused.text) && reached === 0, `a call from thread A is refused in plain words and never reaches the server (reached it ${reached} times)`);
  const fine = await say(b);
  check(fine.text === 'hello' && reached === 1, 'the same call from thread B works');

  // 4. A second connection in thread A (an agent restarted in the same thread) starts switched off.
  const a2 = await open('thread-a');
  check((await tools(a2)) === 0, 'a new connection in thread A starts with the server off');

  // 5. Switched back on: both of thread A's connections get it back, with no restart.
  flip('thread-a', 'on');
  for (let i = 0; i < 40 && (a.changes() < 2 || a2.changes() < 1); i++) await sleep(100);
  check(a.changes() === 2 && a2.changes() === 1, 'both connections in thread A are told when it is switched back on');
  check((await tools(a)) === 1 && (await say(a2)).text === 'hello', 'thread A sees the tool again and a call works');

  // 6. A server that runs on this Mac: switched off for a thread, its program is not started there.
  const l1 = await open('thread-a', true);
  check((await tools(l1)) === 1 && fixtures() === 1, 'a local server starts as before in a thread where it is on');
  const listed = (JSON.parse(mc('threads', '--json')) as { thread: string; servers: string[] }[]).find((x) => x.thread === 'thread-a');
  check(!!listed && listed.servers.includes('onmac'), 'a local server that started in a thread is on that thread\'s list while it is on');
  const told = flip('thread-a', 'off', 'onmac');
  check(/next time this thread's agent starts/.test(told), 'switching a local server says it takes effect on the next start');
  const before = fixtures();
  const l2 = await open('thread-a', true);
  const l3 = await open('thread-b', true);
  check((await tools(l2)) === 0 && (await tools(l3)) === 1 && fixtures() === before + 1, `in thread A the next start gets no tools and no program; thread B still gets it (programs started: ${fixtures() - before})`);
  const parkedCall = await l2.client.callTool({ name: 'where', arguments: {} });
  check(parkedCall.isError === true && /switched off for this thread/.test((parkedCall.content as { text?: string }[])[0]?.text ?? ''), 'a call to it from thread A is refused in plain words');

  // 7. A starting set by tag, set before a thread's agent starts, and back to everything.
  mc('thread', 'only', 'mac-kind', '--thread=thread-c');
  const c1 = await open('thread-c');
  const c2 = await open('thread-c', true);
  check((await tools(c1)) === 0 && (await tools(c2)) === 1, 'a thread started with "only mac-kind" has the local server and not the remote one');
  mc('thread', 'all', '--thread=thread-c');
  for (let i = 0; i < 40 && c1.changes() === 0; i++) await sleep(100);
  check((await tools(c1)) === 1, '"all" brings the remote server back with no restart');
  let unknown = '';
  try {
    mc('thread', 'only', 'no-such-tag', '--thread=thread-c');
  } catch (e) {
    unknown = String((e as { stderr?: string }).stderr ?? e);
  }
  check(/not a server or a tag/.test(unknown) && (await tools(c1)) === 1, 'a word that names nothing is refused and changes nothing');

  // 8. The bridge keeps a list of the threads it has seen, for a screen to show.
  const seen = JSON.parse(mc('threads', '--json')) as { thread: string; folder?: string; servers: string[]; off: string[] }[];
  const sa = seen.find((x) => x.thread === 'thread-a');
  check(seen.filter((x) => x.thread !== 'thread-many').length === 3 && !!sa && sa.servers.includes('fake') && sa.servers.includes('onmac') && sa.off.includes('onmac') && sa.folder === process.cwd(), `threads lists the 3 threads seen, with folder, servers and what is off (${seen.map((x) => x.thread).sort().join(', ')})`);
  await Promise.all([l1, l2, l3, c1, c2].map((o) => o.client.close()));

  // 8b. An agent starts all its servers in the same moment, the local ones each in their own process.
  // Every one of them must land in the thread's list.
  const threadsMod = fileURLToPath(new URL('../src/threads.ts', import.meta.url));
  const many = Array.from({ length: 16 }, (_, i) => `srv-${i}`);
  await Promise.all(many.map((n) => new Promise((done) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `import { noteSeen } from ${JSON.stringify(threadsMod)}; noteSeen('thread-many', ${JSON.stringify(n)}, '/tmp');`], { env: process.env }, done))));
  const landed = (JSON.parse(mc('threads', '--json')) as { thread: string; servers: string[] }[]).find((x) => x.thread === 'thread-many')?.servers ?? [];
  check(many.every((n) => landed.includes(n)), `16 servers that add themselves to one thread's list in the same moment all land in it (${landed.length} did)`);

  // 8c. An id with other characters (T3 Code names a thread started by its command "mcp:<uuid>") is one
  // thread, filed with "_" in their place, the same for a remote server and one that runs on this Mac.
  mc('thread', 'off', 'fake', '--thread=mcp:made-up-1');
  mc('thread', 'off', 'onmac', '--thread=mcp:made-up-1');
  check(existsSync(join(box, 'threads', 'mcp_made-up-1.json')), 'a switch for "mcp:made-up-1" is filed as mcp_made-up-1');
  const odd = await open('mcp:made-up-1');
  const oddLocal = await open('mcp:made-up-1', true);
  check((await tools(odd)) === 0 && (await tools(oddLocal)) === 0, 'a connection whose thread is "mcp:made-up-1" starts with both servers off');
  mc('thread', 'on', 'fake', '--thread=mcp_made-up-1');
  for (let i = 0; i < 40 && odd.changes() === 0; i++) await sleep(100);
  check((await tools(odd)) === 1, 'switched back on under its filed name, the open connection gets the tools back');
  // An id that would be over 80 characters is no thread: nothing is filed and no switch applies.
  const long = `thread:delegated-task:${'x'.repeat(70)}`;
  const tooLong = await open(long);
  check((await tools(tooLong)) === 1 && !(JSON.parse(mc('threads', '--json')) as { thread: string }[]).some((x) => x.thread.includes('delegated-task')), 'an id over 80 characters counts as outside any thread');
  // A letter outside the plain set is read as "_" per byte, the same by the shell and by the code, whatever the locale.
  const accented = await open('caf\u00e9-1');
  const accentedLocal = await open('caf\u00e9-1', true);
  await tools(accented);
  await tools(accentedLocal);
  const filed = (JSON.parse(mc('threads', '--json')) as { thread: string; servers: string[] }[]).find((x) => x.thread === 'caf__-1');
  check(!!filed && filed.servers.includes('fake') && filed.servers.includes('onmac'), 'an id with an accented letter is one thread for a remote server and a local one (caf__-1)');
  await Promise.all([odd, oddLocal, tooLong, accented, accentedLocal].map((o) => o.client.close()));

  // 9. Nothing is left running when the sessions end.
  await Promise.all([a, a2, b, none].map((o) => o.client.close()));
  await sleep(400);
  check(pipes().length === 0 && fixtures() === 0, `every connection closed, no pipe and no local program left behind (${pipes().length}, ${fixtures()})`);
} finally {
  await stopDaemon().catch(() => {});
  server.close();
  server.closeAllConnections();
  rmSync(box, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
