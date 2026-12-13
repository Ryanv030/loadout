type IconSource = string | { src: string };

import type { CatalogServerItem } from './catalog';
import analytics from './marks/analytics.svg';
import atlassian from './marks/atlassian.png';
import brevo from './marks/brevo.png';
import calendar from './marks/calendar.svg';
import chrome from './marks/chrome.png';
import cloudflare from './marks/cloudflare.png';
import docs from './marks/docs.svg';
import drive from './marks/drive.svg';
import github from './marks/github.svg';
import gmail from './marks/gmail.svg';
import juice from './marks/juice.svg';
import linear from './marks/linear.svg';
import meta from './marks/meta.svg';
import onepassword from './marks/onepassword.svg';
import phoenix from './marks/phoenix.png';
import railway from './marks/railway.png';
import sentry from './marks/sentry.png';
import sheets from './marks/sheets.svg';
import shopify from './marks/shopify.png';
import slack from './marks/slack.png';
import stripe from './marks/stripe.svg';
import vercel from './marks/vercel.png';

// Only the recognized origin can identify a product. A name, folder, tag or
// group can be arbitrary. These static imports work offline in either host.
const marks = new Map<string, IconSource>([
  ['mcp.atlassian.com', atlassian],
  ['mcp.brevo.com', brevo],
  ['mcp.linear.app', linear],
  ['mcp.sentry.dev', sentry],
  ['mcp.stripe.com', stripe],
  ['mcp.slack.com', slack],
  ['mcp.vercel.com', vercel],
  ['mcp.railway.com', railway],
  ['mcp.cloudflare.com', cloudflare],
  ['mcp.facebook.com', meta],
  ['api.tryjuice.ai', juice],
  ['api.githubcopilot.com', github],
  ['gmailmcp.googleapis.com', gmail],
  ['drivemcp.googleapis.com', drive],
  ['docsmcp.googleapis.com', docs],
  ['sheetsmcp.googleapis.com', sheets],
  ['calendarmcp.googleapis.com', calendar],
  ['@shopify/dev-mcp', shopify],
  ['chrome-devtools-mcp', chrome],
  ['@arizeai/phoenix-mcp', phoenix],
  ['analytics-mcp', analytics],
]);

function match({ origin }: CatalogServerItem) {
  if (origin?.kind === 'provider') return marks.get(origin.host);
  if (origin?.kind === 'package') return marks.get(origin.package);
}

export function sharedMark(rows: CatalogServerItem[]) {
  const first = match(rows[0]);
  return first && rows.every(row => match(row) === first) ? first : undefined;
}

export function ProductMark({ src }: { src: IconSource }) {
  return <span className="lo-icon lo-mark" aria-hidden>
    {/* Local icons are already sized and shared with the offline Mac build. */}
    <img src={typeof src === 'string' ? src : src.src} width={40} height={40} alt="" />
  </span>;
}

export function OnePasswordMark() {
  return <ProductMark src={onepassword} />;
}
