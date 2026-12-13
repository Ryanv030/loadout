import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ServerIcon } from './art';
import { catalogGroups } from './catalog';
import { everything, serverRows, serviceStacks, sharedScope, type Selection } from './manager';
import { parsePlacements } from './entries';
import { Inspector } from './inspector';
import { sharedMark } from './marks';
import analytics from './marks/analytics.svg';
import docs from './marks/docs.svg';
import drive from './marks/drive.svg';
import linear from './marks/linear.svg';
import { useLogins } from './use-logins';
import { ServerList } from './server-list';
import { catalogCounts, filterCatalog } from './sign-ins-view';
import type { SignInStates } from './sign-ins';

const pointer = 'op://' + 'a'.repeat(26) + '/' + 'b'.repeat(26) + '/SENTINEL_SECTION/field';
const entries = parsePlacements(JSON.stringify({
  version: 1,
  servers: {
    mail: { group: '<Tools>', login: { kind: 'sign-in', client: { id: pointer, secret: pointer } }, on: ['~/My work'] },
    tasks: { login: { kind: 'key', secret: pointer }, on: [] },
    local: { local: { command: 'SENTINEL_BIN' }, login: { kind: 'env-keys', env: { TOKEN: pointer, ALSO: 'keychain:test/key' } }, on: 'everywhere' },
    other: { login: { kind: 'key', secret: 'op://SENTINEL_INVALID' }, on: [] },
  },
}))!;
const initialSignIns: SignInStates = {
  at: null, states: [{ name: 'mail', state: 'sign-in' }], signingIn: [], probing: false, hints: {}, lastTry: {},
};

function render() {
  const groups = catalogGroups('/home', entries);
  return renderToStaticMarkup(createElement(ServerList, { catalog: { status: 'ok', groups }, initialSignIns, sources: { vaults: [], unavailable: false } }));
}

function detail(name: string, foldersPath?: string, servers = entries) {
  const groups = catalogGroups('/home', servers, new Set(['/home/My work']));
  const row = groups.flatMap(group => group.rows).find(item => item.name === name)!;
  function Details() {
    return createElement(Inspector, {
      row, logins: useLogins(initialSignIns), foldersPath, sources: { vaults: [], unavailable: false }, onChange: () => {}, reveal: () => {},
    });
  }
  return renderToStaticMarkup(createElement(Details));
}

