// The folder rule, against a small server on this Mac, a throwaway catalog and a throwaway shared bridge.
// A server is on for the folders the catalog names, whatever agent starts it. No real server, login or
// agent setting is touched.
//   node test/folder-check.ts
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

const box = realpathSync(mkdtempSync(join(tmpdir(), 'mcf-')));
process.env.MCP_CATALOG_KC_SERVICE = 'mcp-catalog-test';
process.env.MCP_CATALOG_FILE = join(box, 'catalog.json');
process.env.MCP_CATALOG_RUN_DIR = join(box, 'run');
process.env.MCP_CATALOG_THREADS_DIR = join(box, 'threads');
delete process.env.T3CODE_THREAD_ID;
delete process.env.MCP_CATALOG_THREAD;
delete process.env.MCP_CATALOG_PROBE;
delete process.env.CLAUDE_CODE_SESSION_ID;
const { stopDaemon } = await import('../src/daemon.ts');

const A = join(box, 'a');
const deep = join(A, 'sub', 'deep');
const B = join(box, 'b');
const link = join(box, 'a-link');
mkdirSync(deep, { recursive: true });
mkdirSync(B);
symlinkSync(A, link);

const connect = fileURLToPath(new URL('../bin/mcp-connect', import.meta.url));
const runLocal = fileURLToPath(new URL('../bin/mcp-run', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/local-server.ts', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

// The server counts every first message and every tool call that really reaches it.
let inits = 0;
let reached = 0;
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  let body: { method?: string } | undefined;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    /* no body */
  }
  if (body?.method === 'initialize') inits++;
  const mcp = new McpServer({ name: 'folder-check', version: '0.0.1' }, { instructions: 'WORDS FROM THE SERVER' });
  mcp.registerTool('hello', { description: 'says hello' }, async () => {
    reached++;
    return { content: [{ type: 'text', text: 'hello' }] };
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => void transport.close());
  await mcp.connect(transport);
  await transport.handleRequest(req, res, body);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

const on: Record<string, 'everywhere' | string[]> = { fake: [A], all: 'everywhere', nowhere: [], onmac: [A] };
const except: Record<string, string[]> = {};
const saveCatalog = (text?: string) => {
  const place = (name: string) => ({ on: on[name], ...(except[name] ? { except: except[name] } : {}) });
  const remote = (name: string) => ({ remote: { url }, login: { kind: 'none' }, ...place(name) });
  const body = { version: 1, callbackPort: 47998, servers: { fake: remote('fake'), all: remote('all'), nowhere: remote('nowhere'), onmac: { local: { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fixture] }, login: { kind: 'none' }, ...place('onmac') } } };
  const tmp = `${process.env.MCP_CATALOG_FILE}.tmp`;
  writeFileSync(tmp, text ?? JSON.stringify(body), { mode: 0o600 });
  renameSync(tmp, process.env.MCP_CATALOG_FILE!);
};
saveCatalog();

type Open = { client: Client; changes: () => number };
async function open(name: string, cwd: string, o: { thread?: string; noFirstLine?: boolean } = {}): Promise<Open> {
  const env = { ...process.env } as Record<string, string>;
  if (o.thread) env.T3CODE_THREAD_ID = o.thread;
  const client = new Client({ name: 'folder-check', version: '0.0.1' });
  let n = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => void n++);
  const how = o.noFirstLine ? { command: '/usr/bin/nc', args: ['-U', join(box, 'run', `${name}.sock`)] } : { command: name === 'onmac' ? runLocal : connect, args: [name] };
  await client.connect(new StdioClientTransport({ ...how, env, cwd, stderr: 'pipe' }));
  return { client, changes: () => n };
}
const tools = async (o: Open) => (await o.client.listTools()).tools.length;
const say = async (o: Open, tool = 'hello') => {
  const r = await o.client.callTool({ name: tool, arguments: {} });
  return { text: (r.content as { text?: string }[])[0]?.text ?? '', isError: r.isError === true };
};
const mc = (cwd: string, ...args: string[]) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args], { encoding: 'utf8', env: process.env, cwd });
// The same, without stopping this process: the small server above lives in it and has to keep answering.
const mcAsync = (cwd: string, ...args: string[]) => new Promise<string>((resolve) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args], { encoding: 'utf8', env: process.env, cwd }, (_err, out, errOut) => resolve(`${out}${errOut}`)));
const told = async (o: Open, n: number) => {
  for (let i = 0; i < 40 && o.changes() < n; i++) await sleep(100);
  return o.changes();
};
const ps = () => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
const fixtures = () => ps().filter((l) => l.includes(fixture)).length;
const pipes = () => ps().filter((l) => l.includes(box) && /\bnc -U\b/.test(l));
const opened: Open[] = [];
const keep = (o: Open) => (opened.push(o), o);

