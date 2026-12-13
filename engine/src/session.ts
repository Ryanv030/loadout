// One agent's connection to one server: passes every message between the agent's side (any pair of
// streams speaking the plain local MCP connection) and the remote server, logged in from the Keychain.
//
// Two rules are applied here, the same for every agent:
// - the folder rule: a server is on for the folders the catalog names. A connection from any other folder
//   is answered here, shows no tools, and the server itself is never contacted from it.
// - the thread switch: a server switched off for one thread shows no tools in that thread and nowhere
//   else. It only takes away from what the folder gives.
// Both can change while a connection is open. The agent is told its lists changed within about a second.
import type { Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { catalogStamp, currentCatalog, placedIn } from './catalog.ts';
import { NeedsLogin } from './provider.ts';
import { HELLO, THREAD_ID, noteSeen, serverOn, threadStamp } from './threads.ts';
import { describeError, publicMessage } from './upstream.ts';
import type { Upstream } from './upstream.ts';

type Caps = Record<string, { listChanged?: boolean } | undefined>;
type Msg = {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: { thread?: unknown; folder?: unknown; parked?: unknown; why?: unknown; session?: unknown; probe?: unknown; protocolVersion?: unknown };
  result?: { protocolVersion?: string; capabilities?: Caps };
  error?: { message?: string };
};

export type Session = { close: () => Promise<void>; closed: Promise<void> };

// What a server that is off answers to "what do you have": nothing.
const EMPTY: Record<string, Record<string, unknown[]>> = {
  'tools/list': { tools: [] },
  'prompts/list': { prompts: [] },
  'resources/list': { resources: [] },
  'resources/templates/list': { resourceTemplates: [] },
};
const LISTS = ['tools', 'prompts', 'resources'] as const;
const kindOf = (method: string) => LISTS.find((k) => method.startsWith(`${k}/`));
const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

const offWords = (name: string, why: 'folder' | 'thread', folder?: string) =>
  why === 'folder'
    ? `${name} is not on for this folder${folder ? ` (${folder})` : ''}. Which folders get a server is set in the MCP catalog.`
    : `${name} is switched off for this thread. To switch it back on: mcp-catalog thread on ${name}`;

// `free` is a check through `mcp-catalog probe`: it asks whether the server answers at all, so it is not
// held to the folder rule or a thread's switches, and it is not written to any thread's list.
export async function startSession(name: string, up: Upstream, input: Readable, output: Writable, log: (line: string) => void, opts: { thread?: string; folder?: string; free?: boolean } = {}): Promise<Session> {
  const remote = up.transport;
  const local = new StdioServerTransport(input as never, output as never);
  let closing = false;
  // Set when the remote side could not be opened at all. The agent then gets the reason as the answer to
  // each request, in plain words, instead of a pipe that closes without saying why.
  let broken: unknown;
  let done: () => void = () => {};
  const closed = new Promise<void>((r) => (done = r));

  // Where this connection comes from. bin/mcp-connect says so in its first line.
  let thread = opts.thread;
  let folder = opts.folder;
  let sessionId: string | undefined;
  let free = opts.free === true;
  let first = true;

  // Why this server is off for this connection right now, or undefined when it is on.
  let why: 'folder' | 'thread' | undefined;
  let looked = false;
  let seenThread = -1;
  let seenCatalog = -1;
  let noted = false;
  // What the agent was told the server can do, and whether the agent has finished saying hello.
  let has: Caps = {};
  let started = false;

  // True when on or off changed since the last look.
  const look = (): boolean => {
    const ts = thread ? threadStamp(thread) : 0;
    const cs = catalogStamp();
    if (looked && ts === seenThread && cs === seenCatalog) return false;
    const was = looked ? why : undefined;
    const before = looked;
    looked = true;
    seenThread = ts;
    seenCatalog = cs;
    const placed = free || placedIn(currentCatalog()?.servers[name], folder);
    why = !placed ? 'folder' : thread && !free && !serverOn(thread, name) ? 'thread' : undefined;
    // A thread's list holds the servers its folder gives it, so a screen shows switches that do something.
    if (placed && thread && !free && !noted) {
      noted = true;
      noteSeen(thread, name, folder, sessionId);
    }
    return before && (was === undefined) !== (why === undefined);
  };
  const tellAgent = () => {
    if (!started) return;
    log(why ? `off now: ${why === 'folder' ? `not on for ${folder ?? 'a session with no folder'}` : `switched off for thread ${thread}`}` : `on now${thread ? ` for thread ${thread}` : ''}`);
    for (const kind of LISTS) if (has[kind]) void local.send({ jsonrpc: '2.0', method: `notifications/${kind}/list_changed` } as never).catch(() => {});
  };
  const watch = setInterval(() => look() && tellAgent(), 1000);
  watch.unref?.();

  const answer = (id: string | number, result: unknown) => void local.send({ jsonrpc: '2.0', id, result } as never).catch(() => {});
  const refuse = (id: string | number, code: number, message: string) => void local.send({ jsonrpc: '2.0', id, error: { code, message } } as never).catch(() => {});
  const answerWithError = (msg: Msg, err: unknown) => {
    if (msg.id === undefined || !msg.method) return;
    refuse(msg.id, -32001, publicMessage(name, err));
  };

  // A request to a server that is off for this connection is answered here and never sent on.
  const answerOff = (msg: Msg): boolean => {
    if (msg.id === undefined || !msg.method || !why) return false;
    const said = offWords(name, why, folder);
    if (EMPTY[msg.method]) answer(msg.id, EMPTY[msg.method]);
    else if (msg.method === 'tools/call') answer(msg.id, { content: [{ type: 'text', text: said }], isError: true });
    else if (msg.method === 'prompts/get' || msg.method === 'resources/read') refuse(msg.id, -32001, said);
    else return false;
    return true;
  };

  // ---- the remote side. Opened only when a message has to go to it. ----
  let opening: Promise<void> | undefined;
  const open = () =>
    (opening ??= (async () => {
      // A login that is not usable yet is not fatal here: each message checks again, so a connection
      // opened before a sign-in starts working once the sign-in is done.
      await up.ready().catch((err) => log(`login not ready: ${describeError(err)}`));
      try {
        await remote.start();
      } catch (err) {
        broken = err;
        log(`could not open the remote side: ${describeError(err)}`);
      }
    })());

  async function sendUp(msg: Msg, attempt = 0): Promise<void> {
    await open();
    if (broken) throw broken;
    try {
      await up.ready();
      await remote.send(msg as never);
    } catch (err) {
      if (attempt === 0 && !(err instanceof NeedsLogin) && /unauthor|401|invalid_token/i.test(String((err as Error)?.message)) && up.rejected()) return sendUp(msg, 1);
      throw err;
    }
  }
  async function forward(msg: Msg): Promise<void> {
    try {
      await sendUp(msg);
    } catch (err) {
      log(`send failed: ${describeError(err)}`);
      answerWithError(msg, err);
    }
  }

  // The agent's own first message, and where the server stands with it:
  // 'no'    the server has not been contacted (the connection started while it was off here)
  // 'asked' the agent's first message was passed on, the answer is on its way
  // 'yes'   the server has answered it
  let agentInit: Msg | undefined;
  let initId: string | number | undefined;
  let contacted: 'no' | 'asked' | 'yes' = 'no';
  let serverHas: Caps = {};
  let waking: Promise<void> | undefined;
  let wakeWait: { id: string; resolve: (m: Msg) => void } | undefined;

  // A server that was off when the connection started and is on now: the agent's first message is sent
  // to it at this point, as if the agent had just connected. The answer stays here.
  const wake = () =>
    (waking ??= (async () => {
      if (!agentInit) throw new Error('the agent has not said hello yet');
      const id = `mcp-catalog-init-${Date.now()}`;
      let timer: NodeJS.Timeout | undefined;
      const got = new Promise<Msg>((resolve, reject) => {
        wakeWait = { id, resolve };
        timer = setTimeout(() => reject(new Error('no answer to the first message in 30 seconds')), 30_000);
      });
      got.catch(() => {});
      try {
        await sendUp({ ...agentInit, id });
        const res = await got;
        if (!res.result?.protocolVersion) throw new Error(res.error?.message ?? 'the server turned the first message down');
        remote.setProtocolVersion?.(res.result.protocolVersion);
        serverHas = res.result.capabilities ?? {};
        await sendUp({ jsonrpc: '2.0', method: 'notifications/initialized' });
        contacted = 'yes';
      } finally {
        clearTimeout(timer);
        wakeWait = undefined;
      }
    })().catch((err) => {
      waking = undefined; // the next message tries again
      throw err;
    }));

  // A message for a server that is on. One that was woken late may lack a kind of list the agent was
  // told about at the start; those are answered here.
  const route = (msg: Msg) => {
    const kind = msg.method ? kindOf(msg.method) : undefined;
    if (waking && kind && !serverHas[kind] && msg.id !== undefined && msg.method) {
      if (EMPTY[msg.method]) answer(msg.id, EMPTY[msg.method]);
      else refuse(msg.id, -32601, `${name} does not offer ${kind}`);
      return;
    }
    void forward(msg);
  };

  const close = async () => {
    if (closing) return closed;
    closing = true;
    clearInterval(watch);
    if (opening) {
      await opening;
      if (!broken) await Promise.race([remote.terminateSession?.().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
    }
    await remote.close().catch(() => {});
    await local.close().catch(() => {});
    done();
  };

  local.onmessage = (raw) => {
    const msg = raw as Msg;
    if (msg.method === HELLO) {
      // Only the first line counts: that one comes from bin/mcp-connect, anything later from the agent.
      if (first) {
        const p = msg.params ?? {};
        if (p.probe === true) free = true;
        folder = text(p.folder) ?? folder;
        if (typeof p.thread === 'string' && THREAD_ID.test(p.thread)) thread = p.thread;
        const s = text(p.session);
        if (s && THREAD_ID.test(s)) sessionId = s;
        looked = false;
        look();
        log(`${free ? 'a check' : `from ${folder ?? 'no folder'}`}${thread && !free ? `, thread ${thread}` : ''}${why ? `: off here (${why === 'folder' ? 'not on for this folder' : 'switched off for this thread'})` : ''}`);
      }
      first = false;
      return;
    }
    first = false;
    look();

    if (msg.method === 'initialize' && msg.id !== undefined) {
      agentInit = msg;
      if (why) {
        // Off here: answered without contacting the server, so nothing of it reaches this session, not
        // even its instructions. The agent is told to listen for "the list changed" on every kind.
        has = { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { listChanged: true } };
        answer(msg.id, { protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26', capabilities: has, serverInfo: { name, version: '0.0.0' } });
        return;
      }
      initId = msg.id;
      contacted = 'asked';
      void forward(msg);
      return;
    }
    if (msg.method === 'notifications/initialized') started = true;

    if (contacted === 'no') {
      // The server has not heard from this connection.
      if (why) {
        if (answerOff(msg)) return;
        if (msg.id !== undefined && msg.method) {
          if (msg.method === 'ping') answer(msg.id, {});
          else refuse(msg.id, -32601, offWords(name, why, folder));
        }
        return;
      }
      if (!agentInit) {
        // A client may probe before initialize (such as Antigravity's server/discover). Answer requests so
        // it can fall back to initialize instead of waiting forever; ignore notifications.
        if (msg.id !== undefined && msg.method) {
          if (msg.method === 'ping') answer(msg.id, {});
          else refuse(msg.id, -32601, 'Method not found');
        }
        return;
      }
      if (msg.method === 'notifications/initialized') return;
      void wake().then(
        () => route(msg),
        (err) => {
          log(`could not start with the server: ${describeError(err)}`);
          answerWithError(msg, err);
        },
      );
      return;
    }
    if (why && answerOff(msg)) return;
    route(msg);
  };
  remote.onmessage = (raw) => {
    const msg = raw as Msg;
    if (wakeWait && msg.id === wakeWait.id) {
      wakeWait.resolve(msg);
      return;
    }
    if (initId !== undefined && msg.id === initId) {
      initId = undefined;
      if (msg.result?.protocolVersion) {
        remote.setProtocolVersion?.(msg.result.protocolVersion);
        contacted = 'yes';
        // On or off can change while the connection is open, so the agent is told to listen for
        // "the list changed", whatever the server itself promised.
        if (msg.result.capabilities) {
          has = msg.result.capabilities;
          for (const kind of LISTS) if (has[kind]) has[kind] = { ...has[kind], listChanged: true };
        }
      }
    }
    void local.send(raw).catch((e) => log(`could not pass a message to the agent: ${e?.message}`));
  };
  remote.onerror = (e) => log(`remote: ${describeError(e)}`);
  local.onerror = (e) => log(`agent side: ${e.message}`);
  local.onclose = () => void close();
  remote.onclose = () => void close();
  input.on('end', () => void close());
  input.on('close', () => void close());

  await local.start();
  return { close, closed };
}

// A local server that is not on for the session's folder, or was switched off for its thread, before the
// agent started it. The agent gets a connection that answers and offers nothing, so the server shows as
// there with no tools and its program is never started. A change takes effect when the agent next starts.
export async function startParked(input: Readable, output: Writable, log: (line: string) => void): Promise<Session> {
  const local = new StdioServerTransport(input as never, output as never);
  let name = 'not-on-here';
  let why: 'folder' | 'thread' = 'thread';
  let folder: string | undefined;
  let closing = false;
  let done: () => void = () => {};
  const closed = new Promise<void>((r) => (done = r));
  const close = async () => {
    if (closing) return closed;
    closing = true;
    await local.close().catch(() => {});
    done();
  };
  const send = (body: Record<string, unknown>) => void local.send({ jsonrpc: '2.0', ...body } as never).catch(() => {});
  const said = () => (why === 'folder' ? offWords(name, 'folder', folder) : `${name} is switched off for this thread. Switch it on with "mcp-catalog thread on ${name}"; it starts the next time this thread's agent starts.`);
  let first = true;
  local.onmessage = (raw) => {
    const msg = raw as Msg;
    if (msg.method === HELLO) {
      if (first) {
        const p = msg.params ?? {};
        if (typeof p.parked === 'string' && SERVER_NAME.test(p.parked)) name = p.parked;
        if (p.why === 'folder') why = 'folder';
        folder = text(p.folder);
        if (why === 'folder') log(`[${name}] not on for ${folder ?? 'a session with no folder'}, not started`);
        else if (typeof p.thread === 'string' && THREAD_ID.test(p.thread)) {
          noteSeen(p.thread, name, folder, text(p.session));
          log(`[${name}] switched off for thread ${p.thread}, not started`);
        }
      }
      first = false;
      return;
    }
    first = false;
    if (msg.id === undefined || !msg.method) return;
    const id = msg.id;
    if (msg.method === 'initialize') send({ id, result: { protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26', capabilities: { tools: {} }, serverInfo: { name, version: '0.0.0' } } });
    else if (msg.method === 'ping') send({ id, result: {} });
    else if (EMPTY[msg.method]) send({ id, result: EMPTY[msg.method] });
    else if (msg.method === 'tools/call') send({ id, result: { content: [{ type: 'text', text: said() }], isError: true } });
    else send({ id, error: { code: -32601, message: said() } });
  };
  local.onerror = (e) => log(`agent side: ${e.message}`);
  local.onclose = () => void close();
  input.on('end', () => void close());
  input.on('close', () => void close());
  await local.start();
  return { close, closed };
}
