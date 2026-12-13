// The sign-in provider the official MCP kit asks for, backed by the Keychain.
// Two modes. "login": a person is present, so it may open the browser.
// "bridge": an agent started us, so it never opens a browser. It uses and refreshes the saved login only.
import { randomBytes } from 'node:crypto';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { ServerEntry } from './catalog.ts';
import { openSignIn } from './browser.ts';
import { kcReadFrom } from './keychain.ts';
import { cacheService, readLocation } from './keys.ts';
import { readRecord, writeRecord, deleteRecord, readDiscovery, writeDiscovery, withLock, stampOf } from './store.ts';
import type { LoginRecord, StoredTokens } from './store.ts';

export class NeedsLogin extends Error {
  constructor(name: string) {
    super(`not signed in to ${name}. Run: mcp-catalog login ${name}`);
    this.name = 'NeedsLogin';
  }
}

const EARLY_MS = 120_000; // refresh when less than two minutes are left

const trimSlash = (u: string) => u.replace(/\/+$/, '');

// Whether a resource indicator covers the server's address: the same origin, and a path the address
// starts with (as the kit itself allows).
function covers(resource: string, url: string): boolean {
  try {
    const r = new URL(resource);
    const u = new URL(url);
    if (r.origin !== u.origin) return false;
    const rp = trimSlash(r.pathname);
    const up = trimSlash(u.pathname);
    return rp === '' || up === rp || up.startsWith(`${rp}/`);
  } catch {
    return false;
  }
}

// Saved sign-in details (where to sign in and where to renew) are used only while they still fit the
// server: they were found for its address, their resource covers that address, and the sign-in server
// they name is one the resource lists. Details that no longer fit, after a server moves or changes
// sign-in server, are found again as they were the first time. Without this, a cache from an old
// address could send every renewal to the old sign-in server, which turned the renewal down.
export function discoveryFor(url: string, saved: unknown): Record<string, unknown> | undefined {
  if (!saved || typeof saved !== 'object') return undefined;
  const wrapped = 'url' in saved && 'state' in saved;
  if (wrapped && (saved as { url: unknown }).url !== url) return undefined;
  const state = (wrapped ? (saved as { state: unknown }).state : saved) as Record<string, unknown> | null;
  if (!state || typeof state !== 'object') return undefined;
  const rm = state.resourceMetadata as { resource?: unknown; authorization_servers?: unknown } | undefined;
  if (rm && typeof rm.resource === 'string' && !covers(rm.resource, url)) return undefined;
  const listed = Array.isArray(rm?.authorization_servers) ? (rm.authorization_servers as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  if (listed.length > 0 && !listed.map(trimSlash).includes(trimSlash(String(state.authorizationServerUrl ?? '')))) return undefined;
  return state;
}

// One line saying why a renewal was turned down: the status and the OAuth error fields only, never
// the body as a whole, so nothing secret reaches the log.
export async function refusalLine(res: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await res.clone().json()) as { error?: unknown; error_description?: unknown };
    const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) : '');
    detail = [clean(body.error), clean(body.error_description)].filter(Boolean).join(': ');
  } catch {
    // not JSON: the status says enough
  }
  return `renewal turned down by ${new URL(res.url || 'http://unknown').host}: HTTP ${res.status}${detail ? ` ${detail}` : ''}`;
}

// The app a sign-in uses when the catalog names one made ahead of time: its id and secret, read from the
// Keychain when the kit asks for them and handed straight to it. Never logged, never saved with the login.
export function presetClient(server: ServerEntry, read: (service: string, item: string) => string | undefined = kcReadFrom): { client_id: string; client_secret: string } | undefined {
  const c = server.signInClient;
  if (!c) return undefined;
  const id = readLocation(c.id, read);
  const secret = readLocation(c.secret, read);
  const missing = [id === undefined && `${c.id.service}/${c.id.item}`, secret === undefined && `${c.secret.service}/${c.secret.item}`].filter(Boolean);
  if (missing.length) throw new Error(`the sign-in app is missing from the Keychain: ${missing.join(', ')}${missing.some((m) => String(m).startsWith(cacheService() + '/')) ? ' (run: mcp-catalog keys refresh)' : ''}`);
  return { client_id: id!, client_secret: secret! };
}

// The sign-in page's address with the catalog's extra fields (authParams) set on it.
export function withSignInParams(url: URL, params: Record<string, string> | undefined): URL {
  const out = new URL(url);
  for (const [k, v] of Object.entries(params ?? {})) out.searchParams.set(k, v);
  return out;
}

export class KeychainProvider implements OAuthClientProvider {
  private cache?: { stamp: string; rec: LoginRecord | undefined };
  private verifier?: string;
  private lockHeld = false;
  private refreshing?: Promise<void>;
  private rejectedRefresh?: string;
  readonly expectedState = randomBytes(16).toString('hex');
  log: (line: string) => void = () => {};

  readonly name: string;
  readonly server: ServerEntry;
  readonly mode: 'login' | 'bridge';
  readonly callbackPort: number;
  // Where the login is kept. A new sign-in goes to a side slot first and moves to the real one once checked.
  readonly slot: string;

  constructor(name: string, server: ServerEntry, mode: 'login' | 'bridge', callbackPort: number, slot: string = name) {
    this.name = name;
    this.server = server;
    this.mode = mode;
    this.callbackPort = callbackPort;
    this.slot = slot;
  }

