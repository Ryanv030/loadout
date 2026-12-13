// Opening the sign-in page: in a named Dia profile when the catalog names one, the default way otherwise or when
// that cannot be done. Nothing real is opened: the script runner and `open` are stand-ins.
//   node test/browser-check.ts
import { openSignIn } from '../src/browser.ts';
import type { BrowserIo } from '../src/browser.ts';
import { KeychainProvider } from '../src/provider.ts';
import { bridged, problems } from '../src/catalog.ts';

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

function world(scriptWorks: boolean) {
  const scripts: { source: string; args: string[] }[] = [];
  const opened: string[] = [];
  const said: string[] = [];
  const io: BrowserIo = {
    script: async (source, args) => {
      scripts.push({ source, args });
      return scriptWorks;
    },
    open: (url) => void opened.push(url),
  };
  return { scripts, opened, said, io, log: (l: string) => void said.push(l) };
}

const URL_ = 'https://example.com/authorize?state=abc&x="; do shell script "id';

{
  const w = world(true);
  await openSignIn(URL_, undefined, w.log, w.io);
  say(w.scripts.length === 0 && w.opened.length === 1 && w.opened[0] === URL_, 'no profile: the page opens the default way, no script runs');
}
{
  const w = world(true);
  await openSignIn(URL_, 'The Work Space', w.log, w.io);
  say(w.scripts.length === 1 && w.opened.length === 0, 'a profile: the script runs and nothing opens the default way');
  const s = w.scripts[0];
  say(s.args.length === 2 && s.args[0] === URL_ && s.args[1] === 'The Work Space', 'the address and the profile name go as arguments');
  say(!s.source.includes('example.com') && !s.source.includes('Work Space') && s.source.includes('item 1 of argv') && s.source.includes('item 2 of argv'), 'neither is written into the script text');
  say(w.said.some((l) => l.includes('"The Work Space" profile of Dia')), 'it says which profile it is opening in');
}
{
  const w = world(false);
  await openSignIn(URL_, 'Gone', w.log, w.io);
  say(w.scripts.length === 1 && w.opened.length === 1 && w.opened[0] === URL_, 'a profile that cannot be opened: the page opens the default way instead');
  say(w.said.some((l) => l.includes('could not open it in the "Gone" profile')), 'and it says so');
}
{
  const catalog = { version: 1, callbackPort: 47823, servers: { a: { remote: { url: 'https://example.com/mcp' }, login: { kind: 'sign-in', profile: 'The Work Space' }, on: [] }, b: { remote: { url: 'https://example.com/mcp' }, login: { kind: 'sign-in' }, on: [] } } };
  say(problems(catalog).length === 0, 'a catalog with a sign-in profile passes the checker');
  const e = bridged(catalog as never);
  say(e.a.signInProfile === 'The Work Space' && e.b.signInProfile === undefined, 'the profile reaches the sign-in entry, and only where it is named');
}
{
  const catalog = { version: 1, callbackPort: 47823, servers: { a: { remote: { url: 'https://example.com/mcp' }, login: { kind: 'sign-in', scope: 'openid offline_access' }, on: [] }, b: { remote: { url: 'https://example.com/mcp' }, login: { kind: 'sign-in' }, on: [] } } };
  const e = bridged(catalog as never);
  say(e.a.signInScope === 'openid offline_access' && e.b.signInScope === undefined, 'the scope reaches the sign-in entry, and only where it is named');
  const named = new KeychainProvider('a', e.a, 'login', 47823) as unknown as { clientMetadata: Record<string, unknown> };
  const plain = new KeychainProvider('b', e.b, 'login', 47823) as unknown as { clientMetadata: Record<string, unknown> };
  say(named.clientMetadata.scope === 'openid offline_access' && !('scope' in plain.clientMetadata), 'the app registration asks for the scope only where one is named');
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
