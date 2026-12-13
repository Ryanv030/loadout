import '@fontsource-variable/nunito';
import '../app/globals.css';
import './welcome.css';

import { ArrowRight, FileJson, FolderOpen, FolderPlus, Layers, LockKeyhole } from 'lucide-react';
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { Machine, Mark } from '../src/art';
import { HostContext, useHost } from '../src/host';
import type { Workspace } from '../src/preview';
import { ServerList } from '../src/server-list';
import { swipeReader } from '../src/swipe';

const choices = [
  { mode: 'create', icon: FolderPlus, title: 'Create my catalog', text: 'Choose a project folder for a local clock tool. No accounts needed. Your agent settings stay unchanged.' },
  { mode: 'catalog', icon: FolderOpen, title: 'Open my catalog', text: 'Open a trusted ~/.mcp-catalog/catalog.json and check browser sign-ins.' },
  { mode: 'file', icon: FileJson, title: 'Inspect a client file', text: 'Choose a JSON file with mcpServers or servers. Read only. No commands run or sign-ins checked.' },
  { mode: 'sample', icon: Layers, title: 'Explore a sample workspace', text: 'Try the server grid and explore connections with example data. No setup required.' },
];

function Desktop() {
  const { Link } = useHost();
  const [workspace, setWorkspace] = useState<Workspace>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const current = useRef(0);

  async function request(action: 'open' | 'close' | 'refresh', mode?: string) {
    const id = ++current.current;
    setBusy(mode || action);
    setError('');
    try {
      const response = await fetch('/api/mcp/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }),
      });
      if (response.status === 204) return;
      const result = await response.json();
      if (id !== current.current) return;
      if (!response.ok) {
        setError(result.error || 'Could not open this workspace.');
        return;
      }
      if (action === 'close') {
        history.replaceState(null, '', '/');
        setWorkspace(undefined);
        window.scrollTo(0, 0);
        return;
      }
      setWorkspace(result);
    } catch {
      if (id === current.current) setError('Could not reach Loadout. Quit and reopen the app.');
    } finally {
      if (id === current.current) setBusy('');
    }
  }

  if (!workspace) return <section className="lo welcome">
    <div className="welcome-card">
      <div className="welcome-head">
        <h1><Mark />Loadout</h1>
        <p>Manage your MCP servers on this Mac.</p>
        <Machine />
      </div>
      <div className="welcome-actions">
        {choices.map(({ mode, icon: Icon, title, text }) =>
          <button key={mode} disabled={!!busy} onClick={() => void request('open', mode)}>
            <span><Icon size={21} /></span>
            <span><strong>{busy === mode ? 'Opening…' : title}</strong>{text}</span>
            <ArrowRight size={18} />
          </button>)}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
    <p className="welcome-foot"><LockKeyhole size={13} />Mac beta · No Loadout account required</p>
  </section>;

  return <div className="workspace">
    <div className="lo workspace-bar">
      <span>{workspace.label}{workspace.readOnly && ' · Read only'}{!!workspace.skipped && ' · ' + workspace.skipped + ' skipped'}</span>
      <button className="lo-btn" disabled={!!busy} onClick={() => void request('close')}>Close workspace</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <HostContext.Provider value={{ Link, refresh: () => void request('refresh') }}>
      <ServerList {...workspace} />
    </HostContext.Provider>
  </div>;
}

const swipe = swipeReader();
window.addEventListener('wheel', event => {
  if (event.ctrlKey || event.shiftKey || event.defaultPrevented) return;
  const taken = event.composedPath().some(el => el instanceof HTMLElement &&
    el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX));
  const result = swipe({ dx: event.deltaX, dy: event.deltaY, at: event.timeStamp, taken: taken || !!document.querySelector('dialog[open]') });
  if (result) event.preventDefault();
  if (result === 'back') history.back();
  if (result === 'forward') history.forward();
}, { passive: false });

createRoot(document.getElementById('root')!).render(<Desktop />);
