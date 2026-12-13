import { describe, expect, it } from 'vitest';

import { catalogGroups } from './catalog';
import { parsePlacements } from './entries';
import { everything, serverRows, serviceStacks, type Selection } from './manager';
import { catalogOrigin } from './origin';
import { authentication } from './services';
import type { SignInStates } from './sign-ins';

const data: SignInStates = { at: null, states: [], signingIn: [], probing: false, hints: {}, lastTry: {} };
const analytics = { command: 'uvx', args: ['--from', 'analytics-mcp', 'google-analytics-mcp'] };
const shopify = { command: 'npx', args: ['-y', '@shopify/dev-mcp@latest'] };
const script = { command: 'node', args: ['--disable-warning=ExperimentalWarning', '~/SENTINEL/tool.ts'] };
const remote = { url: 'https://mcp.linear.app/SENTINEL?q=SENTINEL' };

function catalog(servers: Record<string, unknown>) {
  const groups = catalogGroups('/test', parsePlacements(JSON.stringify({ version: 1, servers }))!);
  const rows = (selection: Partial<Selection> = {}) => serverRows(groups, data, { ...everything, ...selection });
  return { groups, rows };
}

describe('configured origins', () => {
  it('recognizes exact providers and known packages, never exposing private paths or arguments', () => {
    const { groups, rows } = catalog({
      board: { remote },
      project: { local: script },
      site: { local: { ...analytics, env: { GOOGLE_APPLICATION_CREDENTIALS: '~/SENTINEL/key.json' } } },
      shop: { local: shopify },
      other: { remote: { url: 'https://SENTINEL.invalid/' } },
    });
    expect(JSON.stringify(groups)).not.toMatch(/SENTINEL|https:|disable-warning|GOOGLE_APPLICATION|uvx|npx/);
    const names = (selection: Partial<Selection>) => rows(selection).map(row => row.name);
    expect(names({ filter: 'provider' })).toEqual(['board']);
    expect(names({ filter: 'unknown' })).toEqual(['other']);
    expect(names({ filter: 'script' })).toEqual(['project']);
    expect(names({ filter: 'package' })).toEqual(['shop', 'site']);
    expect(names({ query: 'mcp.linear.app' })).toEqual(['board']);
    expect(names({ query: 'credentials file' })).toEqual(['site']);
    expect(names({ query: 'analytics-mcp' })).toEqual(['site']);
    expect(names({ filter: 'local', query: 'SENTINEL' })).toEqual([]);
  });

  it('does not treat an arbitrary argument, script, group or registry as a provider', () => {
    for (const local of [
      { command: 'runner', args: ['analytics-mcp'] }, { command: 'node', args: ['-e', '~/file.js'] },
      { command: 'npx', args: ['unknown', '@shopify/dev-mcp'] }, { command: 'npx', args: ['chrome-devtools-mcp@latest-other'] },
      { ...analytics, args: [...analytics.args, '--other'] }, { ...analytics, env: { UV_INDEX_URL: 'SENTINEL' } },
      { ...shopify, env: { npm_config_registry: 'SENTINEL' } }, { command: 'uvx', args: ['analytics-mcp', 1] },
    ]) expect(catalogOrigin({ local, group: 'Google' })).toBeUndefined();
    expect(catalogOrigin({ local: analytics, login: { kind: 'env-keys', env: { PIP_INDEX_URL: 'SENTINEL' } } })).toBeUndefined();
    expect(catalogOrigin({ local: analytics, remote })).toBeUndefined();
    for (const url of ['bad url', 'http://mcp.linear.app/', 'https://mcp.linear.app.example.org',
      'https://mcp.linear.app:9090', 'https://mcp.linear.app@example.org', 'https://user@mcp.linear.app/']) {
      expect(catalogOrigin({ remote: { url } })).toBeUndefined();
    }
  });

  it('distinguishes package defaults from a file and respects explicit login settings', () => {
    const { rows } = catalog({
      pip: { local: { command: 'pipx', args: ['run', 'analytics-mcp'] } },
      uv: { local: { command: 'uvx', args: ['analytics-mcp'] } },
      key: { local: analytics, login: { kind: 'env-keys', env: { GOOGLE_APPLICATION_CREDENTIALS: 'keychain:test/key' } } },
      assigned: { local: { ...analytics, env: { GOOGLE_APPLICATION_CREDENTIALS: '/test/key.json' } } },
    });
    expect(rows().map(authentication)).toEqual(['Google credentials file', 'Access keys', 'Google credentials', 'Google credentials']);
  });

  it('keeps a namesake script separate and disambiguates identical service titles', () => {
    const { groups, rows } = catalog({
      linear: { local: script }, team: { remote }, personal: { remote, group: 'Personal' },
    });
    const stacks = serviceStacks(groups, rows());
    expect(stacks.map(stack => stack.rows.length)).toEqual([1, 1, 1]);
    expect(stacks.map(stack => stack.title)).toEqual(expect.arrayContaining(['linear', 'Linear · team', 'Linear · personal']));
  });
});
