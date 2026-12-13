import { describe, expect, it } from 'vitest';

import type { CatalogServerGroup } from './catalog';
import type { SignInStates } from './sign-ins';

import {
  asStates,
  attentionRows,
  catalogCounts,
  FAST_MS,
  filterCatalog,
  nextWaits,
  pollEvery,
  SETTLE_MS,
  signInSummary,
  signInView,
  SLOW_MS,
  TRY_WORDS,
} from './sign-ins-view';

const NOW = Date.UTC(2026, 10, 29, 12, 0);
const at = new Date(NOW - 5 * 60_000).toISOString();
const states = (
  rows: [string, SignInStates['states'][number]['state']][],
  signingIn: string[] = [],
  when: string | null = at,
  more: Partial<Pick<SignInStates, 'hints' | 'lastTry' | 'probing'>> = {},
): SignInStates => ({
  at: when,
  states: rows.map(([name, state]) => ({ name, state })),
  signingIn,
  probing: more.probing ?? false,
  hints: more.hints ?? {},
  lastTry: more.lastTry ?? {},
});

describe('the Sign-ins card words', () => {
  it('all good is one line with the time, and no rows', () => {
    expect(signInView(states([['alpha', 'good'], ['beta', 'good']]), NOW)).toEqual({ line: 'All 2 sign-ins are good', checked: 'checked 5 min ago', rows: [] });
  });

  it('still checking says how many', () => {
    expect(signInView(states([['alpha', 'unknown'], ['beta', 'good']], [], null), NOW)).toEqual({ line: 'Checking 2 sign-ins…', checked: null, rows: [] });
  });

  it('lists lapsed, never signed in and silent servers only, in order, with a count of the good ones', () => {
    const v = signInView(
      states([
        ['alpha', 'sign-in'],
        ['beta', 'good'],
        ['gamma', 'down'],
        ['delta', 'unknown'],
        ['epsilon', 'never'],
      ]),
      NOW,
    );
    expect(v.line).toBe('1 of 5 sign-ins are good, 1 still checking');
    expect(v.rows).toEqual([
      { name: 'alpha', state: 'sign-in', hint: null, lastTry: null },
      { name: 'gamma', state: 'down', hint: null, lastTry: null },
      { name: 'epsilon', state: 'never', hint: null, lastTry: null },
    ]);
  });

  it('a row says how the last try ended and where to approve; one that does not answer says neither', () => {
    const v = signInView(
      states([['alpha', 'sign-in'], ['beta', 'never'], ['gamma', 'down']], [], at, {
        hints: { alpha: 'Approve in the work account.', gamma: 'unused' },
        lastTry: { alpha: 'wrong-place', beta: 'timed-out', gamma: 'failed' },
      }),
      NOW,
    );
    expect(v.rows).toEqual([
      { name: 'alpha', state: 'sign-in', hint: 'Approve in the work account.', lastTry: TRY_WORDS['wrong-place'] },
      { name: 'beta', state: 'never', hint: null, lastTry: TRY_WORDS['timed-out'] },
      { name: 'gamma', state: 'down', hint: null, lastTry: null },
    ]);
    expect(TRY_WORDS['wrong-place']).toMatch(/different account or site/);
  });

  it('the read keeps only known try words and string hints', () => {
    const got = asStates({ at: null, states: [], signingIn: [], probing: true, hints: { a: 'x', b: 7 }, lastTry: { a: 'wrong-place', b: 'raw words from somewhere' } });
    expect(got).toEqual({ at: null, states: [], signingIn: [], probing: true, hints: { a: 'x' }, lastTry: { a: 'wrong-place' } });
    expect(asStates({ at: null, states: [], signingIn: [] })).toEqual({ at: null, states: [], signingIn: [], probing: false, hints: {}, lastTry: {} });
  });

  it('no sign-in servers says so', () => {
    expect(signInView(states([]), NOW).line).toBe('No catalog server has a browser sign-in');
  });
});

describe('attention rows and summary', () => {
  it('puts only lapsed and down servers in attentionRows, lapsed first, leaving never-signed-in out', () => {
    const s = states(
      [
        ['zulu', 'sign-in'],
        ['alpha', 'down'],
        ['beta', 'sign-in'],
        ['gamma', 'never'],
        ['delta', 'good'],
      ],
      [],
      at,
      {
        hints: { beta: 'Use work browser.', alpha: 'unused', gamma: 'unused here' },
        lastTry: { beta: 'timed-out', alpha: 'failed' },
      },
    );
    expect(attentionRows(s)).toEqual([
      { name: 'beta', state: 'sign-in', hint: 'Use work browser.', lastTry: TRY_WORDS['timed-out'] },
      { name: 'zulu', state: 'sign-in', hint: null, lastTry: null },
      { name: 'alpha', state: 'down', hint: null, lastTry: null },
    ]);
  });

  it('lets the user retry when the engine never answered instead of spinning forever', () => {
    const failed = asStates({ ...states([['mail', 'unknown']], [], null), checkFailed: true })!;
    expect(signInSummary(failed, NOW)).toMatchObject({ checking: false, tone: 'warn', label: 'Sign-in check unavailable' });
    expect(pollEvery(failed, {})).toBe(SLOW_MS);
  });

  it('summarises healthy, never-only, lapsed, down, and checking states cleanly', () => {
    expect(signInSummary(states([['a', 'good'], ['b', 'good']]), NOW)).toMatchObject({
      tone: 'ok',
      label: 'All 2 sign-ins healthy',
      checked: 'checked 5 min ago',
      checking: false,
    });
    expect(signInSummary(states([['a', 'good'], ['b', 'never']]), NOW)).toMatchObject({
      tone: 'ok',
      label: '1 of 2 signed in · 1 not set up',
    });
    expect(signInSummary(states([['a', 'good'], ['b', 'sign-in'], ['c', 'down']]), NOW)).toMatchObject({
      tone: 'warn',
      label: '1 of 3 signed in · 1 lapsed · 1 not answering',
    });
    expect(signInSummary(states([['a', 'good'], ['b', 'down']]), NOW)).toMatchObject({
      tone: 'bad',
      label: '1 of 2 signed in · 1 not answering',
    });
    expect(signInSummary(states([['a', 'unknown']], [], null, { probing: true }), NOW)).toMatchObject({
      tone: 'plain',
      checking: true,
      label: 'Checking 1 sign-in…',
    });
  });
});

