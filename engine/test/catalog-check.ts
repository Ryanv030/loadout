// The catalog checker: a sound catalog passes, and each kind of mistake is caught and named.
//   node test/catalog-check.ts
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { problems, placedIn, placementWords, byTag } from '../src/catalog.ts';
import type { Server } from '../src/catalog.ts';

const good = () => ({
  version: 1,
  callbackPort: 47823,
  servers: {
    a: { group: 'G', tags: ['tickets', 'work'], remote: { url: 'https://example.com/mcp' }, login: { kind: 'sign-in', expect: { tool: 't', contains: 'c' }, profile: 'Work Space' }, on: ['~/Code/x'] },
    b: { remote: { url: 'https://example.com/mcp' }, login: { kind: 'key', header: 'Authorization', format: 'Bearer {key}', secret: 'svc/ITEM' }, on: 'everywhere' },
    c: { local: { command: 'npx', args: ['-y', 'thing'], env: { REGION: 'us', DB: '${DATABASE_URI}' } }, login: { kind: 'env-keys', env: { API_KEY: 'svc/ITEM' } }, on: ['~/Code/x', '~/Code/y'] },
    d: { local: { command: 'node' }, login: { kind: 'none' }, on: [] },
    e: { local: { command: 'node' }, login: { kind: 'none' }, on: 'everywhere', except: ['~/Code/x', '/elsewhere/z'] },
    f: { local: { command: 'node' }, login: { kind: 'none' }, on: ['~/Code/x', '~/Code/y'], except: ['~/Code/x/no'] },
    g: { local: { command: 'node' }, login: { kind: 'none' }, on: ['~/Code/x'], except: [] },
  },
});

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};
{
  const withScope = good() as any;
  withScope.servers.a.login.scope = 'workspace:member offline_access';
  say(problems(withScope).length === 0, `a sign-in that names its scope passes${problems(withScope).length ? `: ${problems(withScope).join(' | ')}` : ''}`);
}
{
  const preset = good() as any;
  preset.servers.a.login.client = { id: 'svc/CLIENT_ID', secret: 'svc/CLIENT_SECRET' };
  preset.servers.a.login.authParams = { access_type: 'offline', prompt: 'consent', login_hint: 'someone@example.com' };
  preset.servers.a.login.scope = Array.from({ length: 6 }, (_, i) => `https://www.googleapis.com/auth/made.up.scope.${i}`).join(' ');
  say(problems(preset).length === 0, `a sign-in with an app made ahead of time, extra page fields and a long scope passes${problems(preset).length ? `: ${problems(preset).join(' | ')}` : ''}`);
}
say(problems(good()).length === 0, `a sound catalog with all four login kinds, and "except" lists, passes${problems(good()).length ? `: ${problems(good()).join(' | ')}` : ''}`);

