import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { catalogWithSources, parseSettings } from './sources';
import { desktopEnvironment } from './vault-route';
import { allowVault, vaultSetup, type Picker } from './vault-setup';

const home = '/test';
const paths = { catalog: '/test/catalog.json', threads: '/test/threads' };
const account = 'a'.repeat(26);
const first = { id: 'b'.repeat(26), name: 'Studio' };
const second = { id: 'c'.repeat(26), name: 'Local' };
const other = { id: 'd'.repeat(26), name: 'Empty' };
const ref = (vault: string) => 'op://' + vault + '/' + 'e'.repeat(26) + '/SENTINEL';
const catalog = JSON.stringify({ version: 1, servers: {
  chat: { login: { kind: 'sign-in', client: { id: ref(first.id), secret: ref(first.id) + '/field' } } },
  dev: { login: { kind: 'env-keys', env: { TEST: ref(first.id), OTHER: ref(second.id) } } },
  tasks: { login: { kind: 'key', secret: ref(first.id) } },
} });

afterEach(() => vi.unstubAllEnvs());

describe('source inventory', () => {
  it('counts distinct fields, multiple sources per server, empty and unlisted vaults without passing IDs to the browser', async () => {
    const readFile = async (path: string) => path === paths.catalog ? catalog : JSON.stringify({ allowedVaults: [first, other] });
    const view = await catalogWithSources({ home, readFile }, paths);
    expect(view.sources.vaults).toEqual([
      { label: 'Studio', allowed: true, servers: ['chat', 'dev', 'tasks'], fields: 2 },
      { label: 'Empty', allowed: true, servers: [], fields: 0 },
      { label: 'Unlisted vault 3', allowed: false, servers: ['dev'], fields: 1 },
    ]);
    expect(JSON.stringify(view.sources)).not.toMatch(/op:|SENTINEL|[a-z0-9]{26}/);
  });
  it('keeps the catalog usable when settings are broken and suppresses names that are really IDs', async () => {
    const readFile = async (path: string) => path === paths.catalog ? catalog : 'invalid';
    const view = await catalogWithSources({ home, readFile }, paths);
    expect(view.catalog.status).toBe('ok');
    expect(view.sources.unavailable).toBe(true);
    expect(parseSettings(JSON.stringify({ allowedVaults: [{ id: first.id, name: first.id }] })).vaults.get(first.id)).toBe('Unnamed vault');
  });
});

function harness() {
  let now = 1;
  const before = JSON.stringify({ allowedVaults: [second] });
  const list = vi.fn(async (id?: string): Promise<unknown> => id === account ? [first, second] : [
    { account_uuid: account, url: 'example.test', email: 'me@example.test', value: 'SENTINEL' },
  ]);
  const save = vi.fn(async () => true);
  const post = vaultSetup({ list, read: async () => before, save, now: () => now });
  async function select() {
    const accounts: Picker = await (await post({ action: 'accounts' })).json();
    const vaults: Picker = await (await post({ action: 'vaults', key: accounts.choices[0].key })).json();
    return { accounts, vaults };
  }
  return { select, post, list, save, before, expire: () => { now += 300001; } };
}

describe('desktop vault setup', () => {
  it('never accepts arbitrary IDs or saves until the listed choice is approved once', async () => {
    const { select, post, list, save, before } = harness();
    expect(list).not.toHaveBeenCalled();
    expect((await post({ action: 'allow', key: account })).status).toBe(409);
    expect((await post({ action: 'accounts', extra: true })).status).toBe(409);
    const { accounts, vaults } = await select();
    expect(list.mock.calls).toEqual([[], [account]]);
    expect(JSON.stringify([accounts, vaults])).not.toMatch(/SENTINEL|[a-z0-9]{26}/);
    expect(vaults.choices[1].allowed).toBe(true);
    expect((await post({ action: 'allow', key: vaults.choices[1].key })).status).toBe(409);
    expect(save).not.toHaveBeenCalled();
    const choice = { action: 'allow', key: vaults.choices[0].key };
    expect((await post(choice)).status).toBe(200);
    expect((await post(choice)).status).toBe(409);
    expect(save).toHaveBeenCalledExactlyOnceWith(before, first);
  });
  it('passes the CLI account ID unchanged and uses lowercase vault IDs for the catalog', async () => {
    const { select, list, save, before, post } = harness();
    const upper = account.toUpperCase();
    list.mockResolvedValueOnce([
      { account_uuid: upper, email: 'studio@example.test', url: 'team.example.test' },
      { account_uuid: 'x'.repeat(26), email: 'me@example.test', url: 'home.example.test' },
    ]).mockResolvedValueOnce([first, second].map(vault => ({ ...vault, id: vault.id.toUpperCase() })));
    const { accounts, vaults } = await select();
    expect(accounts.choices).toHaveLength(2);
    expect(list).toHaveBeenLastCalledWith(upper);
    expect(JSON.stringify([accounts, vaults])).not.toMatch(/[A-Za-z0-9]{26}/);
    expect(vaults.choices[1].allowed).toBe(true);
    expect((await post({ action: 'allow', key: vaults.choices[0].key })).ok).toBe(true);
    expect(save).toHaveBeenCalledExactlyOnceWith(before, first);
  });

  it('distinguishes an empty response from unrecognized account metadata', async () => {
    const { post, list } = harness();
    list.mockResolvedValueOnce([]).mockResolvedValueOnce([{ account_uuid: 'SENTINEL' }]);
    expect(await (await post({ action: 'accounts' })).text()).toContain('No accounts found');
    const problem = await (await post({ action: 'accounts' })).text();
    expect(problem).toContain('returned accounts');
    expect(problem).not.toMatch(/SENTINEL|sign in/i);
  });

  it('expires pending choices and hides raw errors', async () => {
    const { select, post, save, list, expire } = harness();
    const { vaults } = await select();
    expire();
    expect((await post({ action: 'allow', key: vaults.choices[0].key })).status).toBe(409);
    list.mockRejectedValueOnce(Error('SENTINEL'));
    expect(await (await post({ action: 'accounts' })).text()).not.toContain('SENTINEL');
    expect(save).not.toHaveBeenCalled();
  });
  it('writes only selected metadata, preserves unrelated settings, and refuses stale state, links and duplicates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loadout-vaults-'));
    const file = join(dir, 'settings.json');
    try {
      expect(await allowVault(file, null, first)).toBe(true);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      const initial = await readFile(file, 'utf8');
      expect(await allowVault(file, initial, first)).toBe(false);
      const changed = JSON.stringify({ keep: 'test', allowedVaults: [first] });
      await writeFile(file, changed);
      expect(await allowVault(file, initial, second)).toBe(false);
      const link = file + '.link';
      await symlink(file, link);
      expect(await allowVault(link, changed, second)).toBe(false);
      expect(await allowVault(file, changed, second)).toBe(true);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ keep: 'test', allowedVaults: [first, second] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('uses a dedicated child environment with no inherited 1Password identity', () => {
    vi.stubEnv('OP_ACCOUNT', 'SENTINEL');
    expect(Object.keys(desktopEnvironment(home)).sort()).toEqual(['HOME', 'LANG', 'NODE_ENV', 'PATH']);
  });
});