  get redirectUrl(): string {
    return `http://127.0.0.1:${this.callbackPort}/callback`;
  }

  get clientMetadata() {
    return {
      client_name: this.server.signInClientName ?? 'mcp-catalog (local bridge)',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.server.signInScope ? { scope: this.server.signInScope } : {}),
    };
  }

  state(): string {
    return this.expectedState;
  }

  private read(): LoginRecord | undefined {
    // The stamp changes on every save, by this process or another, so the Keychain is read only then.
    const stamp = stampOf(this.slot);
    if (this.cache && this.cache.stamp === stamp) return this.cache.rec;
    const rec = readRecord(this.slot);
    this.cache = { stamp, rec };
    return rec;
  }

  dropCache(): void {
    this.cache = undefined;
  }

  private async change(fn: (rec: LoginRecord) => void): Promise<void> {
    const run = () => {
      const rec = readRecord(this.slot) ?? { v: 1 as const };
      fn(rec);
      rec.savedAt = Date.now();
      writeRecord(this.slot, rec);
      this.dropCache();
    };
    if (this.lockHeld) run();
    else await withLock(this.slot, run);
  }

  // Swapped in tests, so no check reads the real Keychain.
  readKey: (service: string, item: string) => string | undefined = kcReadFrom;

  clientInformation() {
    if (this.server.signInClient) return presetClient(this.server, this.readKey) as never;
    return this.read()?.client as never;
  }

  async saveClientInformation(info: unknown): Promise<void> {
    // An app made ahead of time is not registered, so there is nothing to keep.
    if (this.server.signInClient) return;
    await this.change((rec) => {
      rec.client = info as Record<string, unknown>;
    });
  }

  tokens() {
    const t = this.read()?.tokens;
    // A refresh token the server has just turned down is not offered again.
    if (t?.refresh_token && t.refresh_token === this.rejectedRefresh) return undefined;
    return t as never;
  }

  async saveTokens(tokens: StoredTokens): Promise<void> {
    await this.change((rec) => {
      rec.tokens = { ...tokens, refresh_token: tokens.refresh_token ?? rec.tokens?.refresh_token };
      const seconds = Number(tokens.expires_in);
      rec.expiresAt = Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : undefined;
    });
    this.rejectedRefresh = undefined;
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (this.mode !== 'login') throw new NeedsLogin(this.name);
    await openSignIn(withSignInParams(url, this.server.signInParams).toString(), this.server.signInProfile, this.log);
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error('no sign-in is in progress');
    return this.verifier;
  }

  saveDiscoveryState(state: unknown): void {
    writeDiscovery(this.slot, state ? { url: this.server.url, state } : null);
  }

  discoveryState() {
    return discoveryFor(this.server.url, readDiscovery(this.slot)) as never;
  }

  // The kit calls this when the server turns a login down. In bridge mode nothing is erased:
  // another process may have saved a newer login a moment ago, and erasing would throw it away.
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'verifier') {
      this.verifier = undefined;
      return;
    }
    if (scope === 'discovery') {
      writeDiscovery(this.slot, null);
      return;
    }
    if (this.mode === 'bridge') {
      this.rejectedRefresh = readRecord(this.slot)?.tokens?.refresh_token;
      this.dropCache();
      return;
    }
    await this.change((rec) => {
      if (scope === 'all' || scope === 'client') rec.client = undefined;
      rec.tokens = undefined;
      rec.expiresAt = undefined;
    });
  }

  signedIn(): boolean {
    return Boolean(this.read()?.tokens?.access_token);
  }

  // Bridge mode: make sure the saved login has time left, refreshing it under the lock when it does not.
  // If another process refreshed first, its result is picked up and no second refresh is sent.
  async ensureFresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const rec = this.read();
    if (!rec?.tokens?.access_token) throw new NeedsLogin(this.name);
    if (!rec.expiresAt || rec.expiresAt - Date.now() > EARLY_MS || !rec.tokens.refresh_token) return;
    this.refreshing = withLock(this.slot, async () => {
      this.dropCache();
      const now = this.read();
      if (now?.expiresAt && now.expiresAt - Date.now() > EARLY_MS) {
        this.log('login was refreshed by another process, using it');
        return;
      }
      this.lockHeld = true;
      // The kit drops the reason a renewal fails, so the token request's answer is read here.
      const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const renewing = String(init?.body ?? '').includes('grant_type=refresh_token');
        try {
          const res = await fetch(input, init);
          if (renewing && !res.ok) this.log(await refusalLine(res));
          return res;
        } catch (e) {
          if (renewing) this.log(`renewal could not reach the sign-in server: ${(e as Error).message}`);
          throw e;
        }
      };
      try {
        const result = await auth(this, { serverUrl: this.server.url, scope: this.server.signInScope, fetchFn });
        if (result !== 'AUTHORIZED') throw new NeedsLogin(this.name);
        this.log('login refreshed');
      } catch (e) {
        // The saved sign-in details may be what is wrong, so the next try finds them again.
        writeDiscovery(this.slot, null);
        this.log('renewal failed; the sign-in details will be found again on the next try');
        throw e;
      } finally {
        this.lockHeld = false;
      }
    }).finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  async forget(): Promise<void> {
    await withLock(this.slot, () => deleteRecord(this.slot));
    this.dropCache();
  }
}
