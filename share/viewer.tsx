import '@fontsource-variable/nunito';
import '../app/globals.css';
import './viewer.css';

import { ArrowLeft, ChevronDown, CodeXml, FileJson, Funnel, Laptop, LayoutGrid, LockKeyhole, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { Machine, Mark, ServerIcon } from '../src/art';
import type { CatalogServerItem } from '../src/catalog';
import { everything, quantity, serverRows, serviceStacks, type Filter } from '../src/manager';
import { exampleWorkspace, idle, inspectClient, type Workspace } from '../src/preview';
import { ServerPicker, ServiceTile } from '../src/service-grid';
import { originLabel, serviceInfo, serviceName } from '../src/services';

const logins = { readOnly: true, data: idle, states: new Map() };
const sample = exampleWorkspace();
const tabs = [['all', 'All servers'], ['local', 'Local'], ['remote', 'Remote']] as const;

function Detail({ row }: { row: CatalogServerItem }) {
  const origin = row.origin;
  return <>
    <div className="lo-hero lo-banner">
      <ServerIcon rows={[row]} />
      <div className="lo-info">
        <h2>{serviceName(row)}</h2>
        <p>{serviceInfo(row)?.purpose}</p>
        <div className="lo-tags"><b>{row.local ? 'Runs locally' : 'Remote endpoint'}</b></div>
      </div>
      <Machine />
    </div>
    <div className="lo-facts">
      <section className="lo-card lo-section">
        <h3><CodeXml />Origin</h3>
        <div className="lo-fact"><b>{originLabel(row)}</b>
          {origin?.kind === 'provider' && <code>{origin.host}</code>}
          {origin?.kind === 'package' && <code>{origin.package}</code>}
        </div>
        <p>{origin?.kind === 'provider' ? 'The configured address matches a known provider host.' :
          origin?.kind === 'package' ? 'The package name matches a published connector. Loadout hasn’t verified the installed code.' :
          origin?.kind === 'script' ? 'The client points to a script on disk. The file doesn’t identify its author.' :
          'The name alone can’t identify the publisher. Check the configuration before enabling this server.'}</p>
      </section>
      <section className="lo-card lo-section">
        <h3><Laptop />Client name</h3>
        <div className="lo-fact"><code>{row.name}</code></div>
        <p>Your client uses this name to refer to the server. Multiple names can point to the same service.</p>
      </section>
      <section className="lo-card lo-section">
        <h3><LockKeyhole />Access</h3>
        <p>{row.tags.length ? row.tags.join(' and ') + ' listed. Values are hidden.' : 'No environment variables or request headers listed. The server may handle its own login.'}</p>
        <p>This preview never starts a server or tests your credentials.</p>
      </section>
    </div>
  </>;
}

function Viewer() {
  const [workspace, setWorkspace] = useState<Workspace>(sample);
  const [query, setQuery] = useState('');
  const [runtime, setRuntime] = useState<typeof tabs[number][0]>('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [compact, setCompact] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previous = useRef({ y: 0, id: '' });
  const session = useRef(0);
  const groups = workspace.catalog.status === 'ok' ? workspace.catalog.groups : [];
  const all = groups.flatMap(group => group.rows);
  const local = all.filter(row => row.local).length;
  const rows = serverRows(groups, idle, { ...everything, query, filter })
    .filter(row => runtime === 'all' || row.local === (runtime === 'local'));
  const stacks = serviceStacks(groups, rows);
  const visible = stacks.filter(stack => stack.matches.length);
  const active = selected === null ? null : all[selected];
  const stack = active && stacks.find(item => item.rows.includes(active));
  const demo = workspace === sample;

  useEffect(() => {
    function restore(event: PopStateEvent) {
      setSelected(event.state?.session === session.current ? event.state.index : null);
    }
    function shortcut(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === '/' && search.current && document.activeElement !== search.current) {
        event.preventDefault();
        search.current.focus();
      }
      if (event.key === 'Escape') {
        if (back.current) back.current.click();
        else setQuery('');
      }
    }
    window.addEventListener('popstate', restore);
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('popstate', restore);
      window.removeEventListener('keydown', shortcut);
    };
  }, []);

  useEffect(() => {
    if (selected !== null) {
      window.scrollTo(0, 0);
      back.current?.focus({ preventScroll: true });
    } else if (previous.current.id) {
      const tile = Array.from(document.querySelectorAll<HTMLButtonElement>('.lo-tile')).find(el => el.dataset.id === previous.current.id);
      tile?.focus({ preventScroll: true });
      window.scrollTo(0, previous.current.y);
    }
  }, [selected]);

  // Browser history stores only numeric positions. Never persist aliases,
  // search terms or any part of the file in the URL or history state.
  function open(row: CatalogServerItem, id: string) {
    const index = all.indexOf(row);
    const state = { session: session.current, index };
    if (selected === null) {
      previous.current = { y: window.scrollY, id };
      history.pushState(state, '');
    } else history.replaceState(state, '');
    setSelected(index);
  }
  function reset() {
    setQuery('');
    setRuntime('all');
    setFilter('all');
  }
  function show(next: Workspace) {
    session.current++;
    previous.current = { y: 0, id: '' };
    history.replaceState(null, '');
    setSelected(null);
    reset();
    setError('');
    setWorkspace(next);
    window.scrollTo(0, 0);
  }
  async function inspect(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      setError('Choose a JSON file up to 2 MB.');
      return;
    }
    setBusy(true);
    try {
      show(inspectClient(await file.text()));
    } catch {
      setError('Choose a JSON file with a nonempty mcpServers or servers object. Each entry needs a command or an HTTP(S) URL.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="lo-head">
      <h1><Mark />Loadout</h1>
      <span className="badge">Read-only preview</span>
      <div className="actions">
        {!demo && <button className="lo-btn" disabled={busy} onClick={() => show(sample)}>Close file</button>}
        <input hidden type="file" accept=".json,application/json" ref={input} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void inspect(file);
        }} />
        <button className="lo-btn lo-primary" disabled={busy} onClick={() => input.current?.click()}><FileJson />{busy ? 'Reading…' : demo ? 'Inspect a JSON file' : 'Choose another file'}</button>
      </div>
    </header>
    {error && <p className="lo-note" role="alert">{error}</p>}
    {active && stack ? <section className="lo-detail">
      <header className="lo-trail"><button className="lo-link" ref={back} onClick={() => history.back()}><ArrowLeft />Back to servers</button> / {workspace.label}</header>
      {stack.rows.length > 1 && <ServerPicker rows={stack.rows} active={active.name} logins={logins} select={name => open(stack.rows.find(row => row.name === name)!, stack.id)} />}
      <Detail row={active} />
    </section> : <>
      <div className="lo-hero lo-banner intro">
        <div className="lo-info">
          <h2>{demo ? 'Explore your MCP servers' : 'Your client configuration'}</h2>
          <p>{demo ? 'Start with the sample or inspect your own JSON file locally. Open Linear to compare two connections.' :
            'This file stays in your browser. Close it to return to the sample.'}</p>
          {!!workspace.skipped && <p role="status">{workspace.skipped} {workspace.skipped === 1 ? 'unsupported entry' : 'unsupported entries'} skipped.</p>}
        </div>
        <Machine />
      </div>
      <div className="lo-toolbar">
        <div className="lo-views">{tabs.map(([key, title]) =>
          <button key={key} aria-pressed={runtime === key} onClick={() => setRuntime(key)}>
            {title}<span>{key === 'all' ? all.length : key === 'local' ? local : all.length - local}</span>
          </button>)}</div>
        <div className="lo-tools">
          <div className="lo-search"><Search /><input type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} ref={search} aria-label="Search servers" placeholder="Search servers…" value={query} onChange={event => setQuery(event.target.value)} />
            {query ? <button aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus(); }}><X /></button> : <kbd>/</kbd>}</div>
          <label className="lo-select" data-active={filter !== 'all'}>
            <Funnel /><select aria-label="Filter by origin" value={filter} onChange={event => setFilter(event.target.value as Filter)}>
              <option value="all">All origins</option><option value="provider">Provider</option><option value="package">Packages</option>
              <option value="script">Scripts</option><option value="unknown">Unknown</option>
            </select><ChevronDown />
          </label>
        </div>
      </div>
      <div className="lo-result">
        <span role="status">{quantity(visible.length, 'service')} · {quantity(rows.length, 'server')}</span>
        {(query || runtime !== 'all' || filter !== 'all') && <button className="lo-link" onClick={reset}>Clear filters <X /></button>}
        <button className="lo-density" aria-pressed={compact} onClick={() => setCompact(!compact)}><LayoutGrid size={15} />Compact</button>
      </div>
      <div className="lo-tiles" data-compact={compact}>{visible.map(item =>
        <ServiceTile key={item.id} stack={item} logins={logins} open={() => open(item.matches[0], item.id)} />)}</div>
      {!visible.length && <div className="lo-empty lo-card"><Search /><h2>No matching servers</h2><button className="lo-link" onClick={reset}>Show all servers</button></div>}
    </>}
    <footer><LockKeyhole size={14} /> Files stay in this tab. No uploads, commands or login checks.</footer>
  </>;
}

createRoot(document.getElementById('root')!).render(<Viewer />);