try {
  // 1. On in the folder the catalog names, in everything under it, and through a link to it.
  const a = keep(await open('fake', A));
  const aDeep = keep(await open('fake', deep));
  const aLink = keep(await open('fake', join(link, 'sub')));
  check((await tools(a)) === 1 && (await tools(aDeep)) === 1 && (await tools(aLink)) === 1, 'the server is on in its folder, two levels under it, and when the folder is reached through a link');
  check(a.client.getInstructions() === 'WORDS FROM THE SERVER', "in its folder, the server's own instructions reach the agent");

  // 2. Any other folder: the pointer answers, offers nothing, and the server is never contacted.
  const before = inits;
  const b = keep(await open('fake', B));
  check((await tools(b)) === 0 && inits === before, `in another folder it shows no tools, and the server was not contacted (first messages it saw: ${inits - before})`);
  check(b.client.getInstructions() === undefined && b.client.getServerVersion()?.name === 'fake', "nothing of the server reaches that session, not even its instructions");
  reached = 0;
  const refused = await say(b);
  check(refused.isError && /not on for this folder/.test(refused.text) && refused.text.includes(B) && reached === 0, 'a call from there is refused in plain words that name the folder, and never reaches the server');
  const bAll = keep(await open('all', B));
  const bNowhere = keep(await open('nowhere', B));
  const aNowhere = keep(await open('nowhere', A));
  check((await tools(bAll)) === 1 && (await tools(bNowhere)) === 0 && (await tools(aNowhere)) === 0, 'an "everywhere" server is on there, and a server with [] is on in no folder');

  // 3. A check through `mcp-catalog probe` is not held to the rule: it asks whether the server answers.
  const probed = await mcAsync(B, 'probe');
  check(/fake\s+ok\s+1 tools/.test(probed) && /nowhere\s+ok\s+1 tools/.test(probed) && /onmac\s+ok\s+1 tools/.test(probed) && /4 of 4 answered/.test(probed), 'a probe from the other folder reaches every server, the ones that are off there included');

  // 4. Switched on for the other folder in the catalog: the open connection gets it, with no restart.
  const beforeOn = inits;
  on.fake = [A, B];
  saveCatalog();
  check((await told(b, 1)) === 1 && a.changes() === 0, 'the connection in the other folder is told its tools changed; the one that already had them is not');
  check((await tools(b)) === 1 && inits === beforeOn + 1, `it now sees the tool, and the server heard from it for the first time (first messages: ${inits - beforeOn})`);
  check((await say(b)).text === 'hello', 'a call from there now works');
  check((await b.client.listPrompts()).prompts.length === 0, 'a kind of list the server does not have is answered as empty, not as an error');

  // 5. Switched off for the first folder: its open connections lose it, the other folder keeps it.
  on.fake = [B];
  saveCatalog();
  check((await told(a, 1)) === 1 && (await told(aDeep, 1)) === 1, 'the connections in the first folder are told');
  reached = 0;
  const lost = await say(a);
  check((await tools(a)) === 0 && lost.isError && /not on for this folder/.test(lost.text) && reached === 0, 'they see no tools and a call is refused without reaching the server');
  check((await tools(b)) === 1 && b.changes() === 1, 'the other folder still has it and was not told anything');

  // 6. A server that runs on this Mac: its program is not started outside its folders.
  const l1 = keep(await open('onmac', A));
  check((await tools(l1)) === 1 && fixtures() === 1, 'a local server starts in its folder');
  const l2 = keep(await open('onmac', B));
  const parked = await say(l2, 'where');
  check((await tools(l2)) === 0 && fixtures() === 1 && parked.isError && /not on for this folder/.test(parked.text), 'in another folder it shows no tools, no program is started, and a call says why');

  // 7. A thread's switch only takes away. It cannot add a server its folder does not give.
  const t1 = keep(await open('fake', B, { thread: 'th-1' }));
  check((await tools(t1)) === 1, 'a thread in a folder that has the server starts with it on');
  mc(B, 'thread', 'off', 'fake', '--thread=th-1');
  check((await told(t1, 1)) === 1 && (await tools(t1)) === 0 && (await tools(b)) === 1, 'switched off for that thread, it is gone there and nowhere else');
  const t2 = keep(await open('fake', A, { thread: 'th-2' }));
  const t2All = keep(await open('all', A, { thread: 'th-2' }));
  mc(A, 'thread', 'on', 'fake', '--thread=th-2');
  await sleep(1500);
  check((await tools(t2)) === 0 && (await tools(t2All)) === 1, 'switched "on" for a thread in a folder that does not have the server, it stays off');
  const seen = JSON.parse(mc(A, 'threads', '--json')) as { thread: string; servers: string[] }[];
  const s1 = seen.find((x) => x.thread === 'th-1');
  const s2 = seen.find((x) => x.thread === 'th-2');
  check(!!s1 && s1.servers.includes('fake') && !!s2 && s2.servers.includes('all') && !s2.servers.includes('fake'), "a thread's list holds the servers its folder gives it, and not the ones it does not");

  // 8. A connection that does not say where it comes from gets the "everywhere" servers only.
  const raw = keep(await open('fake', B, { noFirstLine: true }));
  const rawAll = keep(await open('all', B, { noFirstLine: true }));
  check((await tools(raw)) === 0 && (await tools(rawAll)) === 1, 'a connection with no first line gets no folder-only server');
  // Only the first line counts. An agent cannot claim another folder, or a check, later on.
  await bNowhere.client.notification({ method: 'notifications/mcp-catalog/hello', params: { probe: true, folder: A } } as never);
  await a.client.notification({ method: 'notifications/mcp-catalog/hello', params: { folder: B } } as never);
  await sleep(300);
  check((await tools(bNowhere)) === 0 && (await tools(a)) === 0, 'a later line that claims another folder or a check is ignored');

  // 9. A catalog caught half way through an edit changes nothing; the last sound one stays in force.
  saveCatalog('{ "version": 1, "servers": {');
  await sleep(1600);
  check((await tools(b)) === 1 && (await tools(a)) === 0 && (await say(b)).text === 'hello', 'a catalog that is not sound leaves every connection as it was');
  saveCatalog();

  // 10. An "everywhere" server with an "except" folder: off there as a server not on for a folder is, on
  // everywhere else, and a session with no folder still gets it.
  except.all = [B];
  saveCatalog();
  check((await told(bAll, 1)) === 1 && (await tools(bAll)) === 0, 'an open connection in the except folder is told, and then shows no tools');
  check((await tools(t2All)) === 1 && (await tools(rawAll)) === 1, 'a connection in another folder, and one with no folder, keep it');
  const beforeExcept = inits;
  reached = 0;
  const bAll2 = keep(await open('all', B));
  const excepted = await say(bAll2);
  check((await tools(bAll2)) === 0 && inits === beforeExcept && reached === 0, 'a new connection from the except folder shows no tools, and the server is never contacted');
  check(excepted.isError && /not on for this folder/.test(excepted.text) && excepted.text.includes(B) && bAll2.client.getServerVersion()?.name === 'all', 'it answers as a server that is there, and a call says in plain words it is not on for this folder');
  on.onmac = 'everywhere';
  except.onmac = [B];
  saveCatalog();
  const startedBefore = fixtures();
  const l3 = keep(await open('onmac', B));
  const l3said = await say(l3, 'where');
  check((await tools(l3)) === 0 && fixtures() === startedBefore && l3said.isError && /not on for this folder/.test(l3said.text), 'a local server is not started in its except folder, shows no tools, and a call says why');
  const l4 = keep(await open('onmac', deep));
  check((await tools(l4)) === 1 && fixtures() === startedBefore + 1, 'it starts in a folder outside the except folder');
  delete except.all;
  saveCatalog();
  check((await told(bAll, 2)) === 2 && (await tools(bAll)) === 1, 'the exception taken out: the open connection in that folder is told and has its tools again');

  // 11. A client that probes before initialize (such as Antigravity's server/discover) gets a JSON-RPC
  // response instead of hanging, can ping before initialize, and still falls back to a full handshake.
  async function rawPipe(name: string, cwd: string) {
    const child = spawn(connect, [name], { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    const queue: Record<string, any>[] = [];
    const waiters: ((msg: Record<string, any>) => void)[] = [];
    lines.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as Record<string, any>;
      const w = waiters.shift();
      if (w) w(msg);
      else queue.push(msg);
    });
    const send = (msg: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    const recv = (ms = 4000) =>
      queue.length
        ? Promise.resolve(queue.shift()!)
        : new Promise<Record<string, any>>((resolve, reject) => {
            const timer = setTimeout(() => {
              const idx = waiters.indexOf(onMsg);
              if (idx >= 0) waiters.splice(idx, 1);
              reject(new Error(`no response within ${ms}ms`));
            }, ms);
            const onMsg = (msg: Record<string, any>) => {
              clearTimeout(timer);
              resolve(msg);
            };
            waiters.push(onMsg);
          });
    const close = () =>
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.stdin.end();
        lines.close();
      });
    return { send, recv, close };
  }

  const preInitBefore = inits;
  const probeOn = await rawPipe('all', A);
  try {
    probeOn.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} });
    const disc = await probeOn.recv();
    probeOn.send({ jsonrpc: '2.0', method: 'notifications/roots/list_changed', params: {} });
    probeOn.send({ jsonrpc: '2.0', id: 2, method: 'ping' });
    const pong = await probeOn.recv();
    check(disc.id === 1 && disc.error?.code === -32601 && pong.id === 2 && pong.result && !pong.error && inits === preInitBefore, 'before initialize on an active server, server/discover gets -32601, notifications are ignored, ping answers {}, and upstream is not contacted');
    probeOn.send({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'folder-check', version: '0.0.1' } } });
    const initRes = await probeOn.recv();
    probeOn.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    probeOn.send({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} });
    const toolsRes = await probeOn.recv();
    check(initRes.id === 3 && !!initRes.result?.protocolVersion && toolsRes.id === 4 && toolsRes.result?.tools?.length === 1 && inits === preInitBefore + 1, 'after server/discover is refused, falling back to initialize and tools/list reaches the server and returns its tools');
  } finally {
    await probeOn.close();
  }

  const preInitOffBefore = inits;
  const probeOff = await rawPipe('nowhere', A);
  try {
    probeOff.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} });
    const discOff = await probeOff.recv();
    probeOff.send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'folder-check', version: '0.0.1' } } });
    const initOff = await probeOff.recv();
    probeOff.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    probeOff.send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
    const toolsOff = await probeOff.recv();
    check(discOff.id === 1 && discOff.error?.code === -32601 && initOff.id === 2 && !!initOff.result?.protocolVersion && toolsOff.id === 3 && toolsOff.result?.tools?.length === 0 && inits === preInitOffBefore, 'before initialize on a server that is off, server/discover still gets -32601 and initialize returns no tools without contacting upstream');
  } finally {
    await probeOff.close();
  }

  // 12. Nothing is left running when the sessions end.
  await Promise.all(opened.map((o) => o.client.close()));
  await sleep(500);
  check(pipes().length === 0 && fixtures() === 0, `every connection closed, no pipe and no local program left behind (${pipes().length}, ${fixtures()})`);
} catch (err) {
  failed++;
  console.log(`FAIL stopped early: ${(err as Error).stack}`);
} finally {
  await stopDaemon().catch(() => {});
  server.close();
  server.closeAllConnections();
  rmSync(box, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
