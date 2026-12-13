// The remote side of one connection: how to reach a catalog server and how it logs in.
// A sign-in server uses the saved browser login (provider.ts). A key server gets one header, filled from
// a Keychain item at the moment of each request. The key is sent to the catalog's own address only.
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ServerEntry } from './catalog.ts';
import { cacheService, readLocation } from './keys.ts';
import { KeychainProvider, NeedsLogin } from './provider.ts';

export class KeyMissing extends Error {
  constructor(name: string, service: string, item: string) {
    super(`the key for ${name} is missing from the Keychain (${service}/${item})${service === cacheService() ? '. Run: mcp-catalog keys refresh' : ''}`);
    this.name = 'KeyMissing';
  }
}

// One server's key, read from the Keychain when first needed and again only when the server turns it down
// (a key that was rotated while a connection was open).
export class KeySource {
  private value?: string;
  readonly name: string;
  readonly key: NonNullable<ServerEntry['key']>;
  constructor(name: string, key: NonNullable<ServerEntry['key']>) {
    this.name = name;
    this.key = key;
  }
  read(again = false): string {
    if (this.value === undefined || again) {
      const v = readLocation(this.key);
      if (v === undefined) throw new KeyMissing(this.name, this.key.service, this.key.item);
      // A header cannot carry these. Refuse instead of guessing.
      if (/[\u0000-\u001f\u007f]/.test(v)) throw new Error(`the key for ${this.name} has characters a header cannot carry`);
      this.value = v;
    }
    return this.value;
  }
  header(again = false): string {
    return this.key.format.replace('{key}', this.read(again));
  }
}

export type Upstream = {
  transport: Transport & { terminateSession?: () => Promise<void>; setProtocolVersion?: (v: string) => void };
  // Called before every message: makes sure the login is usable, or throws a message a person can act on.
  ready: () => Promise<void>;
  // Called when the server turned a message down as not signed in. True means "try once more".
  rejected: () => boolean;
};

export type Shared = { provider?: KeychainProvider; key?: KeySource };

// What a long-running process keeps per server, so every connection shares one login.
export function sharedFor(name: string, server: ServerEntry, callbackPort: number, log: (line: string) => void): Shared {
  if (server.login === 'sign-in') {
    const provider = new KeychainProvider(name, server, 'bridge', callbackPort);
    provider.log = log;
    return { provider };
  }
  if (server.login === 'key') return { key: new KeySource(name, server.key!) };
  return {};
}

export function upstream(name: string, server: ServerEntry, shared: Shared): Upstream {
  const url = new URL(server.url);
  const make = (opts: Record<string, unknown>) => (server.transport === 'sse' ? new SSEClientTransport(url, opts) : new StreamableHTTPClientTransport(url, opts));

  if (shared.provider) {
    const provider = shared.provider;
    return {
      transport: make({ authProvider: provider }),
      ready: () => provider.ensureFresh(),
      rejected: () => {
        provider.dropCache();
        return true;
      },
    };
  }

  if (shared.key) {
    const key = shared.key;
    const send = (target: string | URL, init: RequestInit | undefined, again: boolean) => {
      const to = new URL(String(target));
      if (to.origin !== url.origin) throw new Error(`refusing to send the key for ${name} to ${to.host}: it is not the catalog's address`);
      const headers = new Headers(init?.headers);
      headers.set(key.key.header, key.header(again));
      // A redirect could carry the key to another host, so none is followed.
      return fetch(to, { ...init, headers, redirect: 'error' });
    };
    return {
      transport: make({
        fetch: async (target: string | URL, init?: RequestInit) => {
          const first = await send(target, init, false);
          if (first.status !== 401) return first;
          // Turned down: the key may have been rotated since this process read it. Read it again, once.
          const before = key.read();
          if (key.read(true) === before) return first;
          await first.body?.cancel().catch(() => {});
          return send(target, init, false);
        },
      }),
      ready: async () => {
        key.read();
      },
      rejected: () => false,
    };
  }

  return { transport: make({}), ready: async () => {}, rejected: () => false };
}

export const CONNECT_ATTEMPT_TIMEOUT_MS = 5_000;

// Node's Happy Eyeballs default is 250 ms per address, which aborts IPv4 handshakes on high-latency
// links (such as a tethered cellular connection) before they can finish. Raise the floor, keeping
// any higher value the caller already set.
export function tuneNetwork(): void {
  if (getDefaultAutoSelectFamilyAttemptTimeout() < CONNECT_ATTEMPT_TIMEOUT_MS) {
    setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_TIMEOUT_MS);
  }
}

export function describeError(err: unknown): string {
  const msg = (err as Error)?.message ?? 'unknown error';
  const cause = (err as { cause?: unknown })?.cause;
  if (!cause || typeof cause !== 'object') return msg;
  const agg = cause as { code?: unknown; message?: unknown; errors?: unknown };
  const codes = Array.isArray(agg.errors)
    ? [...new Set(agg.errors.map((e) => (e as { code?: unknown })?.code).filter((c): c is string => typeof c === 'string' && c.length > 0))]
    : [];
  if (codes.length) return `${msg} (${codes.join(', ')})`;
  const detail = typeof agg.code === 'string' && agg.code ? agg.code : typeof agg.message === 'string' && agg.message ? agg.message : '';
  return detail && !msg.includes(detail) ? `${msg} (${detail})` : msg;
}

export const publicMessage = (name: string, err: unknown) => (err instanceof NeedsLogin || err instanceof KeyMissing ? err.message : `mcp-catalog could not reach ${name}: ${describeError(err)}`);
