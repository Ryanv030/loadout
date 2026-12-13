import { describe, expect, it } from 'vitest';

import { folderOptions, temporaryFolder } from './folder-options';
import { setFolderSwitch, type FolderWriteIo } from './folder-write';

const HOME = '/Users/me';
const CATALOG = `${HOME}/.mcp-catalog/catalog.json`;
const PROJ = `${HOME}/Code/proj`;
const WORK = `${HOME}/Code/work`;
const OUTSIDE = '/Volumes/disk/shared';
const KNOWN = [PROJ, WORK, `${HOME}/Code/other`, OUTSIDE, `${HOME}/Code/gone`, `${HOME}/Code/file.txt`];
const FOLDERS = [PROJ, WORK, `${WORK}/a`, `${WORK}/b`, `${HOME}/Code/other`, OUTSIDE, `${HOME}/Code/listed`];

// The catalog as it is kept: two space indent and a closing newline. Fields the app does not
// know (callbackPort, remote, local, login, note, a future field) must come back as they were.
const catalog = (servers: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  `${JSON.stringify({ version: 1, callbackPort: 47823, servers, ...more }, null, 2)}\n`;

const SERVERS = {
  alpha: {
    group: 'Work',
    tags: ['docs'],
    note: 'SENTINEL_NOTE',
    remote: { url: 'https://SENTINEL_REMOTE.example.test/mcp', transport: 'http' },
    login: { kind: 'key', header: 'Authorization', format: 'Bearer {key}', secret: 'SENTINEL_SERVICE/SENTINEL_ITEM' },
    on: ['~/Code/listed'],
  },
  beta: {
    local: { command: 'SENTINEL_CMD', args: ['SENTINEL_ARG'], env: { MODE: 'SENTINEL_ENV' } },
    login: { kind: 'env-keys', env: { API_KEY: 'SENTINEL_KC/SENTINEL_KC_ITEM' } },
    on: [],
  },
  everywhere: { remote: { url: 'https://e.example.test/mcp' }, login: { kind: 'none' }, on: 'everywhere' },
  parent: { remote: { url: 'https://p.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code'] },
  nested: { remote: { url: 'https://n.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code/work/a', '/Users/me/Code/work/b', '~/Elsewhere'] },
  odd: { remote: { url: 'https://o.example.test/mcp' }, login: { kind: 'none' }, on: { 'claude-code': 'everywhere' } },
  mixed: { remote: { url: 'https://m.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code/x', 7] },
  held: { remote: { url: 'https://h.example.test/mcp' }, login: { kind: 'none' }, on: 'everywhere', except: ['~/Code/work'] },
  'bad-except': { remote: { url: 'https://b.example.test/mcp' }, login: { kind: 'none' }, on: 'everywhere', except: '~/Code/proj' },
};

// Files and folders in memory. Every write and rename is noted with its mode.
function fakeWrite(initial: Record<string, string>, links: string[] = [], reals: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const writes: { file: string; text: string; mode: number }[] = [];
  const renames: [string, string][] = [];
  let made = 0;
  let knownAsked = 0;
  const io: FolderWriteIo = {
    home: HOME,
    unique: () => `u${++made}`,
    remove: async (file) => {
      files.delete(file);
    },
    readFile: async (file) => {
      const t = files.get(file);
      if (t === undefined) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
      return t;
    },
    writeFile: async (file, text, mode) => {
      if (files.has(file)) throw Object.assign(new Error(`EEXIST: ${file}`), { code: 'EEXIST' });
      writes.push({ file, text, mode });
      files.set(file, text);
    },
    rename: async (from, to) => {
      renames.push([from, to]);
      const t = files.get(from);
      if (t === undefined) throw new Error('no temp file');
      files.set(to, t);
      files.delete(from);
    },
    realpath: async (path) => reals[path] ?? path,
    kind: async (path, follow) => {
      if (!follow && links.includes(path)) return 'other';
      if (files.has(path)) return 'file';
      if (FOLDERS.includes(path)) return 'dir';
      if (path === `${HOME}/Code/file.txt`) return 'file';
      return 'missing';
    },
  };
  const known = async () => {
    knownAsked++;
    return KNOWN;
  };
  return { io, files, writes, renames, known, knownAsked: () => knownAsked };
}

const flip = (fake: ReturnType<typeof fakeWrite>, body: Record<string, unknown>) => setFolderSwitch(fake.io, CATALOG, fake.known, body);
const onOf = (fake: ReturnType<typeof fakeWrite>, name: string) =>
  (JSON.parse(fake.files.get(CATALOG) as string) as { servers: Record<string, { on: unknown }> }).servers[name].on;
const entryOf = (fake: ReturnType<typeof fakeWrite>, name: string) =>
  (JSON.parse(fake.files.get(CATALOG) as string) as { servers: Record<string, Record<string, unknown>> }).servers[name];

describe('switching a catalog server for a folder', () => {
  it('writes the catalog back byte for byte except that one server\'s list, on then off', async () => {
    const before = catalog(SERVERS, { future: { kept: ['as', 'is'] } });
    const fake = fakeWrite({ [CATALOG]: before });
    expect(await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({ ok: true, line: 'alpha is on in ~/Code/proj' });
    const expected = before.replace('"on": [\n        "~/Code/listed"\n      ]', '"on": [\n        "~/Code/listed",\n        "~/Code/proj"\n      ]');
    expect(expected).not.toBe(before);
    expect(fake.files.get(CATALOG)).toBe(expected);
    expect(fake.writes).toEqual([{ file: `${CATALOG}.u1.tmp`, text: expected, mode: 0o600 }]);
    expect(fake.renames).toEqual([[`${CATALOG}.u1.tmp`, CATALOG]]);

    expect(await flip(fake, { to: 'off', server: 'alpha', folder: PROJ })).toEqual({ ok: true, line: 'alpha is off in ~/Code/proj' });
    expect(fake.files.get(CATALOG)).toBe(before);
    expect([...fake.files.keys()].filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('writes a folder outside the home folder as its full path, and [] when the last folder goes', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    await flip(fake, { folder: OUTSIDE, server: 'beta', to: 'on' });
    expect(onOf(fake, 'beta')).toEqual([OUTSIDE]);
    expect(fake.files.get(CATALOG)).toContain('"on": [\n        "/Volumes/disk/shared"\n      ]');
    await flip(fake, { folder: OUTSIDE, server: 'beta', to: 'off' });
    expect(onOf(fake, 'beta')).toEqual([]);
    expect(fake.files.get(CATALOG)).toContain('"on": []');
  });

  it('switching on a folder drops the listed folders inside it, and keeps the others', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    expect((await flip(fake, { folder: WORK, server: 'nested', to: 'on' })).ok).toBe(true);
    expect(onOf(fake, 'nested')).toEqual(['~/Elsewhere', '~/Code/work']);
  });

  it('switching off removes exactly that folder, however it was spelt', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    expect((await flip(fake, { folder: `${WORK}/b`, server: 'nested', to: 'off' })).ok).toBe(true);
    expect(onOf(fake, 'nested')).toEqual(['~/Code/work/a', '~/Elsewhere']);
  });

  it('switches an every-folder server off in one folder with its except list, and back on byte for byte', async () => {
    const before = catalog(SERVERS);
    const fake = fakeWrite({ [CATALOG]: before });
    expect(await flip(fake, { folder: PROJ, server: 'everywhere', to: 'off' })).toEqual({ ok: true, line: 'everywhere is off in ~/Code/proj' });
    expect(entryOf(fake, 'everywhere')).toMatchObject({ on: 'everywhere', except: ['~/Code/proj'] });
    expect(await flip(fake, { folder: PROJ, server: 'everywhere', to: 'off' })).toEqual({ ok: true, line: 'everywhere was already off in ~/Code/proj' });
    expect(await flip(fake, { folder: PROJ, server: 'everywhere', to: 'on' })).toEqual({ ok: true, line: 'everywhere is on in ~/Code/proj' });
    expect(entryOf(fake, 'everywhere')).not.toHaveProperty('except');
    expect(fake.files.get(CATALOG)).toBe(before);
    expect(await flip(fake, { folder: PROJ, server: 'everywhere', to: 'on' })).toEqual({ ok: true, line: 'everywhere was already on in ~/Code/proj' });
  });

  it('switches a server on through a folder above off here the same way, leaving its list alone', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    expect(await flip(fake, { folder: PROJ, server: 'parent', to: 'off' })).toEqual({ ok: true, line: 'parent is off in ~/Code/proj' });
    expect(entryOf(fake, 'parent')).toMatchObject({ on: ['~/Code'], except: ['~/Code/proj'] });
    expect(await flip(fake, { folder: PROJ, server: 'parent', to: 'on' })).toEqual({ ok: true, line: 'parent is on in ~/Code/proj' });
    expect(entryOf(fake, 'parent')).toEqual(SERVERS.parent);
  });

  it('switching off here drops the except folders inside it, and keeps the others', async () => {
    const fake = fakeWrite({
      [CATALOG]: catalog({ ...SERVERS, wide: { remote: { url: 'https://w.example.test/mcp' }, login: { kind: 'none' }, on: 'everywhere', except: ['~/Code/work/a', '~/Code/other'] } }),
    });
    expect((await flip(fake, { folder: WORK, server: 'wide', to: 'off' })).ok).toBe(true);
    expect(entryOf(fake, 'wide').except).toEqual(['~/Code/other', '~/Code/work']);
  });

  it('switching a listed folder off drops the except folders it no longer covers', async () => {
    const fake = fakeWrite({
      [CATALOG]: catalog({ ...SERVERS, listed: { remote: { url: 'https://l.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code/work'], except: ['~/Code/work/a'] } }),
    });
    expect((await flip(fake, { folder: WORK, server: 'listed', to: 'off' })).ok).toBe(true);
    expect(entryOf(fake, 'listed')).toMatchObject({ on: [] });
    expect(entryOf(fake, 'listed')).not.toHaveProperty('except');
  });

  it('writes nothing when the folder is already as asked', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    expect(await flip(fake, { folder: `${HOME}/Code/listed`, server: 'alpha', to: 'on' })).toEqual({ ok: true, line: 'alpha was already on in ~/Code/listed' });
    expect(await flip(fake, { folder: PROJ, server: 'beta', to: 'off' })).toEqual({ ok: true, line: 'beta was already off in ~/Code/proj' });
    expect(fake.writes).toEqual([]);
  });

  it('keeps both changes when two flips are sent at the same moment', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    const both = await Promise.all([flip(fake, { folder: PROJ, server: 'alpha', to: 'on' }), flip(fake, { folder: PROJ, server: 'beta', to: 'on' })]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(onOf(fake, 'alpha')).toEqual(['~/Code/listed', '~/Code/proj']);
    expect(onOf(fake, 'beta')).toEqual(['~/Code/proj']);
    expect(fake.writes.map((w) => w.file)).toEqual([`${CATALOG}.u1.tmp`, `${CATALOG}.u2.tmp`]);
  });

  it('never writes through a file already at the temp name, and leaves the catalog alone', async () => {
    const before = catalog(SERVERS);
    const fake = fakeWrite({ [CATALOG]: before, [`${CATALOG}.u1.tmp`]: 'SOMETHING ELSE' });
    expect(await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({ ok: false, status: 500, reason: 'Could not write the catalog' });
    expect(fake.files.get(CATALOG)).toBe(before);
    expect(fake.files.get(`${CATALOG}.u1.tmp`)).toBe('SOMETHING ELSE');
    expect(fake.writes).toEqual([]);
  });

  it('removes its own temp file when the rename fails, and leaves the catalog as it was', async () => {
    const before = catalog(SERVERS);
    const fake = fakeWrite({ [CATALOG]: before });
    fake.io.rename = async () => {
      throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    };
    expect(await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({ ok: false, status: 500, reason: 'Could not write the catalog' });
    expect([...fake.files.keys()]).toEqual([CATALOG]);
    expect(fake.files.get(CATALOG)).toBe(before);
  });

  it('leaves alone a catalog that was edited while the switch was being saved', async () => {
    const before = catalog(SERVERS);
    const edited = before.replace('"docs"', '"docs", "added-by-hand"');
    expect(edited).not.toBe(before);
    const fake = fakeWrite({ [CATALOG]: before });
    const write = fake.io.writeFile;
    fake.io.writeFile = async (file, text, mode) => {
      await write(file, text, mode);
      fake.files.set(CATALOG, edited);
    };
    expect(await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({
      ok: false,
      status: 409,
      reason: 'The catalog changed while this was being saved, so it was left alone. Try again',
    });
    expect(fake.files.get(CATALOG)).toBe(edited);
    expect([...fake.files.keys()]).toEqual([CATALOG]);
    expect(fake.renames).toEqual([]);
  });

  it('reads a listed link as the folder it leads to, as the bridge does', async () => {
    const LINK = `${PROJ}/link`;
    const linked = { ...SERVERS, linked: { remote: { url: 'https://l.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code/proj/link'] } };
    const reals = { [LINK]: OUTSIDE };
    // The folder the link leads to counts as on, and switching it off removes the link's entry.
    const fake = fakeWrite({ [CATALOG]: catalog(linked) }, [], reals);
    expect(await flip(fake, { folder: OUTSIDE, server: 'linked', to: 'on' })).toEqual({ ok: true, line: 'linked was already on in /Volumes/disk/shared' });
    expect(fake.writes).toEqual([]);
    expect((await flip(fake, { folder: OUTSIDE, server: 'linked', to: 'off' })).ok).toBe(true);
    expect(onOf(fake, 'linked')).toEqual([]);

    // Switching on the folder that holds the link would drop the link's entry and so switch the
    // server off where the link leads: refused, nothing written.
    const again = fakeWrite({ [CATALOG]: catalog(linked) }, [], reals);
    const r = await flip(again, { folder: PROJ, server: 'linked', to: 'on' });
    expect(r).toEqual({
      ok: false,
      status: 409,
      reason: 'linked is also on in a folder under this one that is a link to somewhere else, so this change is left to the catalog file',
    });
    expect(again.writes).toEqual([]);
  });

  it('refuses every other request and writes nothing, naming nothing from the file', async () => {
    const before = catalog(SERVERS);
    const fake = fakeWrite({ [CATALOG]: before });
    const cases: [Record<string, unknown>, number, string][] = [
      [{ folder: PROJ, server: 'alpha' }, 400, 'This takes exactly folder, server and to'],
      [{ folder: PROJ, server: 'alpha', to: 'on', on: [] }, 400, 'This takes exactly folder, server and to'],
      [{ folder: PROJ, server: 'Alpha', to: 'on' }, 400, 'server must be a catalog server name'],
      [{ folder: PROJ, server: '__proto__', to: 'on' }, 400, 'server must be a catalog server name'],
      [{ folder: PROJ, server: 'alpha', to: 'maybe' }, 400, 'to must be on or off'],
      [{ folder: '~/Code/proj', server: 'alpha', to: 'on' }, 400, 'folder must be a full path to a folder, with no trailing /'],
      [{ folder: `${PROJ}/`, server: 'alpha', to: 'on' }, 400, 'folder must be a full path to a folder, with no trailing /'],
      [{ folder: `${PROJ}/../work`, server: 'alpha', to: 'on' }, 400, 'folder must be a full path to a folder, with no trailing /'],
      [{ folder: '/', server: 'alpha', to: 'on' }, 400, 'folder must be a full path to a folder, with no trailing /'],
      [{ folder: 42, server: 'alpha', to: 'on' }, 400, 'folder must be a full path to a folder, with no trailing /'],
      [{ folder: PROJ, server: 'unknown', to: 'on' }, 404, 'unknown is not in the catalog'],
      [{ folder: `${HOME}/Code/not-offered`, server: 'alpha', to: 'on' }, 400, 'That folder is not one the page offers'],
      [{ folder: `${HOME}/Code/gone`, server: 'alpha', to: 'on' }, 404, 'That folder does not exist'],
      [{ folder: `${HOME}/Code/file.txt`, server: 'alpha', to: 'on' }, 400, 'That path is not a folder'],
      [{ folder: `${WORK}/a`, server: 'held', to: 'on' }, 409, 'held is off here through ~/Code/work, a folder above this one, so it has no switch here'],
      [{ folder: `${WORK}/a`, server: 'held', to: 'off' }, 409, 'held is off here through ~/Code/work, a folder above this one, so it has no switch here'],
      [{ folder: PROJ, server: 'bad-except', to: 'off' }, 409, "bad-except's folder list is not one Loadout knows, so the catalog was left alone"],
      [{ folder: PROJ, server: 'odd', to: 'on' }, 409, "odd's folder list is not one Loadout knows, so the catalog was left alone"],
      [{ folder: PROJ, server: 'mixed', to: 'on' }, 409, "mixed's folder list is not one Loadout knows, so the catalog was left alone"],
    ];
    for (const [body, status, reason] of cases) expect([body, await flip(fake, body)]).toEqual([body, { ok: false, status, reason }]);
    expect(fake.writes).toEqual([]);
    expect(fake.renames).toEqual([]);
    expect(fake.files.get(CATALOG)).toBe(before);
  });

  it('offers only existing catalog folders in standalone mode and respects parent exclusions', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    const io = { ...fake.io, readFile: () => fake.io.readFile(CATALOG) };
    const standalone = await folderOptions(io, 'held', async () => []);
    expect(standalone?.some(option => option.path === PROJ)).toBe(false);
    expect(standalone?.find(option => option.path === WORK + '/a')).toMatchObject({ locked: true, on: false });
    const embedded = await folderOptions(io, 'held', fake.known);
    expect(embedded?.find(option => option.path === PROJ)).toMatchObject({ on: true, locked: false });
    expect(embedded?.some(option => option.path === HOME + '/Code/gone')).toBe(false);
    expect(await folderOptions(io, 'odd', fake.known)).toBeNull();
    expect(fake.writes).toEqual([]);
  });

  it('names inherited rules and alerts the user before a parent replaces more specific folders', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    const io = { ...fake.io, readFile: () => fake.io.readFile(CATALOG) };
    const nested = await folderOptions(io, 'nested', fake.known);
    expect(nested?.find(option => option.path === WORK)?.replaces).toEqual(['~/Code/work/a', '~/Code/work/b']);
    const inherited = await folderOptions(io, 'parent', fake.known);
    expect(inherited?.find(option => option.path === WORK)).toMatchObject({ parent: '~/Code', on: true, inherited: true });
    expect(fake.writes).toEqual([]);
  });

  it('separates worktrees and temporary paths without hiding ordinary projects', () => {
    for (const folder of ['~/Code/.worktrees/feature', '~/.t3/scratch/id', '/private/tmp/test', '~/Projects/worktrees/feature']) {
      expect(temporaryFolder(folder)).toBe(true);
    }
    expect(temporaryFolder('~/Code')).toBe(false);
    expect(temporaryFolder('~/Code/worktree-manager')).toBe(false);
  });

  it('leaves the catalog alone while another Loadout process has the lock', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    fake.io.lock = async () => { throw Error('busy'); };
    expect(await flip(fake, { folder: PROJ, server: 'beta', to: 'on' })).toMatchObject({ ok: false, status: 409 });
    expect(fake.writes).toEqual([]);
  });

  it('offers a folder a catalog list names even when no session ran there', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    expect(KNOWN).not.toContain(`${WORK}/a`);
    expect((await flip(fake, { folder: `${WORK}/a`, server: 'alpha', to: 'on' })).ok).toBe(true);
    expect(onOf(fake, 'alpha')).toEqual(['~/Code/listed', '~/Code/work/a']);
  });

  it('refuses a list that would not pass the catalog\'s own check, and writes nothing', async () => {
    const servers = { ...SERVERS, twice: { remote: { url: 'https://t.example.test/mcp' }, login: { kind: 'none' }, on: ['~/Code/x', '/Users/me/Code/x'] } };
    const before = catalog(servers);
    const fake = fakeWrite({ [CATALOG]: before });
    expect(await flip(fake, { folder: PROJ, server: 'twice', to: 'on' })).toEqual({
      ok: false,
      status: 409,
      reason: "twice's folder list would not pass the catalog's own check, so the catalog was left alone",
    });
    expect(fake.files.get(CATALOG)).toBe(before);
    expect(fake.writes).toEqual([]);
  });

  it('leaves a catalog in another shape alone, byte for byte, before asking for the folder list', async () => {
    const shapes = ['not json at all', '[]', `${JSON.stringify({ version: 2, servers: {} })}\n`, `${JSON.stringify({ version: 1, servers: [] })}\n`, `${JSON.stringify({ version: 1, servers: { alpha: 'x' } })}\n`];
    for (const text of shapes) {
      const fake = fakeWrite({ [CATALOG]: text });
      const r = await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' });
      expect(r.ok).toBe(false);
      expect(r).not.toMatchObject({ status: 500 });
      expect(fake.files.get(CATALOG)).toBe(text);
      expect(fake.writes).toEqual([]);
      expect(fake.knownAsked()).toBe(0);
    }
  });

  it('refuses with no catalog, and leaves a catalog kept behind a link alone', async () => {
    const none = fakeWrite({});
    expect(await flip(none, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({ ok: false, status: 404, reason: 'There is no catalog file' });
    const before = catalog(SERVERS);
    const linked = fakeWrite({ [CATALOG]: before }, [CATALOG]);
    expect(await flip(linked, { folder: PROJ, server: 'alpha', to: 'on' })).toEqual({ ok: false, status: 409, reason: 'The catalog is not a plain file, so it was left alone' });
    expect(linked.files.get(CATALOG)).toBe(before);
    expect([...none.writes, ...linked.writes]).toEqual([]);
  });

  it('never puts an address, command, argument, env or login detail in a line or reason', async () => {
    const fake = fakeWrite({ [CATALOG]: catalog(SERVERS) });
    const out = [
      await flip(fake, { folder: PROJ, server: 'alpha', to: 'on' }),
      await flip(fake, { folder: PROJ, server: 'beta', to: 'on' }),
      await flip(fake, { folder: PROJ, server: 'odd', to: 'on' }),
      await flip(fake, { folder: PROJ, server: 'parent', to: 'on' }),
    ];
    expect(JSON.stringify(out)).not.toMatch(/SENTINEL|example\.test|Bearer|Authorization/);
  });
});
