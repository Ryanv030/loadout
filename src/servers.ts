export const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_TAGS = 12;
const TAG_CHARS = 40;
const GROUP_CHARS = 60;

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export const cleanText = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max && !CONTROL.test(v) ? v : null);

// `signInHint` is the catalog's own line for the person signing in (which
// account or browser space to approve in); it is there only when the entry has one.
export type CatalogServer = { name: string; group: string | null; tags: string[]; local: boolean; signIn: boolean; signInHint?: string };
const HINT_CHARS = 240;

// The catalog's servers by name, or null when the text is not a catalog this
// app knows. Each entry is read for its group, tags, whether it has a
// `local` key and whether its login is a browser sign-in (`login.kind` is
// `sign-in`, the one kind that can lapse), that login's `hint` when it is a
// sign-in, and nothing else.
export function parseCatalog(text: string): Map<string, CatalogServer> | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(data) || data.version !== 1 || !isObject(data.servers)) return null;
  const out = new Map<string, CatalogServer>();
  for (const name of Object.keys(data.servers)) {
    const entry = data.servers[name];
    if (!SERVER_NAME.test(name) || !isObject(entry)) continue;
    const tags = Array.isArray(entry.tags)
      ? entry.tags
          .map((t) => cleanText(t, TAG_CHARS))
          .filter((t): t is string => t !== null)
          .slice(0, MAX_TAGS)
      : [];
    const signIn = isObject(entry.login) && entry.login.kind === 'sign-in';
    const hint = signIn && isObject(entry.login) ? cleanText(entry.login.hint, HINT_CHARS) : null;
    out.set(name, { name, group: cleanText(entry.group, GROUP_CHARS), tags, local: has(entry, 'local'), signIn, ...(hint ? { signInHint: hint } : {}) });
  }
  return out;
}
