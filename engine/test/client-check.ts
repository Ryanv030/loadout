// A sign-in with an app made ahead of time, for a server such as Google's that lets no app register
// itself: the kit's auth() runs against a made-up sign-in server with no registration endpoint, using a
// fake fetch and a made-up Keychain. No network, no real Keychain, no real catalog.
//   node test/client-check.ts
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { bridged, loginRefs } from '../src/catalog.ts';
import type { Catalog } from '../src/catalog.ts';
import { KeychainProvider, presetClient, withSignInParams } from '../src/provider.ts';
import { renewalNote } from '../src/login.ts';

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

const MCP = 'https://mcp.example.test/mcp/v1';
const AS = 'https://accounts.example.test';
const ID = 'made-up-client.apps.example.test';
const SECRET = 'made-up-secret-for-this-test';
const keychain: Record<string, string> = { 'svc/CLIENT_ID': ID, 'svc/CLIENT_SECRET': SECRET };
const fakeRead = (service: string, item: string) => keychain[`${service}/${item}`];

const catalog: Catalog = {
  version: 1,
  callbackPort: 47823,
  servers: {
    g: {
      remote: { url: MCP },
      login: { kind: 'sign-in', scope: 'https://example.test/auth/mail.readonly', client: { id: 'svc/CLIENT_ID', secret: 'svc/CLIENT_SECRET' }, authParams: { access_type: 'offline', prompt: 'consent' } },
      on: [],
    },
    plain: { remote: { url: MCP }, login: { kind: 'sign-in' }, on: [] },
  },
};
const server = bridged(catalog).g;

say(server.signInClient?.id.item === 'CLIENT_ID' && server.signInClient?.secret.service === 'svc', 'the bridge entry carries where the app is kept, not the app itself');
say(!JSON.stringify(server).includes(SECRET) && !JSON.stringify(server).includes(ID), 'no id or secret value is in the bridge entry');
say(server.signInParams?.access_type === 'offline', 'the bridge entry carries the extra page fields');
say(bridged(catalog).plain.signInClient === undefined, 'a sign-in without an app made ahead of time has none, as before');
say(JSON.stringify(loginRefs(catalog.servers.g.login)) === JSON.stringify(['svc/CLIENT_ID', 'svc/CLIENT_SECRET']), 'both halves of the app count as Keychain items the server needs');

{
  let threw = '';
  try {
    presetClient(server, () => undefined);
  } catch (e) {
    threw = (e as Error).message;
  }
  say(threw.includes('svc/CLIENT_ID') && threw.includes('svc/CLIENT_SECRET') && !threw.includes(SECRET), 'a missing app says which Keychain items are missing, and no value');
}

{
  const p = new KeychainProvider('g', server, 'login', 47823);
  p.readKey = fakeRead;
  const info = p.clientInformation() as unknown as { client_id: string; client_secret: string };
  say(info.client_id === ID && info.client_secret === SECRET, 'the provider hands the kit the app from the Keychain');
}

const opened = withSignInParams(new URL(`${AS}/authorize?client_id=${ID}&scope=x`), { access_type: 'offline', prompt: 'consent' });
say(opened.searchParams.get('access_type') === 'offline' && opened.searchParams.get('prompt') === 'consent' && opened.searchParams.get('client_id') === ID, 'the sign-in page gets the extra fields and keeps its own');
say(withSignInParams(new URL(`${AS}/authorize?prompt=consent`), { prompt: 'select_account consent' }).searchParams.getAll('prompt').length === 1, 'a field the page already has is set once, not twice');

// The whole sign-in, as Google runs it: no registration endpoint, the app's secret sent to the token
// endpoint only.
{
  const seen: { registered: boolean; secretSentTo: string[]; tokenBody?: URLSearchParams; opened?: URL } = { registered: false, secretSentTo: [] };
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? '');
    const basic = headers.get('authorization') ?? '';
    if (body.includes(SECRET) || (basic.startsWith('Basic ') && Buffer.from(basic.slice(6), 'base64').toString().includes(SECRET))) seen.secretSentTo.push(url.href);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: MCP, authorization_servers: [`${AS}/`], scopes_supported: ['https://example.test/auth/mail.readonly'] });
    if (url.origin === AS && url.pathname.startsWith('/.well-known/')) {
      return json({ issuer: AS, authorization_endpoint: `${AS}/authorize`, token_endpoint: `${AS}/token`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'] });
    }
    if (url.pathname.includes('register')) {
      seen.registered = true;
      return new Response('no', { status: 404 });
    }
    if (url.href === `${AS}/token`) {
      seen.tokenBody = new URLSearchParams(body);
      return json({ access_token: 'made-up-access', refresh_token: 'made-up-refresh', expires_in: 3599, token_type: 'Bearer' });
    }
    return new Response('not found', { status: 404 });
  };
  let tokens: Record<string, unknown> | undefined;
  let verifier = '';
  const provider = {
    redirectUrl: 'http://127.0.0.1:47823/callback',
    clientMetadata: { client_name: 'check', redirect_uris: ['http://127.0.0.1:47823/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    state: () => 'made-up-state',
    clientInformation: () => presetClient(server, fakeRead) as never,
    saveClientInformation: () => {
      throw new Error('an app made ahead of time must not be registered or saved');
    },
    tokens: () => tokens as never,
    saveTokens: (t: Record<string, unknown>) => {
      tokens = t;
    },
    redirectToAuthorization: (u: URL) => {
      seen.opened = withSignInParams(u, server.signInParams);
    },
    saveCodeVerifier: (v: string) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  const first = await auth(provider as never, { serverUrl: MCP, scope: server.signInScope, fetchFn });
  say(first === 'REDIRECT', 'the sign-in goes to the browser without registering an app');
  say(!seen.registered, 'no registration is tried');
  say(seen.opened?.searchParams.get('client_id') === ID, 'the sign-in page names the app made ahead of time');
  say(seen.opened?.searchParams.get('access_type') === 'offline', 'the sign-in page asks for a renewable login');
  say(!seen.opened?.href.includes(SECRET), 'the app secret is not in the sign-in page address');
  const second = await auth(provider as never, { serverUrl: MCP, scope: server.signInScope, authorizationCode: 'made-up-code', fetchFn });
  say(second === 'AUTHORIZED' && tokens?.refresh_token === 'made-up-refresh', 'the code is exchanged and the login saved with a refresh token');
  say(seen.secretSentTo.length === 1 && seen.secretSentTo[0] === `${AS}/token`, 'the app secret goes to the token endpoint and nowhere else');
}

say(renewalNote('g', undefined, false, 'new', { access_type: 'offline' })?.includes('no refresh token') === true, 'a login without a refresh token, when access_type=offline asked for one, is said');
say(renewalNote('g', undefined, false, 'new', { prompt: 'consent' }) === null, 'nothing is said when no renewable login was asked for');

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
