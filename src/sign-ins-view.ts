import { authentication, originLabel, serviceInfo } from './services';
import type { CatalogServerGroup, CatalogServerItem } from './catalog';
import type { SignInState, SignInStates, SignInTry } from './sign-ins';

// What the MCP page says about sign-ins, how often it asks again, and how the
// server list filters. Pure, so the words, counts, filtering and timing are
// tested without a browser.

export const FAST_MS = 3_000;
export const SLOW_MS = 60_000;
// After a sign-in leaves, the page keeps asking every 3 seconds until a probe
// newer than that has answered, or for 30 seconds at most.
export const SETTLE_MS = 30_000;

// Per name the page started a sign-in for: null while the app still has it
// opening, then the time the page first saw it end.
export type Waits = Record<string, number | null>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function agoWords(instant: string | number, now: number = Date.now()): string {
  const minutes = Math.floor((now - (typeof instant === 'string' ? Date.parse(instant) : instant)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  return `${plural(Math.floor(hours / 24), 'day')} ago`;
}

export type SignInView = {
  line: string;
  checked: string | null;
  rows: { name: string; state: 'sign-in' | 'never' | 'down'; hint: string | null; lastTry: string | null }[];
};

export type AttentionRow = {
  name: string;
  state: 'sign-in' | 'down';
  hint: string | null;
  lastTry: string | null;
};

export type SignInSummary = {
  total: number;
  good: number;
  lapsed: number;
  down: number;
  never: number;
  unknown: number;
  checking: boolean;
  checked: string | null;
  tone: 'ok' | 'warn' | 'bad' | 'plain';
  label: string;
};

export type ServerFilter = 'all' | 'attention' | 'never' | 'signed-in' | 'keychain' | '1password' | 'local';

// How the last try ended, in the page's words.
export const TRY_WORDS: Record<SignInTry, string> = {
  'wrong-place': 'Last try: you approved it, but in a different account or site than this server expects, so nothing was saved.',
  'timed-out': 'Last try: nothing was approved within 5 minutes.',
  'not-approved': 'Last try: the sign-in page did not finish it.',
  busy: 'Last try: it could not start, another sign-in was still open.',
  failed: 'Last try: it did not finish.',
};

export function signInView(s: SignInStates, now: number): SignInView {
  const total = s.states.length;
  const rows = s.states
    .filter((r): r is { name: string; state: 'sign-in' | 'never' | 'down' } => r.state === 'sign-in' || r.state === 'never' || r.state === 'down')
    .map((r) => {
      const how = r.state === 'down' ? undefined : s.lastTry[r.name];
      return { ...r, hint: (r.state !== 'down' && s.hints[r.name]) || null, lastTry: how ? TRY_WORDS[how] : null };
    });
  const good = s.states.filter((r) => r.state === 'good').length;
  const unknown = s.states.filter((r) => r.state === 'unknown').length;
  const checked = s.at ? `checked ${agoWords(s.at, now)}` : null;
  if (total === 0) return { line: 'No catalog server has a browser sign-in', checked: null, rows };
  if (rows.length === 0 && unknown > 0) return { line: `Checking ${plural(total, 'sign-in', 'sign-ins')}…`, checked: null, rows };
  if (rows.length === 0) return { line: total === 1 ? 'The one sign-in is good' : `All ${total} sign-ins are good`, checked, rows };
  const still = unknown > 0 ? `, ${unknown} still checking` : '';
  return { line: `${good} of ${total} sign-ins are good${still}`, checked, rows };
}

// Only servers that are actually broken (lapsed or not answering) go in the top
// attention strip. Servers never signed in stay quiet in the catalog list.
export function attentionRows(s: SignInStates): AttentionRow[] {
  return s.states
    .filter((r): r is { name: string; state: 'sign-in' | 'down' } => r.state === 'sign-in' || r.state === 'down')
    .sort((a, b) => (a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'sign-in' ? -1 : 1))
    .map((r) => {
      const how = r.state === 'down' ? undefined : s.lastTry[r.name];
      return { ...r, hint: (r.state !== 'down' && s.hints[r.name]) || null, lastTry: how ? TRY_WORDS[how] : null };
    });
}

export function signInSummary(s: SignInStates, now: number): SignInSummary {
  const total = s.states.length;
  let good = 0;
  let lapsed = 0;
  let down = 0;
  let never = 0;
  let unknown = 0;
  for (const r of s.states) {
    if (r.state === 'good') good++;
    else if (r.state === 'sign-in') lapsed++;
    else if (r.state === 'down') down++;
    else if (r.state === 'never') never++;
    else unknown++;
  }
  const checking = s.probing || (total > 0 && unknown === total);
  const checked = s.at ? `checked ${agoWords(s.at, now)}` : null;
  if (total === 0) {
    return { total, good, lapsed, down, never, unknown, checking: false, checked: null, tone: 'plain', label: 'No browser sign-ins' };
  }
  if (s.checkFailed) {
    return { total, good, lapsed, down, never, unknown, checking: false, checked, tone: 'warn', label: 'Sign-in check unavailable' };
  }
  if (unknown === total) {
    return { total, good, lapsed, down, never, unknown, checking: true, checked: null, tone: 'plain', label: `Checking ${plural(total, 'sign-in', 'sign-ins')}…` };
  }
  if (lapsed > 0 || down > 0) {
    const parts: string[] = [];
    if (lapsed > 0) parts.push(`${lapsed} lapsed`);
    if (down > 0) parts.push(`${down} not answering`);
    return {
      total,
      good,
      lapsed,
      down,
      never,
      unknown,
      checking,
      checked,
      tone: lapsed > 0 ? 'warn' : 'bad',
      label: `${good} of ${total} signed in · ${parts.join(' · ')}`,
    };
  }
  if (never > 0) {
    return {
      total,
      good,
      lapsed,
      down,
      never,
      unknown,
      checking,
      checked,
      tone: 'ok',
      label: `${good} of ${total} signed in · ${never} not set up`,
    };
  }
  return {
    total,
    good,
    lapsed,
    down,
    never,
    unknown,
    checking,
    checked,
    tone: 'ok',
    label: total === 1 ? 'Sign-in healthy' : `All ${total} sign-ins healthy`,
  };
}

export function stateMap(s: SignInStates): Map<string, SignInState | 'unknown'> {
  return new Map(s.states.map((r) => [r.name, r.state]));
}

export type CatalogCounts = {
  total: number;
  attention: number;
  never: number;
  signedIn: number;
  keychain: number;
  onePassword: number;
  local: number;
};

export function catalogCounts(groups: readonly CatalogServerGroup[], s: SignInStates): CatalogCounts {
  const byName = stateMap(s);
  let total = 0;
  let attention = 0;
  let never = 0;
  let signedIn = 0;
  let keychain = 0;
  let onePassword = 0;
  let local = 0;
  for (const g of groups) {
    for (const r of g.rows) {
      total++;
      if (r.local) local++;
      if (r.keyRefs.length > 0) keychain++;
      if (r.onePassword) onePassword++;
      const st = r.signIn ? byName.get(r.name) : undefined;
      if (st === 'sign-in' || st === 'down') attention++;
      else if (st === 'never') never++;
      else if (st === 'good') signedIn++;
    }
  }
  return { total, attention, never, signedIn, keychain, onePassword, local };
}

export function matchesFilter(row: CatalogServerItem, state: SignInState | 'unknown' | undefined, filter: ServerFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'attention') return row.signIn && (state === 'sign-in' || state === 'down');
  if (filter === 'never') return row.signIn && state === 'never';
  if (filter === 'signed-in') return row.signIn && state === 'good';
  if (filter === '1password') return !!row.onePassword;
  if (filter === 'keychain') return row.keyRefs.length > 0;
  if (filter === 'local') return row.local;
  return true;
}

function matchesQuery(row: CatalogServerItem, q: string): boolean {
  if (!q) return true;
  if (row.name.toLowerCase().includes(q)) return true;
  if (row.group && row.group.toLowerCase().includes(q)) return true;
  if (row.tags.some((t) => t.toLowerCase().includes(q))) return true;
  const service = serviceInfo(row);
  if (service && (service.title.toLowerCase().includes(q) || service.purpose.toLowerCase().includes(q))) return true;
  const origin = row.origin;
  if (originLabel(row).toLowerCase().includes(q) || authentication(row).toLowerCase().includes(q)) return true;
  if (origin?.kind === 'package' && origin.package.includes(q)) return true;
  if (origin?.kind === 'provider' && origin.host.includes(q)) return true;
  if ((row.local ? 'local on this mac' : 'remote').includes(q)) return true;
  if (row.onePassword && '1password'.includes(q)) return true;
  if (row.keyRefs.length > 0 && ('keychain'.includes(q) || row.keyRefs.some((k) => k.toLowerCase().includes(q)))) return true;
  if (row.placement.kind === 'everywhere') {
    if ('everywhere'.includes(q)) return true;
    if (row.placement.except.some((f) => f.label.toLowerCase().includes(q) || f.display.toLowerCase().includes(q))) return true;
  } else if (row.placement.kind === 'folders') {
    if (row.placement.folders.some((f) => f.label.toLowerCase().includes(q) || f.display.toLowerCase().includes(q))) return true;
    if (row.placement.except.some((f) => f.label.toLowerCase().includes(q) || f.display.toLowerCase().includes(q))) return true;
  }
  return false;
}

export function filterCatalog(
  groups: readonly CatalogServerGroup[],
  s: SignInStates,
  filter: ServerFilter,
  query: string,
): CatalogServerGroup[] {
  const byName = stateMap(s);
  const q = query.trim().toLowerCase();
  const out: CatalogServerGroup[] = [];
  for (const g of groups) {
    const rows = g.rows.filter((r) => matchesFilter(r, r.signIn ? byName.get(r.name) : undefined, filter) && matchesQuery(r, q));
    if (rows.length > 0) out.push({ group: g.group, rows });
  }
  return out;
}

export function nextWaits(waits: Waits, s: SignInStates, now: number): Waits {
  const out: Waits = {};
  const at = s.at ? Date.parse(s.at) : null;
  for (const [name, since] of Object.entries(waits)) {
    if (s.signingIn.includes(name)) out[name] = null;
    else if (since === null) out[name] = now;
    else if (!(at !== null && at > since) && now - since < SETTLE_MS) out[name] = since;
  }
  return out;
}

export const pollEvery = (s: SignInStates, waits: Waits) =>
  s.probing || s.signingIn.length > 0 || Object.keys(waits).length > 0 || (!s.checkFailed && s.states.some((r) => r.state === 'unknown')) ? FAST_MS : SLOW_MS;

const STATES = new Set(['good', 'sign-in', 'never', 'down', 'unknown']);

// The entries of a plain object whose values pass; anything else is left out.
function pick<T>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
  const out: Record<string, T> = {};
  for (const [k, x] of Object.entries(v)) if (ok(x)) out[k] = x;
  return out;
}

// The read route's answer, or null when it is not one.
export function asStates(v: unknown): SignInStates | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!(o.at === null || typeof o.at === 'string') || !Array.isArray(o.states) || !Array.isArray(o.signingIn)) return null;
  const states = o.states.filter(
    (r): r is SignInStates['states'][number] =>
      typeof r === 'object' && r !== null && typeof (r as { name?: unknown }).name === 'string' && STATES.has((r as { state?: unknown }).state as string),
  );
  if (states.length !== o.states.length || !o.signingIn.every((n) => typeof n === 'string')) return null;
  return {
    at: o.at,
    states: states.map((r) => ({ name: r.name, state: r.state })),
    signingIn: o.signingIn as string[],
    ...(o.checkFailed === true ? { checkFailed: true as const } : {}),
    probing: typeof o.probing === 'boolean' ? o.probing : false,
    hints: pick(o.hints, (x): x is string => typeof x === 'string'),
    lastTry: pick(o.lastTry, (x): x is SignInTry => typeof x === 'string' && Object.prototype.hasOwnProperty.call(TRY_WORDS, x)),
  };
}
