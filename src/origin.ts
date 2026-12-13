import { has, isObject } from './servers';

// Keep all launch data on the server. Only catalog matches from these tables
// reach the screen. A match describes configuration, never installed bytes.
const endpoints = new Map([
  ['mcp.linear.app', 'Linear'], ['mcp.brevo.com', 'Brevo'], ['mcp.atlassian.com', 'Atlassian'],
  ['mcp.sentry.dev', 'Sentry'], ['mcp.stripe.com', 'Stripe'], ['mcp.slack.com', 'Slack'],
  ['mcp.vercel.com', 'Vercel'], ['mcp.railway.com', 'Railway'], ['mcp.cloudflare.com', 'Cloudflare'],
  ['mcp.facebook.com', 'Meta'], ['api.tryjuice.ai', 'Juice'], ['api.githubcopilot.com', 'GitHub'],
  ['gmailmcp.googleapis.com', 'Google'], ['drivemcp.googleapis.com', 'Google'],
  ['docsmcp.googleapis.com', 'Google'], ['sheetsmcp.googleapis.com', 'Google'], ['calendarmcp.googleapis.com', 'Google'],
]);

const packages = new Map([
  ['@shopify/dev-mcp', 'Shopify'], ['chrome-devtools-mcp', 'Chrome DevTools'], ['@arizeai/phoenix-mcp', 'Arize AI'],
]);

export type Origin =
  | { kind: 'provider'; provider: string; host: string }
  | { kind: 'package'; provider: string; package: string; googleFile?: true }
  | { kind: 'script' };

function remoteOrigin(remote: unknown): Origin | undefined {
  if (!isObject(remote) || typeof remote.url !== 'string') return;
  try {
    const url = new URL(remote.url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
    const provider = endpoints.get(url.hostname);
    if (provider) return { kind: 'provider', provider, host: url.hostname };
  } catch {
    // An invalid endpoint has no recognizable provider.
  }
}

// An explicit index, registry or runtime override makes the package source
// ambiguous. We cannot inspect global settings or verify the installed code.
function overridesSource(env: unknown) {
  if (env === undefined) return false;
  return !isObject(env) || Object.keys(env).some(key => /^(?:uv_|pip|npm_|node_|python|yarn_|path$)/i.test(key));
}

export function catalogOrigin(entry: unknown): Origin | undefined {
  if (!isObject(entry)) return;
  if (!has(entry, 'local')) return remoteOrigin(entry.remote);
  if (!isObject(entry.local) || has(entry, 'remote')) return;
  const { command, args, env } = entry.local;
  if (!Array.isArray(args) || !args.every(value => typeof value === 'string')) return;
  if ((command === 'uvx' || command === 'pipx' || command === 'npx') &&
      (overridesSource(env) || (isObject(entry.login) && overridesSource(entry.login.env)))) return;
  const analytics = (command === 'uvx' && (
    (args.length === 1 && args[0] === 'analytics-mcp') ||
    (args.length === 3 && args[0] === '--from' && args[1] === 'analytics-mcp' && ['google-analytics-mcp', 'analytics-mcp'].includes(args[2]))
  )) || (command === 'pipx' && args.length === 2 && args[0] === 'run' && args[1] === 'analytics-mcp');
  if (analytics) {
    const file = isObject(env) && env.GOOGLE_APPLICATION_CREDENTIALS;
    const googleFile = typeof file === 'string' && /^(?:~?\/|\.\.?\/)\S.*\.json$/i.test(file);
    return { kind: 'package', provider: 'Google', package: 'analytics-mcp', ...(googleFile ? { googleFile: true } : {}) };
  }
  if (command === 'npx') {
    const spec = args[args[0] === '-y' || args[0] === '--yes' ? 1 : 0];
    const name = spec?.replace(/@(?:latest|\d+\.\d+\.\d+)$/, '');
    const provider = packages.get(name);
    if (provider) return { kind: 'package', provider, package: name };
  }
  if (command === 'node' || command === 'python3' || command === 'bun') {
    const script = args[command === 'node' && /^--disable-warning=[\w-]+$/.test(args[0]) ? 1 : 0];
    if (script && /^(?:~?\/|\.\.?\/)[^\r\n]+\.(?:[cm]?[jt]s|py)$/.test(script)) return { kind: 'script' };
  }
}
