import { ArrowLeft, ArrowRight, Check, ChevronDown, CircleAlert, Funnel, LayoutGrid, RefreshCw, Search, Server, Vault, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Mark } from './art';
import type { CatalogServerGroup } from './catalog';
import { Inspector } from './inspector';
import { everything, quantity, serverRows, serviceStacks, type AccessChange, type Filter, type Selection, type View } from './manager';
import { openView, returnToGrid, useLoadoutView } from './navigation';
import { ServiceTile, ServerPicker } from './service-grid';
import { SourcePanel } from './source-panel';
import type { SignInStates } from './sign-ins';
import { catalogCounts } from './sign-ins-view';
import type { Sources } from './sources';
import { useLogins } from './use-logins';

type CatalogProps =
  | { status: 'ok'; groups: CatalogServerGroup[] }
  | { status: 'missing' }
  | { status: 'bad'; problem: string };

export type ServerListProps = { readOnly?: boolean; initialSignIns: SignInStates; catalog: CatalogProps; foldersPath?: string; sources: Sources };

export function ServerList({ initialSignIns, catalog, foldersPath, sources, readOnly = false }: ServerListProps) {
  const logins = useLogins(initialSignIns, readOnly);
  const { data, summary, checkingNow, recheckError } = logins;
  const { panel: requested, selected } = useLoadoutView(readOnly);
  const panel = readOnly ? 'servers' : requested;
  const [selection, setSelection] = useState<Selection>(everything);
  const position = useRef({ y: 0, tile: '' });
  const lastScreen = useRef<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [compact, setCompact] = useState(false);
  const [change, setChange] = useState<AccessChange | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const groups = catalog.status === 'ok' ? catalog.groups : [];
  const counts = catalogCounts(groups, data);
  const rows = serverRows(groups, data, selection);
  const stacks = serviceStacks(groups, rows);
  const visible = stacks.filter(stack => stack.matches.length);
  // Keep the open server stable even if a live sign-in check or folder edit
  // removes it from the results. Only a user action changes the selection.
  const stack = selected ? stacks.find(item => item.rows.some(row => row.name === selected)) : undefined;
  const active = stack && stack.rows.find(row => row.name === selected);
  const members = stack ? stack.rows.filter(row => showAll || row === active || stack.matches.includes(row)) : [];
  const views: [View, string, number][] = [
    ['all', 'All servers', counts.total], ['attention', 'Needs attention', counts.attention], ['never', 'Not set up', counts.never],
  ];
  const checkBusy = checkingNow || summary.checking;

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog[open]')) return;
      if (event.key === '/' && search.current && document.activeElement !== search.current && search.current.offsetWidth) {
        event.preventDefault();
        search.current.focus();
      } else if (event.key === 'Escape' && document.activeElement === search.current) {
        setSelection(current => ({ ...current, query: '' }));
      } else if (event.key === 'Escape' && back.current?.offsetWidth) {
        back.current.click();
      }
    }
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);

  // Restore focus after the destination has rendered, including native
  // history traversals. Changing the selected member keeps the picker focused.
  const screen = panel === 'sources' ? 'sources' : stack?.id ?? null;
  useLayoutEffect(() => {
    const previous = lastScreen.current;
    lastScreen.current = screen;
    if (previous === screen || screen === 'sources') return;
    const request = requestAnimationFrame(() => {
      if (screen) {
        back.current?.focus({ preventScroll: true });
        back.current?.closest('.lo')?.scrollIntoView({ block: 'start' });
      } else if (previous === 'sources') {
        list.current?.closest('.lo')?.scrollIntoView({ block: 'start' });
      } else {
        const { y, tile } = position.current;
        const target = Array.from(list.current?.querySelectorAll('button') ?? []).find(button => button.dataset.id === tile) ?? search.current;
        window.scrollTo(0, y);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(request);
  }, [screen]);

  function choose(next: Selection) {
    setSelection(next);
    if (panel === 'sources') returnToGrid();
  }

  function open(name: string, tile: string) {
    if (!active) position.current = { y: window.scrollY, tile };
    setShowAll(false);
    openView(name, !active);
  }

  function reveal(name: string) {
    const target = stacks.find(item => item.rows.some(row => row.name === name));
    if (!target) return;
    setSelection(everything);
    open(name, target.id);
  }

  return (
    <div className="lo">
      <header className="lo-head">
        <h1><Mark />Loadout</h1>
        {!readOnly && <nav aria-label="Loadout">
          <button type="button" aria-pressed={panel === 'servers'} onClick={() => { if (screen) returnToGrid(); }}><Server />Servers</button>
          <button type="button" aria-pressed={panel === 'sources'} onClick={() => openView(null, !screen)}><Vault />Sources
            {sources.vaults.some(source => !source.allowed) && <span className="lo-unlisted" aria-label="Check vault access" />}
          </button>
        </nav>}
        {!readOnly && summary.total > 0 && <div className="lo-health">
          <div><b>{summary.label}</b><span suppressHydrationWarning>Browser sign-ins{summary.checked && ' · ' + summary.checked}</span></div>
          <button className="lo-btn" onClick={() => void logins.triggerRecheck()} disabled={checkBusy}>
            <RefreshCw className={checkBusy ? 'lo-spin' : ''} />{checkBusy ? 'Checking…' : 'Check sign-ins'}
          </button>
        </div>}
      </header>
      {(recheckError || data.checkFailed) && <p className="lo-note" role="alert">{recheckError || 'The sign-in check failed. Check that mcp-catalog is available and try again.'} {data.at && 'Showing the last known results.'}</p>}
      {panel === 'servers' && change && <div className="lo-change">
        <Check size={16} /><span role="status">Last change · {change.line}</span>
        <button className="lo-link" onClick={() => reveal(change.server)}>Show server</button>
        <button className="lo-close" aria-label="Dismiss change" onClick={() => setChange(null)}><X /></button>
      </div>}
      {panel === 'sources' ? (
        <SourcePanel sources={sources} groups={groups} catalogReady={catalog.status === 'ok'} choose={choose} />
      ) : catalog.status !== 'ok' || !counts.total ? (
        <section className="lo-empty lo-card">
          <Server size={30} /><h2>{catalog.status === 'bad' ? 'Couldn’t load your servers' : 'No MCP servers yet'}</h2>
          <p>{catalog.status === 'bad' ? catalog.problem : catalog.status === 'missing' ? 'Loadout uses an existing mcp-catalog installation on this Mac. No catalog was found.' : 'Your catalog is empty. Servers will appear here once they’re in the catalog.'}</p>
          <button className="lo-btn" onClick={() => window.location.reload()}><RefreshCw />Reload catalog</button>
        </section>
      ) : stack && active ? (
        <section className="lo-detail" aria-label="Server details">
          <header className="lo-trail">
            <button ref={back} className="lo-link" onClick={returnToGrid}><ArrowLeft />Back to servers</button>
            {stack.rows.length > 1 && <><span>/</span><b>{stack.title}</b>
              {members.length === stack.rows.length ? <span>{quantity(stack.rows.length, 'server')}</span> :
                <button className="lo-link" onClick={() => setShowAll(true)}>Show all {stack.rows.length} servers</button>}
            </>}
          </header>
          {members.length > 1 && <ServerPicker rows={members} active={active.name} select={name => openView(name, false)} logins={logins} />}
          <Inspector key={active.name} row={active} logins={logins} sources={sources} foldersPath={foldersPath} onChange={setChange} reveal={reveal} />
        </section>
      ) : (
        <section className="lo-gallery" aria-label="MCP servers">
          <div className="lo-toolbar">
            <div className="lo-views">
              {(readOnly ? views.slice(0, 1) : views).map(([id, title, count]) => <button key={id} aria-pressed={selection.view === id} onClick={() => choose(id === 'all' ? everything : { ...everything, view: id })}>
                {id === 'attention' && count > 0 && <CircleAlert size={15} />}{title}<span>{count}</span>
              </button>)}
            </div>
            <div className="lo-tools">
              <div className="lo-search">
                <Search />
                <input ref={search} type="text" aria-label="Search servers" value={selection.query} placeholder="Search servers…" title="Search by service, server, group, origin, tag, source or folder" onChange={event => choose({ ...selection, query: event.target.value })} />
                {selection.query ? <button aria-label="Clear search" onClick={() => { choose({ ...selection, query: '' }); search.current?.focus(); }}><X /></button> : <kbd>/</kbd>}
              </div>
              <label className="lo-select" data-active={selection.filter !== 'all'}>
                <Funnel /><select aria-label="Filter servers" value={selection.filter} onChange={event => choose({ ...selection, filter: event.target.value as Filter })}>
                  <option value="all">All types</option>
                  <optgroup label="Origin">
                    <option value="provider">Provider hosted</option><option value="package">Published packages</option>
                    <option value="script">Local scripts</option><option value="unknown">Unknown origin</option>
                  </optgroup>
                  {!readOnly && <optgroup label="Credentials">
                    <option value="1password">1Password ({counts.onePassword})</option><option value="keychain">Keychain ({counts.keychain})</option>
                    <option value="browser">Browser sign-in</option><option value="signed-in">Signed in ({counts.signedIn})</option>
                  </optgroup>}
                  <optgroup label="Server">
                    <option value="local">On this Mac ({counts.local})</option><option value="remote">Remote ({counts.total - counts.local})</option>{!readOnly && <option value="off">Off everywhere</option>}
                  </optgroup>
                </select><ChevronDown />
              </label>
            </div>
          </div>
          <div className="lo-result">
            <span role="status">{quantity(visible.length, 'service')} · {rows.length}{rows.length !== counts.total && ' of ' + counts.total} {counts.total === 1 ? 'server' : 'servers'}{selection.source && ' · ' + selection.source.label}</span>
            {(selection.query || selection.filter !== 'all' || selection.source || selection.view !== 'all') &&
              <button className="lo-link" onClick={() => choose(everything)}>Clear filters <X /></button>}
            <button className="lo-density" aria-pressed={compact} onClick={() => setCompact(value => !value)}><LayoutGrid size={15} />Compact</button>
          </div>
          <div ref={list} className="lo-tiles" data-compact={compact}>
            {visible.map(item => <ServiceTile key={item.id} stack={item} logins={logins} open={() => open(item.matches[0].name, item.id)} />)}
          </div>
          {!visible.length && <div className="lo-empty lo-card"><Search size={24} /><h2>{selection.view === 'attention' && !counts.attention ? 'No sign-ins need attention' : 'No matching servers'}</h2>
            <button className="lo-link" onClick={() => choose(everything)}>Show all servers <ArrowRight /></button></div>}
        </section>
      )}
    </div>
  );
}
