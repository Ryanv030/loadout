// Keys kept in 1Password: the pointer, the allowed-vault guard, the list shown before anything is read, and
// the copy kept in the Keychain. A made-up 1Password and a made-up Keychain; no real one is touched.
//   node test/keys-check.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridged, loginRefs, problems } from '../src/catalog.ts';
import type { Catalog } from '../src/catalog.ts';
import { cacheService, isKeyRef, keyLocation, loadSettings, opKeys, readLocation, refreshKeys, vaultProblems } from '../src/keys.ts';
import type { OpReadResult } from '../src/keys.ts';
import { presetClient } from '../src/provider.ts';
import { apply, notReady } from '../src/sync.ts';

let failed = 0;
const say = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

const A = 'a'.repeat(26); // an allowed vault
const B = 'b'.repeat(26); // a vault that is not allowed
const I1 = '1'.repeat(26);
const I2 = '2'.repeat(26);
const I3 = '3'.repeat(26);
const SLACK = `op://${A}/${I1}/credential`;
const SECTIONED = `op://${A}/${I1}/api/token`;
const APP_ID = `op://${A}/${I2}/username`;
const APP_SECRET = `op://${A}/${I2}/credential`;
const STRAY = `op://${B}/${I3}/password`;
const VALUES: Record<string, string> = {
  [SLACK]: 'made-up-slack-token',
  [SECTIONED]: 'made-up-sectioned-token',
  [APP_ID]: 'made-up-client-id',
  [APP_SECRET]: 'made-up-client-secret',
  [STRAY]: 'made-up-bank-password',
};

say(isKeyRef(SLACK) && isKeyRef(SECTIONED) && isKeyRef('svc/ITEM') && isKeyRef('keychain:svc/ITEM'), 'a 1Password pointer (with or without a section), a Keychain pointer and a keychain: pointer are all keys');
say(!isKeyRef('op://Machine Vault/Slack/credential') && !isKeyRef(`op://${A}/${I1}`) && !isKeyRef('xoxb-made-up'), 'a pointer by name, a pointer with no field and a bare value are not');
say(keyLocation('svc/ITEM').service === 'svc' && keyLocation('keychain:svc/ITEM').item === 'ITEM', 'a Keychain pointer is read where it says');
say(keyLocation(SLACK).service === cacheService() && !keyLocation(SLACK).item.includes('/'), 'a 1Password pointer is read from the copy refresh keeps');
say(keyLocation(SECTIONED).item.endsWith('.api.token') && keyLocation(SECTIONED).item !== keyLocation(SLACK).item, 'a 1Password pointer with a section maps to its own cache item');

// Bad MCP_CATALOG_KEYS_SERVICE is rejected before it can reach Keychain commands.
{
  const prev = process.env.MCP_CATALOG_KEYS_SERVICE;
  process.env.MCP_CATALOG_KEYS_SERVICE = 'bad service\nadd-generic-password';
  let badSvc = '';
  try {
    cacheService();
  } catch (e) {
    badSvc = (e as Error).message;
  } finally {
    if (prev === undefined) delete process.env.MCP_CATALOG_KEYS_SERVICE;
    else process.env.MCP_CATALOG_KEYS_SERVICE = prev;
  }
  say(badSvc.includes('bad Keychain service name'), 'a whitespace or newline in MCP_CATALOG_KEYS_SERVICE is refused');
}

const catalog: Catalog = {
  version: 1,
  callbackPort: 47823,
  servers: {
    slack: { remote: { url: 'https://mcp.example.test/mcp' }, login: { kind: 'key', header: 'Authorization', format: 'Bearer {key}', secret: SLACK }, on: [] },
    mail: { remote: { url: 'https://mail.example.test/mcp' }, login: { kind: 'sign-in', client: { id: APP_ID, secret: APP_SECRET } }, on: [] },
    tool: { local: { command: 'made-up-tool' }, login: { kind: 'env-keys', env: { TOOL_KEY: 'svc/TOOL_KEY' } }, on: [] },
  },
};
say(problems(catalog).length === 0, 'a catalog with 1Password and Keychain pointers is sound');
say(problems({ ...catalog, servers: { s: { remote: { url: 'https://s.example.test' }, login: { kind: 'key', header: 'Authorization', secret: SECTIONED }, on: [] } } }).length === 0, 'a 1Password pointer with a section passes catalog validation');
say(problems({ ...catalog, servers: { x: { remote: { url: 'https://x.example.test' }, login: { kind: 'key', header: 'Authorization', secret: 'op://Some Vault/Item/credential' }, on: [] } } } as Catalog).some((p) => p.includes('op://<vault id>')), 'a 1Password pointer by name is refused, and the message says how to write one');
say(opKeys(catalog).map((k) => k.server).join(',') === 'slack,mail,mail', 'every 1Password key is found, with the server that names it');
say(bridged(catalog).slack.key?.service === cacheService() && bridged(catalog).mail.signInClient?.secret.service === cacheService(), 'the bridge reads 1Password keys from the copy');
say(!JSON.stringify(bridged(catalog)).includes('made-up'), 'no value is in the bridge entry');
say(JSON.stringify(loginRefs(catalog.servers.mail.login)) === JSON.stringify([APP_ID, APP_SECRET]), 'both halves of a 1Password sign-in app are keys the server needs');

