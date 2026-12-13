import { ArrowRight, CircleAlert, Folder, Globe2, KeyRound, Laptop, Layers } from 'lucide-react';
import type { KeyboardEvent } from 'react';

import { ServerIcon } from './art';
import type { CatalogServerItem } from './catalog';
import { quantity, scopeLabel, sharedScope, type Stack } from './manager';
import { authentication, originLabel, serviceInfo, serviceName } from './services';
import type { Logins as LoginControls } from './use-logins';

type Logins = Pick<LoginControls, 'data' | 'readOnly' | 'states'>;

type ServerProps = { row: CatalogServerItem; logins: Logins };

const labels = { good: 'Signed in', 'sign-in': 'Sign-in lapsed', never: 'Not signed in', down: 'Not answering', unknown: 'Checking…' };
export function Connection({ row, logins }: ServerProps) {
  if (row.placement.kind === 'client') return <span className="lo-status">Not checked</span>;
  const state = logins.states.get(row.name) ?? 'unknown';
  if (row.signIn) {
    const opening = logins.data.signingIn.includes(row.name);
    const unavailable = state === 'unknown' && (logins.readOnly || logins.data.checkFailed);
    return <span className="lo-status" data-state={opening || unavailable ? 'unknown' : state}><i />{opening ? 'Signing in…' : unavailable ? 'Not checked' : labels[state]}</span>;
  }
  const method = authentication(row);
  if (method === 'Unspecified') return <span className="lo-status">No login listed</span>;
  const short = method === 'Google credentials file' ? 'Credentials file' : method;
  return <span className="lo-status" title={method + ' · Not checked'}><KeyRound />{short}<span className="lo-unchecked"> · Unchecked</span></span>;
}

function loginStatus(row: CatalogServerItem, logins: Logins) {
  if (!row.signIn) return authentication(row);
  if (logins.data.signingIn.includes(row.name)) return 'opening';
  return logins.states.get(row.name) ?? 'unknown';
}

function StackStatus({ rows, logins }: { rows: CatalogServerItem[]; logins: Logins }) {
  const states = rows.map(row => loginStatus(row, logins));
  const issues = states.filter(state => state === 'down' || state === 'sign-in').length;
  if (states.every(state => state === states[0])) return <Connection row={rows[0]} logins={logins} />;
  if (issues) return <span className="lo-status" data-state="sign-in"><CircleAlert />{issues} to check</span>;
  if (states.includes('opening')) return <span className="lo-status">Signing in…</span>;
  if (states.includes('never')) return <span className="lo-status">{states.filter(state => state === 'never').length} not set up</span>;
  if (states.includes('unknown')) return <span className="lo-status">{logins.data.checkFailed ? 'Not checked' : 'Checking…'}</span>;
  return <span className="lo-status">Mixed authentication</span>;
}

function description(stack: Stack) {
  const { rows, matches } = stack;
  if (matches.length === 1) {
    const row = matches[0];
    const title = serviceName(row);
    if (rows.length > 1) return title === stack.title ? row.name : title;
    return serviceInfo(row)?.purpose ?? row.group ?? null;
  }
  if (stack.title === 'Brevo') return 'Manage contacts, campaigns and email templates.';
  return matches.map(row => row.name).sort().join(' · ');
}

function navigate(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const current = event.currentTarget;
  const buttons = Array.from(current.parentElement!.querySelectorAll('button'));
  const columns = buttons.filter(button => button.offsetTop === buttons[0].offsetTop).length;
  const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? columns : -columns;
  buttons[buttons.indexOf(current) + offset]?.focus();
}

type TileProps = { stack: Stack; logins: Logins; open: () => void };
export function ServiceTile({ stack, logins, open }: TileProps) {
  const { matches, rows, title } = stack;
  const row = matches[0];
  const multiple = rows.length > 1;
  const sharedOrigin = matches.every(item => originLabel(item) === originLabel(row));
  const origin = sharedOrigin ? originLabel(row) : 'Mixed origins';
  const mixed = matches.some(item => item.local !== row.local);
  const runtime = mixed ? 'Local & remote' : !row.local ? 'Remote' : row.placement.kind === 'client' ? 'Local' : 'On this Mac';
  const purpose = description(stack);
  const scope = sharedScope(matches) ?? 'Varies by server';
  return <button className="lo-tile" data-stack={multiple} data-id={stack.id} onClick={open} onKeyDown={navigate}>
    <span className="lo-tile-head">
      <ServerIcon rows={rows} />
      <b>{title}</b>
      {multiple && <span className="lo-total" title={quantity(rows.length, 'server')}><Layers size={14} />
        {matches.length === rows.length ? <>{rows.length}<span className="lo-sr"> servers</span></> : matches.length + ' of ' + rows.length}
      </span>}
    </span>
    <span className="lo-byline">{mixed ? <Layers /> : row.local ? <Laptop /> : <Globe2 />}
      {origin}{(!sharedOrigin || !row.origin || row.origin.kind === 'package') && ' · ' + runtime}
    </span>
    {purpose && <span className="lo-description">{purpose}</span>}
    <span className="lo-footer">
      {row.placement.kind === 'client' ? <span className="lo-client-detail">
        <span>{matches.length > 1 ? 'Compare connections' : row.name === title ? 'View details' : row.name}</span><ArrowRight />
      </span> : <>
        <StackStatus rows={matches} logins={logins} />
        <span className="lo-scope" title={scope}><Folder /><span>{scope}</span></span>
      </>}
    </span>
  </button>;
}

type PickerProps = { rows: CatalogServerItem[]; active: string; select: (name: string) => void; logins: Logins };
export function ServerPicker({ rows, active, select, logins }: PickerProps) {
  const names = rows.map(serviceName);
  const sameLogin = rows.every(row => loginStatus(row, logins) === loginStatus(rows[0], logins));
  const sameScope = sharedScope(rows) !== null;
  return <div className="lo-members" role="group" aria-label="Choose a server">
    {rows.map(row => {
      const title = serviceName(row);
      const unique = names.indexOf(title) === names.lastIndexOf(title);
      return <button key={row.name} aria-pressed={active === row.name} onClick={() => select(row.name)} onKeyDown={navigate}>
        <b>{unique ? title : row.name}</b>
        {!sameLogin && <Connection row={row} logins={logins} />}
        {!sameScope && <span className="lo-scope"><Folder /><span>{scopeLabel(row.placement)}</span></span>}
      </button>;
    })}
  </div>;
}
