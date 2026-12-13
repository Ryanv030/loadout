// The sign-in scope reaches the requests: with a made-up server that lists only its own scope, the
// kit's auth() is run with the options login uses (authOptions), against a fake fetch. No network,
// no Keychain, no real catalog.
//   node test/scope-check.ts
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { authOptions, renewalNote } from '../src/login.ts';
import { KeychainProvider } from '../src/provider.ts';

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

const MCP = 'https://mcp.example.test/mcp';
const AS = 'https://auth.example.test';

async function run(scope: string | undefined) {
  const seen: { registered?: Record<string, unknown>; opened?: URL } = {};
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: MCP, authorization_servers: [AS], scopes_supported: ['workspace:member'] });
    if (url.origin === AS && url.pathname.startsWith('/.well-known/')) {
      return json({ issuer: AS, authorization_endpoint: `${AS}/authorize`, token_endpoint: `${AS}/token`, registration_endpoint: `${AS}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
    }
    if (url.href === `${AS}/register`) {
      seen.registered = JSON.parse(String(init?.body));
      return json({ client_id: 'made-up-client', ...seen.registered }, 201);
    }
    return new Response('not found', { status: 404 });
  };
  let client: Record<string, unknown> | undefined;
  let verifier = '';
  const provider = {
    redirectUrl: 'http://127.0.0.1:47823/callback',
    clientMetadata: { client_name: 'check', redirect_uris: ['http://127.0.0.1:47823/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(scope ? { scope } : {}) },
    state: () => 'made-up-state',
    clientInformation: () => client as never,
    saveClientInformation: (c: unknown) => {
      client = c as Record<string, unknown>;
    },
    tokens: () => undefined,
    saveTokens: () => {},
    redirectToAuthorization: (u: URL) => {
      seen.opened = u;
    },
    saveCodeVerifier: (v: string) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  const result = await auth(provider as never, { ...authOptions({ url: MCP, signInScope: scope }), fetchFn });
  return { result, ...seen };
}

{
  const r = await run('workspace:member offline_access');
  say(r.result === 'REDIRECT', 'a sign-in with a named scope goes to the browser');
  say(r.opened?.searchParams.get('scope') === 'workspace:member offline_access', 'the browser page asks for the named scope, not the one the server lists');
  say(r.registered?.scope === 'workspace:member offline_access', 'the app registration asks for it too');
}
{
  const r = await run(undefined);
  say(r.opened?.searchParams.get('scope') === 'workspace:member', 'with no scope named, the sign-in asks for what the server lists, as before');
}
say(authOptions({ url: MCP, signInScope: 'a b' }, 'code-1').authorizationCode === 'code-1' && authOptions({ url: MCP, signInScope: 'a b' }, 'code-1').scope === 'a b', 'the code exchange carries the scope too');
say(!('scope' in authOptions({ url: MCP })), 'no scope key when none is named');

say(renewalNote('x', 'openid offline_access', false, 'new')?.includes('no refresh token') === true, 'a new login without a refresh token, when one was asked for, is said');
say(renewalNote('x', 'openid offline_access', false, 'saved')?.includes('login x --force --new-client') === true, 'a saved login without one says how to sign in again');
say(renewalNote('x', 'openid offline_access', true, 'new') === null && renewalNote('x', 'openid', false, 'new') === null && renewalNote('x', undefined, false, 'saved') === null, 'nothing is said when there is a refresh token or none was asked for');

// The app name a sign-in registers with: the catalog's clientName when it names one (a server such as
// Meta Ads lets only apps it knows register), else the bridge's own name. Reading it touches no Keychain.
{
  const named = new KeychainProvider('x', { url: MCP, transport: 'http', login: 'sign-in', signInClientName: 'mcp-catalog (Claude Code bridge)' }, 'login', 47823);
  const plain = new KeychainProvider('x', { url: MCP, transport: 'http', login: 'sign-in' }, 'login', 47823);
  say(named.clientMetadata.client_name === 'mcp-catalog (Claude Code bridge)', 'a named app name is what the registration sends');
  say(plain.clientMetadata.client_name === 'mcp-catalog (local bridge)', 'with no app name named, the registration sends the bridge name, as before');
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
