// macOS Keychain, through the system `security` tool. One item per server name.
// Values are base64 text. A write goes in on stdin, so the value never shows in the process list.
import { spawnSync } from 'node:child_process';

const SECURITY = '/usr/bin/security';
const SAFE = /^[A-Za-z0-9._:-]+$/;
const BASE64 = /^[A-Za-z0-9+/=]+$/;
const TOKEN = /^[A-Za-z0-9+/=:]+$/;

export function service(): string {
  const s = process.env.MCP_CATALOG_KC_SERVICE ?? 'mcp-catalog';
  if (!SAFE.test(s)) throw new Error('keychain: bad service name');
  return s;
}

export function kcRead(account: string): string | undefined {
  if (!SAFE.test(account)) throw new Error('keychain: bad account name');
  const r = spawnSync(SECURITY, ['find-generic-password', '-s', service(), '-a', account, '-w'], { encoding: 'utf8' });
  if (r.status !== 0) return undefined;
  const v = r.stdout.trim();
  return v === '' ? undefined : v;
}

export function kcWrite(account: string, value: string): void {
  if (!SAFE.test(account)) throw new Error('keychain: bad account name');
  if (!BASE64.test(value)) throw new Error('keychain: value must be base64 text');
  const line = `add-generic-password -U -s ${service()} -a ${account} -l ${service()}:${account} -w ${value}\n`;
  spawnSync(SECURITY, ['-i'], { input: line, encoding: 'utf8' });
  if (kcRead(account) !== value) throw new Error(`keychain: could not save the login for ${account}`);
}

export function kcDelete(account: string): void {
  if (!SAFE.test(account)) throw new Error('keychain: bad account name');
  spawnSync(SECURITY, ['delete-generic-password', '-s', service(), '-a', account], { encoding: 'utf8' });
}

// Whether a Keychain item exists, in any service. Asks for its attributes only, so the value is never read.
export function kcExists(serviceName: string, account: string): boolean {
  if (!SAFE.test(serviceName) || !SAFE.test(account)) return false;
  return spawnSync(SECURITY, ['find-generic-password', '-s', serviceName, '-a', account], { stdio: 'ignore' }).status === 0;
}

// One key from any Keychain service, exactly as stored. For the bridge and the launcher at the moment a
// server needs it. The value is handed straight on and is never logged, printed or kept on disk.
export function kcReadFrom(serviceName: string, account: string): string | undefined {
  if (!SAFE.test(serviceName) || !SAFE.test(account)) throw new Error('keychain: bad service or item name');
  const r = spawnSync(SECURITY, ['find-generic-password', '-s', serviceName, '-a', account, '-w'], { encoding: 'utf8' });
  if (r.status !== 0) return undefined;
  const v = r.stdout.replace(/\n$/, '');
  return v === '' ? undefined : v;
}

// Writes one token-safe value (base64 or a chunk header, never whitespace) to any Keychain service.
// Goes in on stdin so the value never shows in the process list. Returns true when it reads back the same.
export function kcWriteTo(serviceName: string, account: string, value: string): boolean {
  if (!SAFE.test(serviceName) || !SAFE.test(account)) throw new Error('keychain: bad service or item name');
  if (!TOKEN.test(value)) throw new Error('keychain: value must be token-safe text');
  const line = `add-generic-password -U -s ${serviceName} -a ${account} -l ${serviceName}:${account} -w ${value}\n`;
  spawnSync(SECURITY, ['-i'], { input: line, encoding: 'utf8' });
  return kcReadFrom(serviceName, account) === value;
}

export function kcDeleteFrom(serviceName: string, account: string): void {
  if (!SAFE.test(serviceName) || !SAFE.test(account)) throw new Error('keychain: bad service or item name');
  spawnSync(SECURITY, ['delete-generic-password', '-s', serviceName, '-a', account], { encoding: 'utf8' });
}