// Each case changes one thing and must produce a problem that mentions the given words.
const cases: [string, (c: any) => void, RegExp][] = [
  ['a misspelt field', (c) => { c.servers.a.logn = c.servers.a.login; delete c.servers.a.login; }, /unknown field "logn"/],
  ['an unknown top-level field', (c) => { c.extra = 1; }, /unknown field "extra"/],
  ['a key written out instead of a Keychain pointer', (c) => { c.servers.b.login.secret = 'xoxb-000000000000-made-up-for-this-test'; }, /never hold the key itself/],
  ['a key named variable among plain values', (c) => { c.servers.c.local.env.SHOPIFY_CLIENT_SECRET = 'whatever'; }, /named like a key/],
  ['a database address with a password among plain values', (c) => { c.servers.c.local.env.DB = 'postgres://me:hunter2@db.example.com/x'; }, /password in it/],
  ['an access key passed as an argument', (c) => { c.servers.c.local.args.push('sk-abcdefghijklmnopqrstuvwx'); }, /argument 3 is shaped like an access key/],
  ['an address with a query string', (c) => { c.servers.a.remote.url += '?api_key=1'; }, /query string/],
  ['an address with a user name in it', (c) => { c.servers.a.remote.url = 'https://u:p@example.com/mcp'; }, /user name or password/],
  ['an address that is not https', (c) => { c.servers.a.remote.url = 'http://example.com/mcp'; }, /must use https/],
  ['both remote and local', (c) => { c.servers.a.local = { command: 'x' }; }, /exactly one of "remote" or "local"/],
  ['neither remote nor local', (c) => { delete c.servers.d.local; }, /exactly one of "remote" or "local"/],
  ['a sign-in profile that is not a name', (c) => { c.servers.a.login.profile = 7; }, /login "profile" must be a browser profile name/],
  ['a sign-in scope that is not text', (c) => { c.servers.a.login.scope = 7; }, /login "scope" must be scope names/],
  ['a sign-in scope with a double space', (c) => { c.servers.a.login.scope = 'openid  offline_access'; }, /login "scope" must be scope names/],
  ['a sign-in scope with a quote', (c) => { c.servers.a.login.scope = 'openid "x'; }, /login "scope" must be scope names/],
  ['a scope on a key login', (c) => { c.servers.b.login.scope = 'openid'; }, /unknown field "scope"/],
  ['a sign-in app name that is not text', (c) => { c.servers.a.login.clientName = 7; }, /login "clientName" must be an app name/],
  ['a sign-in app name that is blank', (c) => { c.servers.a.login.clientName = '  '; }, /login "clientName" must be an app name/],
  ['a sign-in app name with a line break', (c) => { c.servers.a.login.clientName = 'Claude\nx'; }, /login "clientName" must be an app name/],
  ['a sign-in app secret written out', (c) => { c.servers.a.login.client = { id: 'svc/ID', secret: 'GOCSPX-made-up-for-this-test' }; }, /client "secret" must point at a key/],
  ['a sign-in app with no id', (c) => { c.servers.a.login.client = { secret: 'svc/SECRET' }; }, /client "id" must point at a key/],
  ['a sign-in app with an unknown field', (c) => { c.servers.a.login.client = { id: 'svc/ID', secret: 'svc/SECRET', extra: 'x' }; }, /unknown field "extra"/],
  ['a sign-in app and an app name together', (c) => { c.servers.a.login.client = { id: 'svc/ID', secret: 'svc/SECRET' }; c.servers.a.login.clientName = 'Claude'; }, /Keep one/],
  ['a sign-in app on a key login', (c) => { c.servers.b.login.client = { id: 'svc/ID', secret: 'svc/SECRET' }; }, /unknown field "client"/],
  ['page fields that are not an object', (c) => { c.servers.a.login.authParams = 'access_type=offline'; }, /login "authParams" must be an object/],
  ['a page field the sign-in sets itself', (c) => { c.servers.a.login.authParams = { redirect_uri: 'https://elsewhere.example.com' }; }, /"redirect_uri" is set by the sign-in itself/],
  ['a page field that changes the app', (c) => { c.servers.a.login.authParams = { client_id: 'x' }; }, /"client_id" is set by the sign-in itself/],
  ['a page field with a bad name', (c) => { c.servers.a.login.authParams = { 'Access-Type': 'offline' }; }, /is not a field name/],
  ['a page field that is not text', (c) => { c.servers.a.login.authParams = { access_type: 1 }; }, /must be text/],
  ['a page field with a line break', (c) => { c.servers.a.login.authParams = { prompt: 'consent\nx' }; }, /must be text/],
  ['a scope that is far too long', (c) => { c.servers.a.login.scope = 'x'.repeat(2001); }, /login "scope" must be scope names/],
  ['an app name on a key login', (c) => { c.servers.b.login.clientName = 'Claude'; }, /unknown field "clientName"/],
  ['a sign-in profile with a line break', (c) => { c.servers.a.login.profile = 'Work\nactivate'; }, /login "profile" must be a browser profile name/],
  ['a browser sign-in on a local server', (c) => { c.servers.d.login = { kind: 'sign-in' }; }, /"sign-in" login is for a remote server/],
  ['a header key on a local server', (c) => { c.servers.d.login = { kind: 'key', header: 'X', secret: 's/i' }; }, /"key" login is for a remote server/],
  ['env keys on a remote server', (c) => { c.servers.a.login = { kind: 'env-keys', env: { A: 's/i' } }; }, /"env-keys" login is for a local server/],
  ['the same variable as a plain value and a key', (c) => { c.servers.c.local.env.API_KEY2 = 'x'; c.servers.c.login.env.REGION = 's/i'; }, /set both as a plain value and as a key/],
  ['an unknown login kind', (c) => { c.servers.a.login = { kind: 'magic' }; }, /is not one of none, sign-in, key, env-keys/],
  ['no "on" at all', (c) => { delete c.servers.a.on; }, /needs "on"/],
  ['a folder that is not a full path', (c) => { c.servers.a.on = ['Code/x']; }, /must start with \/ or ~\//],
  ['a folder inside another listed folder', (c) => { c.servers.a.on = ['~/Code/x', '~/Code/x/y']; }, /already covered by/],
  ['a folder listed twice', (c) => { c.servers.a.on = ['~/Code/x', '~/Code/x']; }, /listed twice/],
  ['one answer per agent, the form that is no longer read', (c) => { c.servers.c.on = { 'claude-code': ['~/Code/x'], codex: 'everywhere' }; }, /one rule for every agent/],
  ['"on" that is neither "everywhere" nor a list', (c) => { c.servers.c.on = 'sometimes'; }, /must be "everywhere" or a list of folders/],
  ['"except" that is not a list', (c) => { c.servers.e.except = 'everywhere'; }, /"except" must be a list of folders/],
  ['an except folder that is not a full path', (c) => { c.servers.e.except = ['Code/x']; }, /"except": folder "Code\/x" must start with \/ or ~\//],
  ['an except folder that ends with /', (c) => { c.servers.e.except = ['~/Code/x/']; }, /"except": folder "~\/Code\/x\/" must not end with \//],
  ['an except folder listed twice', (c) => { c.servers.e.except = ['~/Code/x', '~/Code/x']; }, /"except": folder "~\/Code\/x" is listed twice/],
  ['an except folder inside another except folder', (c) => { c.servers.e.except = ['~/Code/x', '~/Code/x/y']; }, /"except": folder ".*\/Code\/x\/y" is already covered by/],
  ['an except folder "on" does not cover', (c) => { c.servers.f.except = ['~/Code/z']; }, /"except": folder "~\/Code\/z" is not inside any folder "on" names, so it changes nothing/],
  ['an except folder above the "on" folder', (c) => { c.servers.f.except = ['~/Code']; }, /"except": folder "~\/Code" is not inside any folder "on" names/],
  ['an except folder on a server that is off', (c) => { c.servers.d.except = ['~/Code/x']; }, /server "d" "except": folder "~\/Code\/x" is not inside any folder "on" names/],
  ['a bad server name', (c) => { c.servers['Bad Name'] = c.servers.d; }, /the name may hold/],
  ['a tag with a space or capitals', (c) => { c.servers.a.tags = ['Email Marketing']; }, /tag "Email Marketing" may hold/],
  ['a tag listed twice', (c) => { c.servers.a.tags = ['work', 'work']; }, /a tag is listed twice/],
  ['tags that are not a list', (c) => { c.servers.a.tags = 'work'; }, /"tags" must be a list/],
  ['a wrong version', (c) => { c.version = 2; }, /"version" must be 1/],
];
for (const [what, change, want] of cases) {
  const c = good();
  change(c);
  const got = problems(c);
  say(got.some((p) => want.test(p)), `${what} is caught${got.some((p) => want.test(p)) ? '' : `. Got: ${got.join(' | ') || 'no problem at all'}`}`);
}

const s = good().servers as unknown as Record<string, Server>;
const home = homedir();
say(placedIn(s.b, '/anywhere/at/all') && placedIn(s.b, undefined), '"everywhere" is on in any folder, and for a session with no folder');
say(!placedIn(s.d, join(home, 'Code/x')) && !placedIn(s.d, undefined), '[] is on nowhere');
say(placedIn(s.a, join(home, 'Code/x')) && placedIn(s.a, join(home, 'Code/x/deep/er')), 'a listed folder covers itself and everything under it');
say(!placedIn(s.a, join(home, 'Code/xy')) && !placedIn(s.a, join(home, 'Code')) && !placedIn(s.a, '/'), 'a folder that only starts with the same letters, the folder above, and / are not covered');
say(placedIn(s.c, join(home, 'Code/y/z')) && !placedIn(s.c, join(home, 'Code/z')), 'with two folders listed, either one counts');
say(!placedIn(s.a, undefined) && !placedIn(s.a, '') && !placedIn(s.a, 'Code/x'), 'a session with no folder, or one that is not a full path, gets no folder-only server');
say(!placedIn(undefined, join(home, 'Code/x')), 'a server that is not in the catalog is on nowhere');

// "except": off in the folders it names and under them, on everywhere else "on" covers.
say(!placedIn(s.e, join(home, 'Code/x')) && !placedIn(s.e, join(home, 'Code/x/deep')) && !placedIn(s.e, '/elsewhere/z'), 'an "everywhere" server is off in an except folder and everything under it');
say(placedIn(s.e, join(home, 'Code/xy')) && placedIn(s.e, join(home, 'Code')) && placedIn(s.e, '/elsewhere'), 'it stays on in a folder that only starts with the same letters, and in the folder above');
say(placedIn(s.e, undefined) && placedIn(s.e, ''), 'a session with no folder still gets an "everywhere" server: an exception needs a folder');
say(!placedIn(s.f, join(home, 'Code/x/no')) && !placedIn(s.f, join(home, 'Code/x/no/deeper')) && placedIn(s.f, join(home, 'Code/x')) && placedIn(s.f, join(home, 'Code/x/yes')) && placedIn(s.f, join(home, 'Code/y')), 'a folder list with an except folder under one of its folders: off there, on in the rest');
say(!placedIn(s.f, join(home, 'Code/z')), 'an except list never turns a server on where "on" does not');
say(placedIn(s.g, join(home, 'Code/x')), 'an empty except list changes nothing');

const words = (k: string) => placementWords(s[k]);
say(words('b') === 'everywhere' && words('d') === 'off' && words('c') === '~/Code/x, ~/Code/y' && words('g') === '~/Code/x', `the words for where a server is on, with no exception (${words('b')} | ${words('d')} | ${words('c')} | ${words('g')})`);
say(words('e') === 'everywhere except ~/Code/x, /elsewhere/z' && words('f') === '~/Code/x, ~/Code/y except ~/Code/x/no', `the words name the exceptions (${words('e')} | ${words('f')})`);

const box = mkdtempSync(join(tmpdir(), 'mcc-'));
mkdirSync(join(box, 'real', 'sub'), { recursive: true });
symlinkSync(join(box, 'real'), join(box, 'link'));
const linked = { ...s.a, on: [join(box, 'link')] } as Server;
say(placedIn(linked, join(box, 'real', 'sub')) && placedIn({ ...s.a, on: [join(box, 'real')] } as Server, join(box, 'link', 'sub')), 'a folder reached through a link is the same folder');
const exceptLink = { ...s.b, except: [join(box, 'link', 'sub')] } as Server;
const exceptReal = { ...s.b, except: [join(box, 'real', 'sub')] } as Server;
say(!placedIn(exceptLink, join(box, 'real', 'sub')) && !placedIn(exceptReal, join(box, 'link', 'sub')) && placedIn(exceptLink, join(box, 'real')), 'an except folder reached through a link is the same folder, either way round');
const viaLink = { version: 1, callbackPort: 47823, servers: { h: { local: { command: 'node' }, login: { kind: 'none' }, on: [join(box, 'link')], except: [join(box, 'real', 'sub')] } } };
say(problems(viaLink).length === 0, `an except folder inside the "on" folder only through a link is not called a folder that does nothing${problems(viaLink).length ? `: ${problems(viaLink).join(' | ')}` : ''}`);
rmSync(box, { recursive: true, force: true });

say(JSON.stringify([...byTag(good() as any)]) === '[["tickets",["a"]],["work",["a"]],["",["b","c","d","e","f","g"]]]', 'servers are found by tag, and the ones with no tag are listed last');

console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
