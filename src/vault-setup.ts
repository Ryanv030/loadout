import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { cleanText, isObject } from './servers';
import { parseSettings, settingsText, vaultName, type Vault } from './sources';
import { oneAtATime, writeLock } from './writes';

const cliIdentifier = /^[A-Za-z0-9]{26}$/;

type Option = { key: string; label: string; allowed?: boolean };
export type Picker = { step: 'accounts' | 'vaults'; choices: Option[] };
type Pending = { expires: number } & ({ kind: 'account'; id: string } | { kind: 'vault'; vault: Vault; before: string | null });
type SetupIO = {
  list: (account?: string) => Promise<unknown>;
  read: () => Promise<string | null>;
  save: (before: string | null, vault: Vault) => Promise<boolean>;
  now: () => number;
};

export function vaultSetup(io: SetupIO) {
  const choices = new Map<string, Pending>();
  function offer(choice: Pending) {
    const key = randomUUID();
    choices.set(key, choice);
    const oldest = choices.keys().next().value;
    if (choices.size > 2000 && oldest) choices.delete(oldest);
    return key;
  }
  return async (body: Record<string, unknown>) => {
    const now = io.now();
    for (const [key, choice] of choices) if (choice.expires <= now) choices.delete(key);
    const expires = now + 5 * 60_000;
    const { action, key } = body;
    const invalid = () => Response.json({ error: 'Selection expired. Start again to see current choices.' }, { status: 409 });
    const json = (data: Picker | { saved: true }) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
    const fail = (error: string) => Response.json({ error }, { status: 400 });
    try {
      if (action === 'accounts' && Object.keys(body).length === 1) {
        const list = await io.list();
        if (!Array.isArray(list)) return fail('Could not list accounts. Check 1Password integration.');
        const accounts: Option[] = [];
        for (const entry of list) {
          if (!isObject(entry) || typeof entry.account_uuid !== 'string' || !cliIdentifier.test(entry.account_uuid)) continue;
          const email = cleanText(entry.email, 160);
          const site = cleanText(entry.url, 150);
          if (!email || !site) continue;
          accounts.push({ key: offer({ kind: 'account', id: entry.account_uuid, expires }), label: email + ' · ' + site });
        }
        if (new Set(accounts.map(choice => choice.label)).size !== accounts.length) return fail('Could not tell these accounts apart. Check your accounts in 1Password.');
        if (list.length && !accounts.length) return fail('1Password returned accounts, but Loadout couldn’t read their details. Check your CLI version.');
        if (!accounts.length) return fail('No accounts found. Sign in to the 1Password app and turn on CLI integration in Developer settings.');
        return json({ step: 'accounts', choices: accounts });
      }
      if (typeof key !== 'string' || Object.keys(body).length !== 2) return invalid();
      const selected = choices.get(key);
      if (!selected) return invalid();
      if (action === 'vaults' && selected.kind === 'account') {
        const before = await io.read();
        const { vaults } = parseSettings(before ?? '{}');
        const list = await io.list(selected.id);
        if (!Array.isArray(list)) return fail('Could not list vaults. Try again.');
        const options: Option[] = [];
        for (const entry of list) {
          if (!isObject(entry) || typeof entry.id !== 'string' || !cliIdentifier.test(entry.id)) continue;
          const name = vaultName(entry.name);
          if (!name) continue;
          const id = entry.id.toLowerCase();
          const allowed = vaults.has(id);
          const choice = allowed ? randomUUID() : offer({ kind: 'vault', vault: { name, id }, expires, before });
          options.push({ label: name, key: choice, allowed });
        }
        if (list.length && !options.length) return fail('1Password returned vaults, but Loadout couldn’t read their details.');
        if (!options.length) return fail('No vaults found. Create a dedicated vault in 1Password, then try again.');
        if (new Set(options.map(option => option.label)).size !== options.length) return fail('Two vaults share a name. Rename one in 1Password so you can tell them apart.');
        return json({ step: 'vaults', choices: options });
      }
      if (action === 'allow' && selected.kind === 'vault') {
        choices.delete(key);
        const saved = await io.save(selected.before, selected.vault);
        if (!saved) return fail('Settings changed. Nothing was saved. Reload Loadout and try again.');
        return json({ saved: true });
      }
      return invalid();
    } catch {
      return fail(action === 'allow'
        ? 'Could not save the vault. Check that catalog settings are writable and try again.'
        : 'Could not reach 1Password. Check that 1Password CLI is installed, enable app integration and try again.');
    }
  };
}

export const readSettings = (file: string) => settingsText(path => readFile(path, 'utf8'), file);

export function allowVault(file: string, before: string | null, vault: Vault) {
  return oneAtATime(file, async () => {
    const { data, vaults } = parseSettings(before ?? '{}');
    if (vaults.has(vault.id)) return false;
    const allowedVaults = [...(Array.isArray(data.allowedVaults) ? data.allowedVaults : []), vault];
    const text = JSON.stringify({ ...data, allowedVaults }, null, 2) + '\n';
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const unlock = await writeLock(file);
    try {
      const tmp = file + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, text, { flag: 'wx', mode: 0o600 });
      try {
        const existing = await lstat(file).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if ((existing && !existing.isFile()) || await readSettings(file) !== before) return false;
        await rename(tmp, file);
        return true;
      } finally {
        await unlink(tmp).catch(() => {});
      }
    } finally {
      await unlock();
    }
  });
}
