import type { CatalogServerItem } from './catalog';

type Service = { title: string; purpose: string };

const catalog = new Map<string, Service>([
  ['loadout-clock', { title: 'Loadout Clock', purpose: 'Get the current time in UTC. Try the current_time tool from your agent.' }],
  ['analytics-mcp', { title: 'Google Analytics', purpose: 'Run reports on site traffic, events and conversions.' }],
  ['phoenix', { title: 'Phoenix', purpose: 'Explore AI traces and experiments in Arize Phoenix.' }],
  ['juice', { title: 'Juice', purpose: 'Connect to Juice through its hosted MCP server.' }],
  ['github', { title: 'GitHub', purpose: 'Work with repositories, issues and pull requests.' }],
  ['linear', { title: 'Linear', purpose: 'Track issues, projects and milestones in Linear.' }],
  ['railway', { title: 'Railway', purpose: 'Inspect Railway projects, services and deployments.' }],
  ['vercel', { title: 'Vercel', purpose: 'Work with Vercel projects, deployments and domains.' }],
  ['atlassian', { title: 'Atlassian', purpose: 'Work with Jira issues and Confluence pages.' }],
  ['chrome-devtools', { title: 'Chrome DevTools', purpose: 'Inspect web pages and debug browser behavior in Chrome.' }],
  ['cloudflare', { title: 'Cloudflare', purpose: 'Work with Cloudflare infrastructure and services.' }],
  ['meta-ads', { title: 'Meta Ads', purpose: 'Work with Meta advertising accounts and campaigns.' }],
  ['sentry', { title: 'Sentry', purpose: 'Investigate application errors and events in Sentry.' }],
  ['slack', { title: 'Slack', purpose: 'Work with conversations and messages in Slack.' }],
  ['stripe', { title: 'Stripe', purpose: 'Work with customers, payments and subscriptions in Stripe.' }],
  ['shopify-admin', { title: 'Shopify Admin', purpose: 'Work with store data through the Shopify Admin API.' }],
  ['shopify-dev-mcp', { title: 'Shopify Dev', purpose: 'Look up Shopify APIs and developer documentation.' }],
]);

const google = new Map<string, Service>([
  ['docs', { title: 'Google Docs', purpose: 'Read and edit documents in Google Docs.' }],
  ['drive', { title: 'Google Drive', purpose: 'Find files and folders in Google Drive.' }],
  ['sheets', { title: 'Google Sheets', purpose: 'Work with spreadsheet data in Google Sheets.' }],
  ['gmail', { title: 'Gmail', purpose: 'Work with email and conversations in Gmail.' }],
  ['calendar', { title: 'Google Calendar', purpose: 'Check availability and work with calendar events.' }],
]);

const brevo = new Map([
  ['attributes', 'Contact attributes'], ['contacts', 'Contacts'], ['email_campaign_management', 'Email campaigns'],
  ['lists', 'Contact lists'], ['segments', 'Audience segments'], ['templates', 'Email templates'],
  ['transac_templates', 'Transactional email templates'],
]);

const byPackage = new Map([
  ['@arizeai/phoenix-mcp', 'phoenix'], ['chrome-devtools-mcp', 'chrome-devtools'],
  ['@shopify/dev-mcp', 'shopify-dev-mcp'], ['analytics-mcp', 'analytics-mcp'],
]);

export function serviceInfo(row: CatalogServerItem): Service | undefined {
  const origin = row.origin;
  if (origin?.kind === 'package') return catalog.get(byPackage.get(origin.package) ?? '');
  if (origin?.kind === 'provider') {
    if (origin.provider === 'Google') return google.get(origin.host.split('mcp.')[0]);
    if (origin.provider !== 'Brevo') return catalog.get(origin.provider === 'Meta' ? 'meta-ads' : origin.provider.toLowerCase());
  }
  if (origin?.kind === 'script' && row.placement.kind !== 'client') {
    if (row.name === 'loadout-clock' || row.name === 'shopify-admin') return catalog.get(row.name);
    return undefined;
  }
  if (origin?.kind === 'provider' || row.group?.toLowerCase() === 'brevo') {
    const title = brevo.get(row.name.replace(/^brevo_/, ''));
    if (title) return { title, purpose: 'Work with ' + title.toLowerCase() + ' in Brevo.' };
  }
  return undefined;
}

export function originLabel({ origin, local }: CatalogServerItem) {
  if (origin?.kind === 'package') return origin.provider + ' package';
  if (origin?.kind === 'provider') return 'Hosted by ' + origin.provider;
  if (origin?.kind === 'script') return 'Local script';
  return local ? 'Unknown publisher' : 'Unknown host';
}

export function authentication(row: CatalogServerItem) {
  if (row.signIn) return 'Browser sign-in';
  if (row.onePassword || row.keyRefs.length) return row.local ? 'Access keys' : 'API key';
  if (row.origin?.kind === 'package' && row.origin.package === 'analytics-mcp') return row.origin.googleFile ? 'Google credentials file' : 'Google credentials';
  return 'Unspecified';
}

export function serviceName(row: CatalogServerItem) {
  return serviceInfo(row)?.title ?? row.name;
}
