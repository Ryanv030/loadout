import { ArrowUpRight, CodeXml, Copy, Folder, FolderCog, Globe2, KeyRound, Laptop, LockKeyhole, Monitor, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { Machine, ServerIcon } from './art';
import type { CatalogServerItem, PlacementFolder } from './catalog';
import { AccessDialog } from './dialogs';
import { useHost } from './host';
import type { AccessChange } from './manager';
import { OnePasswordMark } from './marks';
import { Connection } from './service-grid';
import { authentication, originLabel, serviceInfo, serviceName } from './services';
import { TRY_WORDS } from './sign-ins-view';
import type { Sources } from './sources';
import type { Logins } from './use-logins';

type ServerProps = { row: CatalogServerItem; logins: Logins };

function OriginDetails({ row }: { row: CatalogServerItem }) {
  const { origin } = row;
  return <section className="lo-card lo-section">
    <h3><CodeXml />Origin</h3>
    <div className="lo-fact"><b>{originLabel(row)}</b>
      {origin?.kind === 'provider' && <code>{origin.host}</code>}
      {origin?.kind === 'package' && <code>{origin.package}</code>}
    </div>
    {origin?.kind === 'provider' && <p>The configured address matches a known {origin.provider} host.</p>}
    {origin?.kind === 'script' && <p>This entry runs a script from disk. The catalog doesn’t say who wrote it.</p>}
    {!origin && <p>Loadout doesn’t recognize this {row.local ? 'launcher' : 'endpoint'}. The server name alone can’t identify its author.</p>}
    {origin?.kind === 'package' && (origin.package === 'analytics-mcp' ? <>
      <p>The package name matches Google’s official Analytics connector. It runs on your Mac and queries Google. Loadout hasn’t verified the installed copy.</p>
      <a className="lo-link" href="https://github.com/googleanalytics/google-analytics-mcp" target="_blank" rel="noreferrer">Google’s source code <ArrowUpRight /></a>
    </> : <p>The configured package name matches one published by {origin.provider}. Loadout hasn’t verified the installed copy.</p>)}
    <div className="lo-alias"><small>{row.placement.kind === 'client' ? 'Client name' : 'Catalog name'}</small><code>{row.name}</code></div>
    <p>This is the name agents use for the server. It’s set in your {row.placement.kind === 'client' ? 'client configuration' : 'catalog'}.</p>
  </section>;
}

function AnalyticsAccess({ file, name }: { file: boolean; name: string }) {
  const prompt = 'Use the ' + name + ' MCP server’s get_account_summaries tool to list the Google Analytics accounts and properties I can access. Show names only.';
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return <>
    <p>{file ? 'Google reads credentials from a file on this Mac. Loadout never opens it.' : 'This package uses Google Application Default Credentials. The catalog doesn’t specify a credentials file that Loadout recognizes.'} Google handles access outside Loadout.</p>
    <h3>Property access</h3>
    <p>Loadout hasn’t checked which properties this login can access. Each report selects its own property.</p>
    <details className="lo-related"><summary>How to check access</summary>
      <p>Use this prompt in a connected agent. It requests account and property names only.</p>
      <p>{prompt}</p>
      <button className="lo-btn" onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setFailed(false);
          setCopied(true);
        } catch {
          setCopied(false);
          setFailed(true);
        }
      }}><Copy />{copied ? 'Copied' : 'Copy prompt'}</button>
      {failed && <p role="status">Select the prompt above to copy it manually.</p>}
    </details>
  </>;
}

function Locations({ folders, path }: { folders: PlacementFolder[]; path?: string }) {
  const { Link } = useHost();
  return <ul className="lo-locations">{folders.map(folder => <li key={folder.path}>
    {path && folder.linked ? <Link href={path + '?folder=' + encodeURIComponent(folder.path)}><Folder />{folder.display}<ArrowUpRight /></Link>
      : <span><Folder />{folder.display}</span>}
  </li>)}</ul>;
}