describe('Loadout server screen', () => {
  it('recognizes 1Password fields without sending their identifiers to the client', () => {
    const groups = catalogGroups('/home', entries);
    expect(JSON.stringify(groups)).not.toMatch(/op:\/\/|SENTINEL|a{26}|b{26}/);
    expect(catalogCounts(groups, initialSignIns)).toMatchObject({ total: 4, onePassword: 3, keychain: 1 });
    const selected = filterCatalog(groups, initialSignIns, '1password', '');
    expect(selected.flatMap(group => group.rows.map(row => row.name))).toEqual(['mail', 'local', 'tasks']);
    expect(filterCatalog(groups, initialSignIns, 'all', '1Pass')).toEqual(selected);
  });

  it('prioritizes expired sign-ins and combines search, placement, connection and vault filters', () => {
    const groups = catalogGroups('/home', entries);
    const names = (selection: Partial<Selection>) => serverRows(groups, initialSignIns, { ...everything, ...selection }).map(row => row.name);
    expect(names({})).toEqual(['mail', 'local', 'other', 'tasks']);
    expect(names({ view: 'attention', filter: 'browser', query: 'work' })).toEqual(['mail']);
    expect(names({ view: 'attention', filter: 'local' })).toEqual([]);
    expect(names({ filter: 'off' })).toEqual(['other', 'tasks']);
    expect(names({ filter: 'remote', source: { label: 'Test', allowed: true, fields: 1, servers: ['tasks', 'local'] } })).toEqual(['tasks']);
  });

  it('identifies a Google Analytics connector by its package and keeps launch details private', () => {
    const parsed = parsePlacements(JSON.stringify({ version: 1, servers: {
      traffic: { local: { command: 'uvx', args: ['--from', 'analytics-mcp', 'google-analytics-mcp'], env: { GOOGLE_APPLICATION_CREDENTIALS: '~/SENTINEL.json' } }, login: { kind: 'none' }, on: [] },
      analytics: { local: { command: 'unrelated' }, login: { kind: 'none' }, on: [] },
    } }))!;
    const groups = catalogGroups('/home', parsed);
    expect(serverRows(groups, initialSignIns, { ...everything, query: 'google analytics' }).map(row => row.name)).toEqual(['traffic']);
    expect(JSON.stringify(groups)).not.toMatch(/uvx|--from|google-analytics-mcp|SENTINEL|GOOGLE_APPLICATION_CREDENTIALS/);
    const page = detail('traffic', undefined, parsed);
    expect(page).toContain('Google credentials file');
    expect(page).toContain('get_account_summaries');
    expect(page).toContain('analytics-mcp');
    expect(page).toContain('traffic');
    expect(page).not.toContain('SENTINEL');
    expect(detail('analytics', undefined, parsed)).not.toContain('Google Analytics');
  });

  it('groups matching services without combining unrelated ungrouped servers', () => {
    const parsed = parsePlacements(JSON.stringify({ version: 1, servers: {
      brevo_contacts: { group: 'Brevo' }, brevo_lists: { group: 'Brevo' }, brevo_segments: { group: 'Brevo' }, analysis: {}, bridge: {},
    } }))!;
    const groups = catalogGroups('/home', parsed);
    const sections = serviceStacks(groups, serverRows(groups, initialSignIns, everything));
    expect(sections.map(section => section.rows.length)).toEqual([1, 3, 1]);
    const markup = renderToStaticMarkup(createElement(ServerList, { catalog: { status: 'ok', groups }, initialSignIns, sources: { vaults: [], unavailable: false } }));
    expect(markup).toContain('data-stack="true"');
    expect(markup).toContain('title="3 servers"');
    expect(markup).not.toContain('brevo_lists');
  });

  it('separates products, preserves stack identity through filters and compares full folder rules', () => {
    const parsed = parsePlacements(JSON.stringify({ version: 1, servers: {
      docs: { group: 'Google', remote: { url: 'https://docsmcp.googleapis.com/mcp' } },
      sheets: { group: 'Google', remote: { url: 'https://sheetsmcp.googleapis.com/mcp' } },
      team: { group: 'Linear', remote: { url: 'https://mcp.linear.app/mcp' }, on: ['~/Team/code'] },
      solo: { group: 'Linear', remote: { url: 'https://mcp.linear.app/mcp' }, on: ['~/Solo/code'] },
    } }))!;
    const groups = catalogGroups('/home', parsed);
    const stacks = serviceStacks(groups, serverRows(groups, initialSignIns, { ...everything, query: 'solo' }));
    expect(stacks.map(stack => stack.title)).toEqual(['Google Docs', 'Google Sheets', 'Linear']);
    expect(stacks[2].matches.map(row => row.name)).toEqual(['solo']);
    expect(sharedScope(stacks[2].rows)).toBeNull();
    expect(sharedScope(stacks[2].matches)).toBe('code');
  });

  it('distinguishes a sign-in underway from a lapsed connection on a stack', () => {
    const groups = catalogGroups('/home', parsePlacements(JSON.stringify({ version: 1, servers: {
      one: { group: 'Work', login: { kind: 'sign-in' } },
      two: { group: 'Work', login: { kind: 'sign-in' } },
    } }))!);
    const states: SignInStates['states'] = [{ name: 'one', state: 'sign-in' }, { name: 'two', state: 'good' }];
    const gallery = (signingIn: string[]) => renderToStaticMarkup(createElement(ServerList, {
      catalog: { status: 'ok', groups }, initialSignIns: { ...initialSignIns, states, signingIn }, sources: { vaults: [], unavailable: false },
    }));
    expect(gallery([])).toContain('1 to check');
    expect(gallery(['one'])).toContain('Signing in…');
    expect(gallery(['one'])).not.toContain('1 to check');
  });

  it('shows only bundled product marks and only for stacks with a common recognized origin', () => {
    const parsed = parsePlacements(JSON.stringify({ version: 1, servers: {
      a: { remote: { url: 'https://mcp.linear.app/private' } },
      b: { remote: { url: 'https://mcp.linear.app/another' } },
      linear: { local: { command: 'node', args: ['~/project/index.js'] } },
      slack: { remote: { url: 'https://mcp.slack.com.example.org' } },
      documents: { remote: { url: 'https://docsmcp.googleapis.com/' } },
      files: { remote: { url: 'https://drivemcp.googleapis.com/' } },
      traffic: { local: { command: 'uvx', args: ['analytics-mcp'] } },
    } }))!;
    const all = catalogGroups('/home', parsed).flatMap(group => group.rows);
    const rows = (...names: string[]) => all.filter(row => names.includes(row.name));
    const icon = (...names: string[]) => renderToStaticMarkup(createElement(ServerIcon, { rows: rows(...names) }));
    expect(sharedMark(rows('a', 'b'))).toBe(linear);
    expect(icon('a', 'b')).toContain('<img');
    expect(icon('a', 'b')).not.toMatch(/src="https?:|private|another/);
    expect(sharedMark(rows('documents'))).toBe(docs);
    expect(sharedMark(rows('files'))).toBe(drive);
    expect(sharedMark(rows('traffic'))).toBe(analytics);
    expect(icon('documents', 'files')).not.toContain('<img');
    expect(icon('a', 'linear')).not.toContain('<img');
    expect(icon('linear')).not.toContain('<img');
    expect(icon('slack')).not.toContain('<img');
  });

  it('adds navigation only when supplied by the host and renders labels as text', () => {
    expect(render()).toContain('Loadout');
    expect(render()).toContain('Sign-in lapsed');
    const standalone = detail('mail');
    expect(standalone).toContain('Sign in again');
    expect(standalone).toContain('Your account');
    expect(standalone).toContain('App credentials');
    expect(standalone).toContain('OAuth');
    expect(standalone).toContain('How refresh works');
    expect(standalone).toContain('1Password');
    expect(standalone).not.toContain('test/key');
    expect(detail('local')).toContain('test/key');
    expect(render()).toContain('&lt;Tools&gt;');
    expect(standalone).not.toMatch(/href=|SENTINEL|op:\/\//);
    expect(detail('mail', '/folders')).toContain('href="/folders?folder=%2Fhome%2FMy%20work"');
  });
});
