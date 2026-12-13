import { catalogOrigin, type Origin } from './origin';
import { tilde, type CatalogPaths } from './paths';
import { parseExcept, parsePlacement, type Placement } from './placement';
import { isObject, parseCatalog } from './servers';

export type CatalogEntry = {
  name: string;
  group: string | null;
  tags: string[];
  local: boolean;
  signIn: boolean;
  keyRefs: string[];
  onePassword?: boolean;
  origin?: Origin;
  on: Placement | null;
  except: string[] | null;
};

// Both of a server's lists, for `catalogFolders` and `listedPaths`.
export const ruleLists = (servers: Iterable<Pick<CatalogEntry, 'on' | 'except'>>) => [...servers].flatMap((s) => [s.on, s.except]);

export type OnReference = (server: string, vault: string, ref: string) => void;

const KEYCHAIN = /^(?:keychain:)?([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)$/;
const ONE_PASSWORD = /^op:\/\/([a-z0-9]{26})\/[a-z0-9]{26}\/(?:[A-Za-z0-9_-]{1,40}\/)?[A-Za-z0-9_-]{1,40}$/;

function credentialSources(login: unknown, name: string, collect?: OnReference) {
  let refs: unknown[] = [];
  if (isObject(login)) {
    if (login.kind === 'key') refs = [login.secret];
    if (login.kind === 'env-keys' && isObject(login.env)) refs = Object.values(login.env);
    if (login.kind === 'sign-in' && isObject(login.client)) refs = [login.client.id, login.client.secret];
  }
  const keyRefs = new Set<string>();
  let onePassword = false;
  for (const ref of refs) {
    if (typeof ref !== 'string') continue;
    const match = ref.match(ONE_PASSWORD);
    if (match) {
      onePassword = true;
      collect?.(name, match[1], ref);
    }
    const pointer = ref.match(KEYCHAIN)?.[1];
    if (pointer && pointer.length <= 120) keyRefs.add(pointer);
  }
  return { keyRefs: [...keyRefs].sort().slice(0, 8), ...(onePassword ? { onePassword: true } : {}) };
}

export function parsePlacements(text: string, collect?: OnReference): Map<string, CatalogEntry> | null {
  const base = parseCatalog(text);
  if (!base) return null;
  const servers = (JSON.parse(text) as { servers: Record<string, unknown> }).servers;
  const out = new Map<string, CatalogEntry>();
  for (const [name, s] of base) {
    const entry = servers[name];
    const origin = catalogOrigin(entry);
    out.set(name, {
      ...(origin ? { origin } : {}),
      ...s,
      ...credentialSources(isObject(entry) ? entry.login : null, name, collect),
      on: isObject(entry) ? parsePlacement(entry.on) : null,
      except: isObject(entry) ? parseExcept(entry.except) : null,
    });
  }
  return out;
}

export type CatalogRead = { status: 'ok'; servers: Map<string, CatalogEntry> } | { status: 'missing' } | { status: 'bad'; problem: string };

export async function readPlacements(io: { home: string; readFile(path: string): Promise<string> }, paths: CatalogPaths, collect?: OnReference): Promise<CatalogRead> {
  let text: string;
  try {
    text = await io.readFile(paths.catalog);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' };
    return { status: 'bad', problem: `Could not read ${tilde(io.home, paths.catalog)}` };
  }
  const servers = parsePlacements(text, collect);
  return servers ? { status: 'ok', servers } : { status: 'bad', problem: `${tilde(io.home, paths.catalog)} is not a valid MCP catalog` };
}
