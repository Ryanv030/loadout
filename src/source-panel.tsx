import { Check, ChevronRight, KeyRound, LockKeyhole, Plus, Vault } from 'lucide-react';
import { useState } from 'react';

import { Machine } from './art';
import type { CatalogServerGroup } from './catalog';
import { VaultDialog } from './dialogs';
import { everything, quantity, type Selection } from './manager';
import { OnePasswordMark } from './marks';
import type { Sources } from './sources';

type Props = { sources: Sources; groups: CatalogServerGroup[]; catalogReady: boolean; choose: (selection: Selection) => void };

export function SourcePanel({ sources, groups, catalogReady, choose }: Props) {
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState('');
  const keys = groups.flatMap(group => group.rows).filter(row => row.keyRefs.length);
  return <div className="lo-workspace lo-sources">
    <section className="lo-card">
      <div className="lo-section">
        <header>
          <h2><OnePasswordMark />1Password</h2>
          <button className="lo-btn lo-primary" disabled={sources.unavailable} onClick={() => setAdding(true)}><Plus />Add vault</button>
        </header>
        <p>Choose which vaults your MCP catalog can use. Select a vault below to see the servers that reference it.</p>
        {saved && <p className="lo-saved" role="status"><Check />{saved} is allowed. Existing assignments are unchanged.</p>}
        {sources.unavailable && <p className="lo-note" role="alert">Can’t read the allowed vaults. Check the catalog settings file before adding a vault.</p>}
        {!catalogReady && <p className="lo-note" role="alert">Catalog unavailable. Assignments can’t be counted.</p>}
        {!sources.vaults.length && !sources.unavailable && <div className="lo-empty">
          <LockKeyhole /><h3>No vaults added yet</h3><p>Start with a dedicated vault for your MCP credentials. Add separate vaults for work and personal use if you like.</p>
        </div>}
        <div className="lo-source-rows">
          {sources.vaults.map((source, index) => <button key={index} disabled={!source.servers.length} onClick={() => choose({ ...everything, source })}>
            <span className="lo-icon" data-color="sky"><Vault /></span>
            <span><b>{source.label}</b><small>{catalogReady ? quantity(source.fields, 'field') + ' · ' + quantity(source.servers.length, 'server') : 'Assignments unknown'}</small></span>
            <span className="lo-status" data-state={source.allowed ? 'good' : 'sign-in'}><i />{source.allowed ? 'Allowed' : sources.unavailable ? 'Unknown' : 'Not allowed'}</span>
            {!!source.servers.length && <ChevronRight />}
          </button>)}
        </div>
      </div>
      <div className="lo-section">
        <header><h2><KeyRound />macOS Keychain</h2></header>
        <p>Direct references to Keychain items. Cached 1Password fields are counted under their vaults.</p>
        {catalogReady && <div className="lo-source-rows"><button disabled={!keys.length} onClick={() => choose({ ...everything, filter: 'keychain' })}>
          <span className="lo-icon" data-color="sand"><KeyRound /></span>
          <span><b>Direct credentials</b><small>{quantity(keys.length, 'server')}</small></span>{!!keys.length && <ChevronRight />}
        </button></div>}
      </div>
    </section>
    <aside className="lo-card">
      <div className="lo-hero"><div className="lo-kind"><LockKeyhole />Manual refresh</div><Machine vault /></div>
      <div className="lo-section">
        <h2>How keys reach a server</h2>
        <ol>
          <li><b>Allow a vault</b><p>Save its name and ID in your local catalog settings. This step reads no items.</p></li>
          <li><b>Assign specific fields</b><p>The catalog names each field a server needs. Adding a vault alone imports nothing. Assignments are still managed in the catalog file.</p></li>
          <li><b>Approve a refresh</b><p>The catalog’s manual refresh copies those fields into Keychain. Approval still happens in the terminal.</p></li>
        </ol>
        <p>Counts show configured references. Loadout doesn’t check the contents or freshness of keys.</p>
      </div>
    </aside>
    {adding && <VaultDialog close={() => setAdding(false)} saved={label => { setSaved(label); setAdding(false); }} />}
  </div>;
}