type Props = ServerProps & { sources: Sources; foldersPath?: string; onChange: (change: AccessChange) => void; reveal: (name: string) => void };
export function Inspector({ row, logins, sources, foldersPath, onChange, reveal }: Props) {
  const { Link } = useHost();
  const [editing, setEditing] = useState(false);
  const { data, busy, states, errors } = logins;
  const { name, placement } = row;
  const state = states.get(name);
  const down = state === 'down';
  const canSignIn = state === 'never' || state === 'sign-in';
  const opening = data.signingIn.includes(name);
  const lastTry = Object.hasOwn(data.lastTry, name) ? data.lastTry[name] : null;
  const hint = Object.hasOwn(data.hints, name) ? data.hints[name] : null;
  const vaults = sources.vaults.filter(source => source.servers.includes(name));
  const service = serviceInfo(row);
  const hasKeys = !!(row.onePassword || row.keyRefs.length);
  const analytics = row.origin?.kind === 'package' && row.origin.package === 'analytics-mcp' ? row.origin : null;
  const editable = !logins.readOnly && placement.kind !== 'unknown' && placement.kind !== 'client';
  return <>
    <div className="lo-hero lo-banner">
      <ServerIcon rows={[row]} />
      <div className="lo-info">
        <h2>{serviceName(row)}</h2>
        {service ? <p>{service.purpose}</p> : row.group && <p>{row.group}</p>}
        <div className="lo-tags">
          <b>{row.local ? <Laptop /> : <Globe2 />}{row.local ? 'Runs on this Mac' : 'Runs remotely'}</b>
          {row.tags.map((tag, index) => <span key={index}>{tag}</span>)}
        </div>
      </div>
      <Machine warning={down || state === 'sign-in'} />
    </div>
    <div className="lo-facts">
      <OriginDetails row={row} />
      <div className="lo-card">
        {row.signIn && <section className="lo-section">
          <header><h3><Monitor />Your account</h3><Connection row={row} logins={logins} /></header>
          <p>Browser sign-in (OAuth) authorizes the account you select. The sign-in check doesn’t identify that account.</p>
          {opening && <p role="status">Complete the sign-in in your browser. Loadout will check again.</p>}
          {!logins.readOnly && !opening && canSignIn && <>
            {lastTry && <p role="status">{TRY_WORDS[lastTry]}</p>}
            {hint && <p>{hint}</p>}
            <button className="lo-btn lo-primary" disabled={busy !== null || data.signingIn.length > 0} onClick={() => void logins.startSignIn(name)}>
              {busy === name ? 'Opening…' : state === 'never' ? 'Sign in' : 'Sign in again'}<ArrowUpRight />
            </button>
            {!!data.signingIn.length && <p>Finish the open sign-in first.</p>}
          </>}
          {!logins.readOnly && down && <><p>This server didn’t answer the last check. Your saved login is unchanged.</p>
            <button className="lo-btn" disabled={logins.checkingNow || logins.summary.checking} onClick={() => void logins.triggerRecheck()}><RefreshCw />Check again</button></>}
          {Object.hasOwn(errors, name) && <p className="lo-note" role="alert">{errors[name]}</p>}
        </section>}
        {!row.signIn && !hasKeys && <section className="lo-section">
          <h3><LockKeyhole />Authentication</h3>
          {placement.kind === 'client' ? <p>This preview doesn’t check logins or display client credentials.</p> : analytics ? <>
            <div className="lo-fact"><b>{authentication(row)}</b></div>
            <AnalyticsAccess name={name} file={!!analytics.googleFile} />
          </> : <><div className="lo-fact"><b>No login listed</b></div>
            <p>The catalog lists no browser sign-in or recognized key. This server may handle its own access or need no login.</p></>}
        </section>}
        {hasKeys && <section className="lo-section">
          <header><h3><LockKeyhole />{row.signIn ? 'App credentials' : row.local ? 'Access keys' : 'API key'}</h3></header>
          {row.signIn ? <p>The client ID and secret identify the app during sign-in. Your browser login chooses the account.</p> :
            <p>Loadout can see where the key comes from. It hasn’t checked the key or which account it opens.</p>}
          {row.onePassword && <div className="lo-credential"><OnePasswordMark /><div><b>1Password</b>
            {vaults.map(source => <div key={source.label}>
              <p>Vault · {source.label}{!source.allowed && (sources.unavailable ? ' · Check settings' : ' · Not allowed')}</p>
              {source.servers.length > 1 && <details className="lo-related">
                <summary>{source.servers.length - 1} other {source.servers.length === 2 ? 'server uses' : 'servers use'} this vault</summary>
                {source.servers.filter(server => server !== name).map(server =>
                  <button className="lo-link" key={server} onClick={() => reveal(server)}>{server}</button>)}
              </details>}
            </div>)}
            <details className="lo-related"><summary>How refresh works</summary>
              <p>A manual refresh copies the assigned fields from 1Password to macOS Keychain. The server reads the copy. Refresh again after changing a field in 1Password.</p>
            </details></div></div>}
          {!!row.keyRefs.length && <div className="lo-credential"><KeyRound /><div><b>macOS Keychain</b>{row.keyRefs.map(pointer => <p key={pointer}>{pointer}</p>)}</div></div>}
        </section>}
      </div>
      <section className="lo-card lo-section">
        <header><h3><Folder />Folder access</h3>{editable && <button className="lo-link" onClick={() => setEditing(true)}><FolderCog />Edit access</button>}</header>
        {placement.kind === 'everywhere' && <p>Enabled everywhere{placement.except.length ? ' except the folders below.' : '.'}</p>}
        {placement.kind === 'off' && <p>Off in every folder.</p>}
        {placement.kind === 'client' && <p>The client determines where this server runs. Loadout hasn’t changed its access.</p>}
        {placement.kind === 'unknown' && <p>Custom rule. Open the catalog to review it.</p>}
        {placement.kind === 'folders' && <><p>Agents can use this server in these folders and their subfolders.</p><Locations folders={placement.folders} path={foldersPath} /></>}
        {'except' in placement && !!placement.except.length && <>
          {placement.kind === 'folders' && <p>Off in these folders and their subfolders</p>}
          <Locations folders={placement.except} path={foldersPath} />
        </>}
        {foldersPath && <Link className="lo-link" href={foldersPath}>Manage folders <ArrowUpRight /></Link>}
        {editing && <AccessDialog server={name} onChange={onChange} embedded={!!foldersPath} close={() => setEditing(false)} />}
      </section>
    </div>
  </>;
}
