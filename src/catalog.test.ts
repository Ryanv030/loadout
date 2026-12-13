import { describe, expect, it } from 'vitest';

import { catalogGroups } from './catalog';
import { parsePlacements } from './entries';

const HOME = '/Users/me';
const j = (o: unknown) => JSON.stringify(o);

// Every value that must never reach a catalog server row holds a sentinel.
const catalog = j({
  version: 1,
  callbackPort: 47823,
  servers: {
    everywhere: {
      group: 'Work',
      tags: ['docs'],
      remote: { url: 'https://SENTINEL_REMOTE.example.test/mcp' },
      login: { kind: 'sign-in', url: 'https://SENTINEL_LOGIN.example.test', hint: 'Approve in work.' },
      note: 'SENTINEL_NOTE',
      on: 'everywhere',
      except: ['~/Code/work/excluded'],
    },
    project: {
      group: 'Work',
      tags: ['tickets'],
      remote: { url: 'https://p.example.test/SENTINEL_PATH' },
      login: { kind: 'key', secret: 'SENTINEL_SECRET' },
      on: ['~/Code/work/barn', '/Users/me/Code/tools/helper', '~/Code/work/barn'],
      except: ['~/Code/work/barn/sub', '~/Elsewhere/not-covered'],
    },
    'local-only': {
      group: 'Home',
      tags: ['my-tools'],
      local: { command: 'SENTINEL_CMD', args: ['SENTINEL_ARG'], env: { K: 'SENTINEL_ENV' } },
      login: { kind: 'none' },
      on: [],
    },
    odd: {
      remote: { url: 'https://x.example.test' },
      login: { kind: 'none' },
      on: { 'claude-code': 'SENTINEL_OLD' },
    },
    'bad-list': {
      remote: { url: 'https://b.example.test' },
      login: { kind: 'none' },
      on: ['not-a-path', 'bad\nline'],
    },
  },
});

describe('the server-first catalog view', () => {
  it('groups servers by group (ungrouped last), expands placements, marks linked agent folders, and drops sentinels', () => {
    const servers = parsePlacements(catalog)!;
    const agentFolders = new Set(['/Users/me/Code/work/barn']);
    const groups = catalogGroups(HOME, servers, agentFolders);

    expect(groups).toEqual([
      {
        group: 'Home',
        rows: [
          {
            name: 'local-only',
            group: 'Home',
            tags: ['my-tools'],
            local: true,
            signIn: false,
            keyRefs: [],
            placement: { kind: 'off' },
          },
        ],
      },
      {
        group: 'Work',
        rows: [
          {
            name: 'everywhere',
            group: 'Work',
            tags: ['docs'],
            local: false,
            signIn: true,
            keyRefs: [],
            placement: {
              kind: 'everywhere',
              except: [{ path: '/Users/me/Code/work/excluded', display: '~/Code/work/excluded', label: 'excluded', linked: false }],
            },
          },
          {
            name: 'project',
            group: 'Work',
            tags: ['tickets'],
            local: false,
            signIn: false,
            keyRefs: [],
            placement: {
              kind: 'folders',
              folders: [
                { path: '/Users/me/Code/work/barn', display: '~/Code/work/barn', label: 'barn', linked: true },
                { path: '/Users/me/Code/tools/helper', display: '~/Code/tools/helper', label: 'helper', linked: false },
              ],
              except: [{ path: '/Users/me/Code/work/barn/sub', display: '~/Code/work/barn/sub', label: 'sub', linked: false }],
            },
          },
        ],
      },
      {
        group: null,
        rows: [
          { name: 'bad-list', group: null, tags: [], local: false, signIn: false, keyRefs: [], placement: { kind: 'unknown' } },
          { name: 'odd', group: null, tags: [], local: false, signIn: false, keyRefs: [], placement: { kind: 'unknown' } },
        ],
      },
    ]);

    expect(JSON.stringify(groups)).not.toMatch(/SENTINEL|example\.test|Approve in work/);
  });

  it('formats the home folder itself as ~', () => {
    const servers = parsePlacements(j({ version: 1, servers: { root: { on: ['~'] } } }))!;
    const groups = catalogGroups(HOME, servers);
    expect(groups[0].rows[0].placement).toEqual({
      kind: 'folders',
      folders: [{ path: HOME, display: '~', label: '~', linked: false }],
      except: [],
    });
  });

  it('keeps valid Keychain <service>/<item> pointers for key and env-keys logins and drops raw strings', () => {
    const servers = parsePlacements(
      j({
        version: 1,
        servers: {
          'remote-key': {
            remote: { url: 'https://r.example.test' },
            login: { kind: 'key', header: 'Authorization', format: 'Bearer {key}', secret: 'acme-kc/API_TOKEN' },
            on: 'everywhere',
          },
          'local-keys': {
            local: { command: 'node', args: ['s.js'] },
            login: {
              kind: 'env-keys',
              env: {
                SENTINEL_VAR_B: 'acme-kc/BETA_KEY',
                SENTINEL_VAR_A: 'acme-kc/ALPHA_KEY',
                DUP_VAR: 'acme-kc/ALPHA_KEY',
                BAD_VAR: 'SENTINEL_RAW_VALUE',
              },
            },
            on: 'everywhere',
          },
          'bad-key': {
            remote: { url: 'https://b.example.test' },
            login: { kind: 'key', secret: 'not a pointer/with spaces' },
            on: 'everywhere',
          },
        },
      }),
    )!;
    const groups = catalogGroups(HOME, servers);
    const byName = new Map(groups.flatMap((g) => g.rows).map((r) => [r.name, r]));
    expect(byName.get('remote-key')?.keyRefs).toEqual(['acme-kc/API_TOKEN']);
    expect(byName.get('local-keys')?.keyRefs).toEqual(['acme-kc/ALPHA_KEY', 'acme-kc/BETA_KEY']);
    expect(byName.get('bad-key')?.keyRefs).toEqual([]);
    expect(JSON.stringify(groups)).not.toMatch(/SENTINEL|Bearer/);
  });
});