describe('catalog counts and filtering', () => {
  const groups: CatalogServerGroup[] = [
    {
      group: 'Infra',
      rows: [
        {
          name: 'cloudflare',
          group: 'Infra',
          tags: ['work'],
          local: false,
          signIn: true,
          keyRefs: [],
          placement: { kind: 'folders', folders: [{ path: '/Users/me/Code/work/barn', display: '~/Code/work/barn', label: 'barn', linked: true }], except: [] },
        },
        {
          name: 'local-tool',
          group: 'Infra',
          tags: ['personal'],
          local: true,
          signIn: false,
          keyRefs: ['acme-kc/LOCAL_TOKEN'],
          placement: { kind: 'everywhere', except: [] },
        },
      ],
    },
    {
      group: null,
      rows: [
        { name: 'atlassian', group: null, tags: ['tickets'], local: false, signIn: true, keyRefs: [], placement: { kind: 'off' } },
        { name: 'meta-ads', group: null, tags: ['ads'], local: false, signIn: true, keyRefs: [], placement: { kind: 'off' } },
        { name: 'mailer', group: null, tags: ['email'], local: false, signIn: false, keyRefs: ['acme-kc/MAILER_KEY'], placement: { kind: 'off' } },
      ],
    },
  ];
  const s = states([
    ['cloudflare', 'good'],
    ['atlassian', 'sign-in'],
    ['meta-ads', 'never'],
  ]);

  it('counts buckets across groups', () => {
    expect(catalogCounts(groups, s)).toEqual({ total: 5, attention: 1, never: 1, signedIn: 1, keychain: 2, onePassword: 0, local: 1 });
  });

  it('filters by status tab and search query (name, group, tag, keychain ref, or folder)', () => {
    expect(filterCatalog(groups, s, 'attention', '').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['atlassian']);
    expect(filterCatalog(groups, s, 'never', '').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['meta-ads']);
    expect(filterCatalog(groups, s, 'signed-in', '').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['cloudflare']);
    expect(filterCatalog(groups, s, 'keychain', '').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['local-tool', 'mailer']);
    expect(filterCatalog(groups, s, 'local', '').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['local-tool']);
    expect(filterCatalog(groups, s, 'all', 'barn').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['cloudflare']);
    expect(filterCatalog(groups, s, 'all', 'everywhere').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['local-tool']);
    expect(filterCatalog(groups, s, 'all', 'tickets').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['atlassian']);
    expect(filterCatalog(groups, s, 'all', 'mailer_key').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['mailer']);
    expect(filterCatalog(groups, s, 'all', 'keychain').flatMap((g) => g.rows.map((r) => r.name))).toEqual(['local-tool', 'mailer']);
  });
});

describe('how often the card asks', () => {
  it('every 3 seconds while probing, checking or opening, every minute otherwise', () => {
    expect(pollEvery(states([['alpha', 'good']]), {})).toBe(SLOW_MS);
    expect(pollEvery(states([['alpha', 'good']], [], at, { probing: true }), {})).toBe(FAST_MS);
    expect(pollEvery(states([['alpha', 'unknown']]), {})).toBe(FAST_MS);
    expect(pollEvery(states([['alpha', 'sign-in']], ['alpha']), {})).toBe(FAST_MS);
    expect(pollEvery(states([['alpha', 'sign-in']]), { alpha: NOW })).toBe(FAST_MS);
  });

  it('keeps waiting on a sign-in until a newer probe answers, or 30 seconds after it ended', () => {
    let w = nextWaits({ alpha: null }, states([['alpha', 'sign-in']], ['alpha']), NOW);
    expect(w).toEqual({ alpha: null });
    w = nextWaits(w, states([['alpha', 'sign-in']]), NOW);
    expect(w).toEqual({ alpha: NOW });
    expect(nextWaits(w, states([['alpha', 'sign-in']], [], new Date(NOW - 1).toISOString()), NOW + 3000)).toEqual({ alpha: NOW });
    expect(nextWaits(w, states([['alpha', 'good']], [], new Date(NOW + 2000).toISOString()), NOW + 3000)).toEqual({});
    expect(nextWaits(w, states([['alpha', 'sign-in']], [], at), NOW + SETTLE_MS)).toEqual({});
  });
});

describe('the read answer', () => {
  it('keeps only names and known states, and refuses another shape', () => {
    expect(asStates({ at: null, states: [{ name: 'alpha', state: 'good', extra: 'SENTINEL' }], signingIn: [] })).toEqual({
      at: null,
      states: [{ name: 'alpha', state: 'good' }],
      signingIn: [],
      probing: false,
      hints: {},
      lastTry: {},
    });
    expect(asStates({ at: null, states: [{ name: 'alpha', state: 'maybe' }], signingIn: [] })).toBeNull();
    expect(asStates({ at: 7, states: [], signingIn: [] })).toBeNull();
    expect(asStates({ error: 'Refused' })).toBeNull();
    expect(asStates(null)).toBeNull();
  });
});
