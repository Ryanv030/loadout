// mcp-catalog login <name>: one browser sign-in, saved to the Keychain for every agent to use.
// The new login goes to a side slot first. It replaces the saved one only after a real call through it
// shows it reached the account or workspace the catalog expects.
import { createServer } from 'node:http';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { upstream } from './upstream.ts';
import { loadCatalog, getServer } from './catalog.ts';
import type { ServerEntry } from './catalog.ts';
import { KeychainProvider } from './provider.ts';
import { readRecord, writeRecord, deleteRecord, withLock } from './store.ts';

function waitForCode(port: number, expectedState: string, waitMs: number): { code: Promise<string>; close: () => void } {
  let done: (code: string) => void = () => {};
  let fail: (err: Error) => void = () => {};
  const code = new Promise<string>((res, rej) => {
    done = res;
    fail = rej;
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const page = (text: string) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<p style="font:16px system-ui;margin:3rem">${text}</p>`);
    if (url.searchParams.get('state') !== expectedState) {
      page('This sign-in did not start from mcp-catalog. Nothing was saved.');
      return;
    }
    const err = url.searchParams.get('error');
    const got = url.searchParams.get('code');
    if (err || !got) {
      page('Sign-in was not completed. You can close this tab.');
      fail(new Error(`the sign-in page reported: ${err ?? 'no code'}`));
      return;
    }
    page('Approved. Go back to the terminal: it is checking which account this reached.');
    done(got);
  });
  server.on('error', (e) => fail(new Error(`could not listen on 127.0.0.1:${port} (${(e as NodeJS.ErrnoException).code})`)));
  server.listen(port, '127.0.0.1');
  const timer = setTimeout(() => fail(new Error(`no sign-in within ${Math.round(waitMs / 60_000)} minutes`)), waitMs);
  return {
    code,
    close: () => {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
    },
  };
}

export type Check = { checked: false } | { checked: true; ok: boolean; saw: string };

// Makes one real call with the login in `slot` and compares the reply with what the catalog expects.
export async function checkLogin(name: string, server: ServerEntry, callbackPort: number, slot: string = name): Promise<Check> {
  if (!server.expect) return { checked: false };
  const provider = new KeychainProvider(name, server, 'bridge', callbackPort, slot);
  const client = new Client({ name: 'mcp-catalog-check', version: '0.0.1' });
  try {
    await provider.ensureFresh();
    await client.connect(upstream(name, server, { provider }).transport);
    const reply = await client.callTool({ name: server.expect.tool, arguments: {} });
    const text = ((reply.content ?? []) as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '').join(' ');
    return { checked: true, ok: text.includes(server.expect.contains), saw: text.replace(/\s+/g, ' ').slice(0, 200) };
  } finally {
    await client.close().catch(() => {});
  }
}

// The options every sign-in call to the kit's auth() takes: the catalog's scope, when it names one,
// wins over what the server lists (see "scope" in catalog.ts).
export function authOptions(server: Pick<ServerEntry, 'url' | 'signInScope'>, authorizationCode?: string): { serverUrl: string; scope?: string; authorizationCode?: string } {
  return { serverUrl: server.url, ...(server.signInScope ? { scope: server.signInScope } : {}), ...(authorizationCode ? { authorizationCode } : {}) };
}

// What to tell the owner about renewing, from whether the login asked for offline_access and
// whether it holds a refresh token (never the token itself). Null when there is nothing to say.
export function renewalNote(name: string, scope: string | undefined, hasRefresh: boolean, when: 'saved' | 'new', params?: Record<string, string>): string | null {
  const asked = Boolean(scope?.split(' ').includes('offline_access')) || params?.access_type === 'offline';
  if (hasRefresh || !asked) return null;
  return when === 'saved'
    ? `the saved login has no refresh token, so it will lapse. Sign in again with the catalog's scope: mcp-catalog login ${name} --force --new-client`
    : 'the server gave no refresh token although a renewable login was asked for (offline_access or access_type=offline), so this login will lapse when it expires';
}

export async function login(name: string, opts: { force: boolean; noCheck: boolean; newClient: boolean; waitMinutes?: number }): Promise<void> {
  const catalog = loadCatalog();
  const server = getServer(catalog, name);
  if (server.login !== 'sign-in') throw new Error(`"${name}" does not use a browser sign-in (it logs in with ${server.login === 'key' ? 'a key from the Keychain' : 'nothing'})`);
  const say = (line: string) => console.error(`[${name}] ${line}`);
  const existing = readRecord(name);

  if (existing?.tokens && !opts.force) {
    const check = await checkLogin(name, server, catalog.callbackPort);
    const note = renewalNote(name, server.signInScope, Boolean(existing.tokens.refresh_token), 'saved', server.signInParams);
    if (note) say(note);
    if (!check.checked) say('already signed in. Use --force to sign in again.');
    else if (check.ok) say(`already signed in, and it reaches the right place (${server.expect!.contains}). Use --force to sign in again.`);
    else throw new Error(`the saved login reaches the wrong place. Expected "${server.expect!.contains}", got: ${check.saw}. Run: mcp-catalog login ${name} --force`);
    return;
  }

  const slot = `${name}.signin`;
  const side = new KeychainProvider(name, server, 'login', catalog.callbackPort, slot);
  side.log = say;
  await side.forget();
  // Keep the app registration the server already gave us, so sign-ins do not pile up new ones.
  if (existing?.client && !opts.newClient && !server.signInClient) await withLock(slot, () => writeRecord(slot, { v: 1, client: existing.client }));

  if (server.signInHint) say(server.signInHint);
  const waiter = waitForCode(catalog.callbackPort, side.expectedState, (opts.waitMinutes ?? 5) * 60_000);
  waiter.code.catch(() => {});
  try {
    let result = await auth(side, authOptions(server));
    if (result === 'REDIRECT') {
      say(`waiting for you to approve in the browser (${server.note ?? server.url})`);
      const code = await waiter.code;
      result = await auth(side, authOptions(server, code));
    }
    if (result !== 'AUTHORIZED') throw new Error('sign-in did not finish');

    if (!opts.noCheck) {
      const check = await checkLogin(name, server, catalog.callbackPort, slot);
      if (check.checked && !check.ok) {
        throw new Error(`that sign-in reached the wrong place, so it was not saved${existing?.tokens ? ' and the login you had is unchanged' : ''}.\n  expected: ${server.expect!.contains}\n  got:      ${check.saw}\n  ${server.signInHint ?? ''}\n  Then run: mcp-catalog login ${name} --force`);
      }
      if (check.checked) say(`checked: it reaches ${server.expect!.contains}`);
    }
    const fresh = readRecord(slot);
    if (!fresh?.tokens) throw new Error('sign-in finished but no login was saved');
    await withLock(name, () => writeRecord(name, fresh));
    say('signed in, login saved to the Keychain');
    const note = renewalNote(name, server.signInScope, Boolean(fresh.tokens.refresh_token), 'new', server.signInParams);
    if (note) say(note);
  } finally {
    waiter.close();
    await withLock(slot, () => deleteRecord(slot)).catch(() => {});
  }
}
