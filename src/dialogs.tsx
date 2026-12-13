import { AlertCircle, ArrowRight, Check, ChevronRight, Folder, LoaderCircle, Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { FolderOption } from './folder-options';
import { useHost } from './host';
import { quantity, submit, type AccessChange } from './manager';
import type { Picker } from './vault-setup';

function Dialog({ title, onClose, children, busy }: { title: string; onClose: () => void; children: ReactNode; busy: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog className="lo-dialog lo-card" ref={dialog} aria-labelledby="lo-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h2 id="lo-title">{title}</h2><button className="lo-close" aria-label="Close" disabled={busy} onClick={onClose}><X /></button></header>
    {children}
  </dialog>;
}

function FolderChoice({ option, review }: { option: FolderOption; review: (option: FolderOption) => void }) {
  const reason = option.parent ? (option.locked ? 'Off through ' : 'On through ') + option.parent :
    option.kind === 'everywhere' ? 'On everywhere' : option.kind === 'except' ? 'Excluded here' :
    option.kind === 'here' ? 'Enabled here' : null;
  return <button onClick={() => review(option)} disabled={option.locked}>
    <Folder /><span><b>{option.path.split('/').pop()}</b><small>{option.display}</small>
      {reason && <small className="lo-rule">{reason}</small>}
    </span>
    <b>{option.on ? 'On' : 'Off'}</b><span className="lo-switch" data-on={option.on} aria-hidden />
  </button>;
}

type AccessProps = { server: string; embedded: boolean; close: () => void; onChange: (change: AccessChange) => void };

export function AccessDialog({ server, embedded, close, onChange }: AccessProps) {
  const host = useHost();
  const [options, setOptions] = useState<FolderOption[] | null>(null);
  const [query, setQuery] = useState('');
  const [review, setReview] = useState<FolderOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    submit<{ options: FolderOption[] }>('folder-options', { server })
      .then(data => { if (live) setOptions(data.options); })
      .catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, [server, version]);

  async function chooseFolder() {
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const { folder } = await submit<{ folder?: string }>('choose-folder', {});
      if (!folder) return;
      const { options } = await submit<{ options: FolderOption[] }>('folder-options', { server });
      setOptions(options);
      const choice = options.find(option => option.path === folder);
      if (!choice || choice.locked) setError('This folder is unavailable or covered by another rule.');
      else if (choice.on) setError('This server already has access here.');
      else setReview(choice);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save(option: FolderOption) {
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const result = await submit<{ line: string }>('folder-switch', { server, folder: option.path, to: option.on ? 'off' : 'on' });
      setSaved(result.line);
      onChange({ server, line: result.line });
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
      setReview(null);
      setOptions(null);
      setVersion(current => current + 1);
      host.refresh();
    }
  }

  const term = query.trim().toLowerCase();
  const visible = options?.filter(option => option.display.toLowerCase().includes(term)) ?? [];
  const explicit = (option: FolderOption) => option.kind === 'here' || option.kind === 'except';
  const direct = visible.filter(explicit);
  const ordinary = visible.filter(option => !explicit(option) && !option.temporary);
  const temporary = visible.filter(option => !explicit(option) && option.temporary);
  const choice = (option: FolderOption) => <FolderChoice key={option.path} option={option} review={setReview} />;
  return <Dialog title={'Folder access · ' + server} onClose={close} busy={busy}>
    {review ? <>
      <p>Turn <strong>{server}</strong> {review.on ? 'off' : 'on'} for <strong>{review.display}</strong> and its subfolders?</p>
      {!!review.replaces.length && <div className="lo-note">
        This expands access beyond {review.replaces.join(', ')}. The broader rule replaces {quantity(review.replaces.length, 'narrower rule')}. Turning it off later won’t restore those rules.
      </div>}
      <p>This applies to agents connected through Loadout. Local servers pick up changes on their next start.</p>
      {review.on && <p>Folders no longer listed anywhere in the catalog may disappear from this picker.</p>}
      <footer><button className="lo-btn" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        <button className="lo-btn lo-primary" disabled={busy} onClick={() => void save(review)}>{busy ? 'Saving…' : review.on ? 'Turn off' : 'Turn on'}</button></footer>
    </> : <>
      <p>A folder includes its subfolders. {embedded ? 'Search also finds worktrees.' : 'Choose a folder to review access before saving.'}</p>
      <button className="lo-btn" disabled={busy} onClick={() => void chooseFolder()}><Folder />Choose another folder</button>
      <label className="lo-search"><Search /><input placeholder="Find a folder" aria-label="Find a folder" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {error && <p className="lo-note" role="alert">{error}</p>}
      {saved && <p role="status" className="lo-saved"><Check />{saved}</p>}
      {!options && !error && <p role="status">Looking up folders…</p>}
      {options && !visible.length && <p>{options.length ? 'No matching folders.' : 'No eligible folders found on this Mac.'}</p>}
      <div className="lo-choices lo-folder-list" key={term}>
        {!!direct.length && <><h3>Direct rules</h3>{direct.map(choice)}</>}
        {!!ordinary.length && <><h3>Folders</h3>{ordinary.map(choice)}</>}
        {!!temporary.length && <details open={!!term}><summary>Worktrees and temporary folders ({temporary.length})</summary>{temporary.map(choice)}</details>}
      </div>
      <footer><button className="lo-btn" onClick={close}>Done</button></footer>
    </>}
  </Dialog>;
}

type Choice = Picker['choices'][number];

export function VaultDialog({ close, saved }: { close: () => void; saved: (label: string) => void }) {
  const host = useHost();
  const [picker, setPicker] = useState<Picker | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [vault, setVault] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function step(choice?: Choice) {
    setBusy(true);
    setError('');
    try {
      if (vault) {
        await submit('vaults', { action: 'allow', key: vault.key });
        host.refresh();
        saved(vault.label);
      } else {
        const next = await submit<Picker>('vaults', choice ? { action: 'vaults', key: choice.key } : { action: 'accounts' });
        setAccount(choice?.label ?? null);
        setPicker(next);
      }
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setPicker(null);
    setAccount(null);
    setVault(null);
    setError('');
  }

  return <Dialog title={vault ? 'Review vault' : account ? 'Choose a vault' : picker ? 'Choose an account' : 'Add a 1Password vault'} onClose={close} busy={busy}>
    {!picker ? <>
      <p>Use the 1Password app on this Mac. A dedicated vault for MCP credentials makes it easier to separate work and personal accounts.</p>
      <ol>
        <li>Make sure 1Password CLI is installed.</li>
        <li>In 1Password, open Settings → Developer and enable integration with the CLI.</li>
        <li>Choose an account, then a vault. 1Password may ask you to unlock.</li>
      </ol>
      <p>Loadout lists accounts and vaults. It won’t read any items or passwords.</p>
    </> : <>
      {account && <p>{account}</p>}
      {vault ? <>
        <p>Allow <strong>{vault.label}</strong> as a source for this Mac’s MCP catalog?</p>
        <p>Any catalog reference to this vault will be eligible for manual refresh. Only referenced fields are copied after approval. Saving here does not read secrets, assign credentials or start a refresh.</p>
      </> : <>
        <p>{account ? 'Select one vault. You can add more later.' : 'Select an account to list its vaults. 1Password may ask you to unlock.'}</p>
        <div className="lo-choices">{picker.choices.map(choice => <button key={choice.key} disabled={busy || choice.allowed} onClick={() => picker.step === 'accounts' ? void step(choice) : setVault(choice)}>
          <span>{choice.label}</span>{choice.allowed ? <b>Already allowed</b> : <ChevronRight />}
        </button>)}</div>
      </>}
    </>}
    {error && <p role="alert" className="lo-note"><AlertCircle />{error}</p>}
    <footer>
      {picker && <button className="lo-btn" disabled={busy} onClick={() => { if (vault && !error) setVault(null); else reset(); }}>{vault && !error ? 'Back' : 'Start over'}</button>}
      {busy ? <span role="status"><LoaderCircle className="lo-spin" />{vault ? 'Saving…' : 'Waiting for 1Password…'}</span> : (!picker || (vault && !error)) &&
        <button className="lo-btn lo-primary" onClick={() => void step()}>{vault ? 'Allow vault' : 'Find accounts'}<ArrowRight /></button>}
    </footer>
  </Dialog>;
}