const dir = mkdtempSync(join(tmpdir(), 'keys-check-'));
try {
  // Settings: allowed vaults by ID, plus malformed settings handling.
  const settingsFile = join(dir, 'settings.json');
  writeFileSync(settingsFile, JSON.stringify({ allowedVaults: [{ id: A, name: 'Machine: Made-up' }] }));
  const settings = loadSettings(settingsFile);
  say(settings.allowedVaults.length === 1 && settings.allowedVaults[0].name === 'Machine: Made-up', 'settings name the allowed vaults by ID');
  say(loadSettings(join(dir, 'none.json')).allowedVaults.length === 0, 'with no settings file, no vault is allowed');
  const expectLoadError = (file: string, content: string, match: string, label: string) => {
    const p = join(dir, file);
    writeFileSync(p, content);
    let threw = '';
    try {
      loadSettings(p);
    } catch (e) {
      threw = (e as Error).message;
    }
    say(threw.includes(match), label);
  };
  expectLoadError('bad.json', JSON.stringify({ allowedVaults: [{ name: 'Machine: Made-up' }] }), '"id"', 'an allowed vault given by name only is refused');
  expectLoadError('null.json', 'null', 'JSON object', 'a null settings file is refused with a clear error');
  expectLoadError('broken.json', '{not json', 'not valid JSON', 'invalid JSON in settings is refused with a clear error');
  expectLoadError('str.json', JSON.stringify({ allowedVaults: 'nope' }), 'must be a list', 'non-array allowedVaults is refused');

  const withStray: Catalog = { ...catalog, servers: { ...catalog.servers, stray: { remote: { url: 'https://s.example.test' }, login: { kind: 'key', header: 'Authorization', secret: STRAY }, on: [] } } };
  say(vaultProblems(catalog, settings).length === 0, 'keys in allowed vaults pass');
  say(vaultProblems(withStray, settings).length === 1 && vaultProblems(withStray, settings)[0].startsWith('stray:'), 'a key in a vault that is not allowed is named');

  // Guard 1 in sync: notReady holds back a disallowed vault, and apply refuses before touching anything.
  const heldWhy = notReady('stray', withStray.servers.stray, settings);
  say(!!heldWhy && heldWhy.includes('vault not allowed'), 'notReady holds back a server whose 1Password vault is not allowed');
  {
    const catFile = join(dir, 'catalog.json');
    writeFileSync(catFile, JSON.stringify(withStray));
    const prevCat = process.env.MCP_CATALOG_FILE;
    const prevSet = process.env.MCP_CATALOG_SETTINGS;
    process.env.MCP_CATALOG_FILE = catFile;
    process.env.MCP_CATALOG_SETTINGS = settingsFile;
    let applyWhy = '';
    try {
      await apply({ probe: false, say: () => {} });
    } catch (e) {
      applyWhy = (e as Error).message;
    } finally {
      if (prevCat === undefined) delete process.env.MCP_CATALOG_FILE;
      else process.env.MCP_CATALOG_FILE = prevCat;
      if (prevSet === undefined) delete process.env.MCP_CATALOG_SETTINGS;
      else process.env.MCP_CATALOG_SETTINGS = prevSet;
    }
    say(applyWhy.startsWith('refused') && applyWhy.includes('stray:'), 'apply refuses a catalog pointing outside allowed 1Password vaults');
  }

  // Refresh, against a made-up 1Password and Keychain.
  const fake = (override?: (ref: string) => OpReadResult) => {
    const said: string[] = [];
    const read: string[] = [];
    const writeSizes: number[] = [];
    const kc: Record<string, string> = {};
    let askedAfter = -1;
    return {
      said,
      read,
      writeSizes,
      kc,
      asked: () => askedAfter,
      deps: (answer: boolean) => ({
        opRead: (ref: string): OpReadResult => {
          read.push(ref);
          if (override) return override(ref);
          const v = VALUES[ref];
          return v !== undefined ? { ok: true, value: v } : { ok: false, error: 'item not found' };
        },
        write: (loc: { service: string; item: string }, text: string) => {
          writeSizes.push(text.length);
          kc[`${loc.service}/${loc.item}`] = text;
          return true;
        },
        has: (loc: { service: string; item: string }) => `${loc.service}/${loc.item}` in kc,
        del: (loc: { service: string; item: string }) => {
          delete kc[`${loc.service}/${loc.item}`];
        },
        ask: async () => {
          askedAfter = read.length;
          return answer;
        },
        say: (line: string) => said.push(line),
      }),
    };
  };
  {
    const f = fake();
    const n = await refreshKeys(catalog, settings, f.deps(true));
    say(n === 3 && f.read.length === 3, 'refresh reads each 1Password key once, and copies all three');
    say(f.asked() === 0, 'it asks before it reads anything');
    say(f.said.some((l) => l.includes('slack') && l.includes('Machine: Made-up')) && f.said.some((l) => l.includes('mail')), 'the list names each server and the vault by name');
    say(!f.said.join('\n').includes('made-up-'), 'no value is printed');
    const read = (s: string, i: string) => f.kc[`${s}/${i}`];
    say(readLocation(keyLocation(SLACK), read) === 'made-up-slack-token', 'a server reads the copy back as the key');
    const p = presetClient(bridged(catalog).mail, read);
    say(p?.client_id === 'made-up-client-id' && p?.client_secret === 'made-up-client-secret', 'a sign-in app kept in 1Password reaches the sign-in');
  }
  {
    const f = fake();
    const n = await refreshKeys(catalog, settings, f.deps(false));
    say(n === 0 && f.read.length === 0 && Object.keys(f.kc).length === 0, 'a "no" reads nothing and writes nothing');
  }
  {
    const f = fake();
    let why = '';
    try {
      await refreshKeys(withStray, settings, f.deps(true));
    } catch (e) {
      why = (e as Error).message;
    }
    say(why.startsWith('refused') && f.read.length === 0 && f.asked() === -1, 'a key outside the allowed vaults stops refresh before it asks or reads anything');
  }
  {
    // Auth/cancel failure stops immediately instead of prompting for every remaining key.
    const f = fake(() => ({ ok: false, error: 'authorization prompt dismissed', stop: true }));
    let why = '';
    try {
      await refreshKeys(catalog, settings, f.deps(true));
    } catch (e) {
      why = (e as Error).message;
    }
    say(f.read.length === 1 && why.includes('authorization prompt dismissed'), 'a cancelled 1Password prompt stops immediately and surfaces the reason');
  }
  {
    // A large key (e.g. a multi-KB JSON service-account file) is split into <= 3,000-char Keychain parts,
    // round-trips intact, and shrinking it back removes old parts.
    const bigJson = JSON.stringify({ type: 'made-up', private_key: '-----BEGIN MADE-UP-----\n' + 'A'.repeat(9000) + '\n-----END MADE-UP-----\n' }, null, 2);
    const oneServer: Catalog = { ...catalog, servers: { slack: catalog.servers.slack } };
    const f = fake(() => ({ ok: true, value: bigJson }));
    const n = await refreshKeys(oneServer, settings, f.deps(true));
    const loc = keyLocation(SLACK);
    const read = (s: string, i: string) => f.kc[`${s}/${i}`];
    say(n === 1 && f.writeSizes.every((len) => len <= 3000) && f.writeSizes.length > 2, 'a large JSON key is split so every Keychain write stays within 3,000 chars');
    say(readLocation(loc, read) === bigJson, 'a large chunked key reads back intact');
    // Tampering with a chunk fails the checksum.
    const savedPart0 = f.kc[`${loc.service}/${loc.item}.0`];
    f.kc[`${loc.service}/${loc.item}.0`] = 'AAAA';
    say(readLocation(loc, read) === undefined, 'a corrupted chunk is rejected by its checksum');
    f.kc[`${loc.service}/${loc.item}.0`] = savedPart0;
    // Shrinking back to a short value cleans up old parts.
    const shrinkDeps = { ...f.deps(true), opRead: (): OpReadResult => ({ ok: true, value: 'short-key' }) };
    await refreshKeys(oneServer, settings, shrinkDeps);
    say(readLocation(loc, read) === 'short-key' && !(`${loc.service}/${loc.item}.0` in f.kc), 'rewriting a large key with a short value removes the old parts');
  }
  {
    const json = '{\n  "type": "made-up",\n  "key": "line one\\nline two"\n}';
    const kc: Record<string, string> = {};
    const loc = keyLocation(SLACK);
    kc[`${loc.service}/${loc.item}`] = Buffer.from(json).toString('base64');
    say(readLocation(loc, (s, i) => kc[`${s}/${i}`]) === json, 'a key with line breaks (a JSON key file) survives the copy');
  }
  say(readLocation({ service: 'svc', item: 'X' }, () => 'plain-as-stored') === 'plain-as-stored', 'a Keychain key is read exactly as stored');
  say(readLocation({ service: cacheService(), item: 'manual-item' }, () => 'plain-as-stored') === 'plain-as-stored', 'a non-op item under the cache service is not base64-decoded');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
