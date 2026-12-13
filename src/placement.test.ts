import { describe, expect, it } from 'vitest';

import {
  catalogFolders,
  catalogSpelling,
  expandHome,
  folderState,
  hasFolderSwitch,
  isOnHere,
  keptExcept,
  listedPaths,
  lostByOn,
  parseExcept,
  parsePlacement,
  placementProblems,
  plainFolder,
  realOf,
  switchedExcept,
  switchedList,
} from './placement';

const HOME = '/Users/me';

describe("the catalog's folder rule", () => {
  it('reads "everywhere" or a list of strings, and nothing else', () => {
    expect(parsePlacement('everywhere')).toBe('everywhere');
    expect(parsePlacement(['~/a', '/b'])).toEqual(['~/a', '/b']);
    expect(parsePlacement([])).toEqual([]);
    for (const odd of ['Everywhere', { 'claude-code': 'everywhere' }, ['~/a', 7], undefined, null]) expect(parsePlacement(odd)).toBeNull();
  });

  it('expands ~ and writes back as the catalog does', () => {
    expect(expandHome(HOME, '~')).toBe(HOME);
    expect(expandHome(HOME, '~/Code/x')).toBe(`${HOME}/Code/x`);
    expect(expandHome(`${HOME}/`, '~/Code/x')).toBe(`${HOME}/Code/x`);
    expect(expandHome(HOME, '/opt/x')).toBe('/opt/x');
    expect(catalogSpelling(HOME, `${HOME}/Code/x`)).toBe('~/Code/x');
    expect(catalogSpelling(HOME, HOME)).toBe('~');
    expect(catalogSpelling(HOME, '/Users/meadow/x')).toBe('/Users/meadow/x');
  });

  it("finds the same problems as mcp-catalog's own check", () => {
    expect(placementProblems(HOME, ['~/a', '/opt/b', '~'])).toEqual(['folder "/Users/me/a" is already covered by "/Users/me"']);
    expect(placementProblems(HOME, ['~/a', '/Users/me/a'])).toEqual(['folder "/Users/me/a" is listed twice']);
    expect(placementProblems(HOME, ['a/b', '', 7])).toEqual(['folder "a/b" must start with / or ~/', 'folder "" must start with / or ~/', 'folder "7" must start with / or ~/']);
    expect(placementProblems(HOME, ['~/a/'])).toEqual(['folder "~/a/" must not end with /']);
    expect(placementProblems(HOME, ['~/a', '~/ab', '/opt'])).toEqual([]);
  });

  it('says where a server stands for a folder', () => {
    expect(folderState(HOME, 'everywhere', `${HOME}/x`)).toEqual({ kind: 'everywhere' });
    expect(folderState(HOME, ['~/x'], `${HOME}/x`)).toEqual({ kind: 'here' });
    expect(folderState(HOME, ['/Users/me/x'], `${HOME}/x`)).toEqual({ kind: 'here' });
    expect(folderState(HOME, ['~/x'], `${HOME}/x/y`)).toEqual({ kind: 'through', folder: '~/x' });
    expect(folderState(HOME, ['~'], `${HOME}/x`)).toEqual({ kind: 'through', folder: '~' });
    expect(folderState(HOME, ['~/x'], `${HOME}/xy`)).toEqual({ kind: 'off' });
    expect(folderState(HOME, [], `${HOME}/x`)).toEqual({ kind: 'off' });
  });

  it('reads an except list: absent is none, anything but a list of strings is not one it knows', () => {
    expect(parseExcept(undefined)).toEqual([]);
    expect(parseExcept(['~/a'])).toEqual(['~/a']);
    for (const odd of ['~/a', ['~/a', 7], null, {}]) expect(parseExcept(odd)).toBeNull();
  });

  it('says a folder in or under the except list is off, only where the rule covers it', () => {
    expect(folderState(HOME, 'everywhere', `${HOME}/x`, undefined, ['~/x'])).toEqual({ kind: 'except' });
    expect(folderState(HOME, 'everywhere', `${HOME}/x/y`, undefined, ['/Users/me/x'])).toEqual({ kind: 'exceptAbove', folder: '/Users/me/x' });
    expect(folderState(HOME, 'everywhere', `${HOME}/xy`, undefined, ['~/x'])).toEqual({ kind: 'everywhere' });
    expect(folderState(HOME, ['~'], `${HOME}/x`, undefined, ['~/x'])).toEqual({ kind: 'except' });
    expect(folderState(HOME, ['~/x'], `${HOME}/x`, undefined, ['~/x'])).toEqual({ kind: 'except' });
    expect(folderState(HOME, ['~/a'], `${HOME}/x`, undefined, ['~/x'])).toEqual({ kind: 'off' });
    const real = (p: string) => (p === `${HOME}/link` ? `${HOME}/x` : p);
    expect(folderState(HOME, 'everywhere', `${HOME}/x`, real, ['~/link'])).toEqual({ kind: 'except' });
  });

  it('says which states are on and which have a switch', () => {
    expect(['everywhere', 'here', 'through', 'off', 'except', 'exceptAbove', 'unknown'].map((kind) => [kind, isOnHere({ kind }), hasFolderSwitch({ kind })])).toEqual([
      ['everywhere', true, true],
      ['here', true, true],
      ['through', true, true],
      ['off', false, true],
      ['except', false, true],
      ['exceptAbove', false, false],
      ['unknown', false, false],
    ]);
  });

  it('switches one folder in the except list, keeping only what the rule covers', () => {
    expect(switchedExcept(HOME, 'everywhere', [], `${HOME}/x`, 'off')).toEqual(['~/x']);
    expect(switchedExcept(HOME, 'everywhere', ['~/x/a', '/opt/b'], `${HOME}/x`, 'off')).toEqual(['/opt/b', '~/x']);
    expect(switchedExcept(HOME, 'everywhere', ['~/x'], `${HOME}/x`, 'off')).toEqual(['~/x']);
    expect(switchedExcept(HOME, 'everywhere', ['/Users/me/x', '/opt/b'], `${HOME}/x`, 'on')).toEqual(['/opt/b']);
    expect(switchedExcept(HOME, ['~/x'], ['/opt/b'], `${HOME}/x/y`, 'off')).toEqual(['~/x/y']);
    expect(keptExcept(HOME, ['~/x'], ['~/x/a', '~/y/a'])).toEqual(['~/x/a']);
    expect(keptExcept(HOME, 'everywhere', ['~/y/a'])).toEqual(['~/y/a']);
  });

  it('switches one folder on or off', () => {
    expect(switchedList(HOME, ['/opt/a'], `${HOME}/x`, 'on')).toEqual(['/opt/a', '~/x']);
    expect(switchedList(HOME, ['~/x/a', '/Users/me/x/b/c', '~/xy'], `${HOME}/x`, 'on')).toEqual(['~/xy', '~/x']);
    expect(switchedList(HOME, ['~/x', '/opt/a'], `${HOME}/x`, 'on')).toEqual(['~/x', '/opt/a']);
    expect(switchedList(HOME, ['/Users/me/x', '/opt/a', '~/x/a'], `${HOME}/x`, 'off')).toEqual(['/opt/a', '~/x/a']);
    expect(switchedList(HOME, ['~/x'], `${HOME}/x`, 'off')).toEqual([]);
  });

  it('compares folders as the disk has them when it is told how, as the bridge does', async () => {
    // ~/x/link leads to /vol/out, and /tmp is /private/tmp.
    const disk: Record<string, string> = { [`${HOME}/x/link`]: '/vol/out', '/tmp/p': '/private/tmp/p' };
    const real = await realOf([...listedPaths(HOME, [['~/x/link', '/tmp/p', 'rel'], 'everywhere', null]), '/vol/out', '/gone'], async (p) => {
      if (p === '/gone') throw new Error('ENOENT');
      return disk[p] ?? p;
    });
    expect(real('/gone')).toBe('/gone');
    expect(folderState(HOME, ['~/x/link'], '/vol/out', real)).toEqual({ kind: 'here' });
    expect(folderState(HOME, ['~/x/link'], '/vol/out/deep', real)).toEqual({ kind: 'through', folder: '~/x/link' });
    expect(folderState(HOME, ['/tmp/p'], '/private/tmp/p', real)).toEqual({ kind: 'here' });
    // As written, the same lists say off.
    expect(folderState(HOME, ['~/x/link'], '/vol/out')).toEqual({ kind: 'off' });

    expect(switchedList(HOME, ['~/x/link', '/opt/a'], '/vol/out', 'off', real)).toEqual(['/opt/a']);
    expect(switchedList(HOME, ['~/x/link'], '/vol/out', 'on', real)).toEqual(['~/x/link']);
    expect(switchedList(HOME, ['/tmp/p'], '/private/tmp/p', 'off', real)).toEqual([]);
    // Switching on the folder that holds the link would drop an entry that leads elsewhere.
    expect(lostByOn(HOME, ['~/x/link', '~/x/plain', '/opt/a'], `${HOME}/x`, real)).toEqual(['~/x/link']);
    expect(lostByOn(HOME, ['~/x/plain'], `${HOME}/x`, real)).toEqual([]);
  });

  it('offers only plain full paths, and every folder a list names once', () => {
    for (const ok of ['/a', `${HOME}/Code/x`]) expect(plainFolder(ok)).toBe(true);
    for (const bad of ['/', '/a/', 'a', '~/a', '/a/../b', '/a//b', '/a/./b', '/a\nb']) expect(plainFolder(bad)).toBe(false);
    expect(catalogFolders(HOME, ['everywhere', ['~/b', '/opt/a', 'rel', '~/b/'], null, ['/Users/me/b', '~']])).toEqual(['/Users/me', '/Users/me/b', '/opt/a']);
  });
});
