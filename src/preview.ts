import type { CatalogServerItem } from './catalog';
import { catalogOrigin } from './origin';
import { isObject } from './servers';
import type { ServerListProps } from './server-list';
import type { SignInStates } from './sign-ins';

export type Workspace = ServerListProps & { label: string; skipped?: number };
export const idle: SignInStates = { at: null, states: [], probing: false, signingIn: [], hints: {}, lastTry: {} };

// A client configuration is untrusted. Never convert it to a live catalog.
// Project safe metadata only. The Mac app runs this in its main process.
export function inspectClient(text: string): Workspace {
  const file: unknown = JSON.parse(text);
  const entries = isObject(file) && (file.mcpServers ?? file.servers);
  if (!isObject(entries)) throw Error('Unsupported format');
  const rows: CatalogServerItem[] = [];
  let skipped = 0;
  for (const [name, value] of Object.entries(entries)) {
    const local = isObject(value) && typeof value.command === 'string' && !!value.command.trim();
    const url = isObject(value) && (value.url ?? value.serverUrl);
    const remote = typeof url === 'string' && /^https?:\/\//i.test(url);
    if (!isObject(value) || !/^[a-z0-9][a-z0-9 ._-]{0,79}$/i.test(name) ||
        local === remote || (remote && !URL.canParse(url)) || (local && url !== undefined)) {
      skipped++;
      continue;
    }
    const origin = catalogOrigin(local ? { local: value } : { remote: { url } });
    const fields = ['env', 'headers'].filter(key => isObject(value[key]) && Object.keys(value[key]).length > 0);
    rows.push({
      name, group: null, local, origin, signIn: false, keyRefs: [], placement: { kind: 'client' },
      tags: fields.map(key => key === 'env' ? 'Environment variables' : 'Request headers'),
    });
  }
  if (!rows.length) throw Error('No supported entries');
  return { label: 'Client file', skipped, readOnly: true, initialSignIns: idle, sources: { vaults: [], unavailable: false },
    catalog: { status: 'ok', groups: [{ group: null, rows }] } };
}

export function exampleWorkspace(): Workspace {
  const remote = (host: string) => ({ url: 'https://' + host + '/mcp' });
  const sample = inspectClient(JSON.stringify({ mcpServers: {
    analytics: { command: 'uvx', args: ['analytics-mcp'] },
    'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp'] },
    docs: remote('docsmcp.googleapis.com'), drive: remote('drivemcp.googleapis.com'),
    issues: remote('mcp.linear.app'), 'issues-personal': remote('mcp.linear.app'),
    deploy: remote('mcp.vercel.com'), alerts: remote('mcp.sentry.dev'), chat: remote('mcp.slack.com'),
    'local-notes': { command: 'node', args: ['./notes.js'] },
    shop: { command: 'npx', args: ['@shopify/dev-mcp'] },
  } }));
  return { ...sample, label: 'Sample workspace' };
}
