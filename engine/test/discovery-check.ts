// Saved sign-in details are used only while they fit the server, and a turned-down renewal is said
// in one line without the body. Made-up addresses only. No network, no Keychain, no real cache.
//   node test/discovery-check.ts
import { discoveryFor, refusalLine } from '../src/provider.ts';

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

const URL_NOW = 'https://mcp.example.test/v2/mcp';
const AS_NOW = 'https://auth.example.test/tenant-1';
const fresh = {
  authorizationServerUrl: AS_NOW,
  resourceMetadata: { resource: URL_NOW, authorization_servers: [AS_NOW] },
  authorizationServerMetadata: { issuer: AS_NOW, token_endpoint: 'https://auth.example.test/oauth/token' },
};

say(discoveryFor(URL_NOW, { url: URL_NOW, state: fresh }) === fresh, 'details saved for this address and fitting it are used');
say(discoveryFor(URL_NOW, fresh) === fresh, 'details saved before the address was kept with them are still used when they fit');
say(discoveryFor(URL_NOW, { url: 'https://mcp.example.test/v1/sse', state: fresh }) === undefined, 'details saved for another address are found again');

// The case that broke: a cache from the old address names the old sign-in server, and the kit later
// filled in the new address's resource details beside it.
const mixed = {
  authorizationServerUrl: 'https://mcp.example.test/',
  resourceMetadata: { resource: URL_NOW, authorization_servers: [AS_NOW] },
  authorizationServerMetadata: { issuer: 'https://mcp.example.test', token_endpoint: 'https://mcp.example.test/v1/token' },
};
say(discoveryFor(URL_NOW, mixed) === undefined, 'details naming a sign-in server the resource does not list are found again');
say(discoveryFor(URL_NOW, { ...fresh, authorizationServerUrl: `${AS_NOW}/` }) !== undefined, 'a trailing slash on the sign-in server is not a difference');
say(discoveryFor(URL_NOW, { ...fresh, resourceMetadata: { resource: 'https://other.example.test/mcp', authorization_servers: [AS_NOW] } }) === undefined, 'a resource on another origin is found again');
say(discoveryFor(URL_NOW, { ...fresh, resourceMetadata: { resource: 'https://mcp.example.test', authorization_servers: [AS_NOW] } }) !== undefined, 'a resource that covers the address by origin is fine');
say(discoveryFor(URL_NOW, { authorizationServerUrl: 'https://mcp.example.test/' }) !== undefined, 'details from a server with no resource metadata are used as before');
say(discoveryFor(URL_NOW, null) === undefined && discoveryFor(URL_NOW, undefined) === undefined && discoveryFor(URL_NOW, { url: URL_NOW, state: null }) === undefined, 'nothing saved reads as nothing');

const answer = (status: number, body: string) => {
  const r = new Response(body, { status, headers: { 'content-type': 'application/json' } });
  Object.defineProperty(r, 'url', { value: 'https://auth.example.test/oauth/token' });
  return r;
};
{
  const line = await refusalLine(answer(400, JSON.stringify({ error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.', refresh_token: 'made-up-secret' })));
  say(line === 'renewal turned down by auth.example.test: HTTP 400 invalid_grant: Unknown or invalid refresh token.', 'a refusal names the host, status, error and description');
  say(!line.includes('made-up-secret'), 'nothing else from the body reaches the line');
}
say((await refusalLine(answer(502, 'gateway down'))) === 'renewal turned down by auth.example.test: HTTP 502', 'a body that is not JSON gives the status alone');
say(!(await refusalLine(answer(400, JSON.stringify({ error: 'x\ny' })))).includes('\n'), 'a line break in the answer does not reach the log');

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
