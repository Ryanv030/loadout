import { useEffect, useRef, useState } from 'react';

import type { SignInStates } from './sign-ins';
import { asStates, nextWaits, pollEvery, signInSummary, stateMap, type Waits } from './sign-ins-view';

function refusalText(status: number, body: unknown): string {
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof error === 'string' && error.trim() ? error : `Loadout answered ${status}`;
}

async function requestSignIn(server: string) {
  try {
    const res = await fetch('/api/mcp/sign-in', {
      signal: AbortSignal.timeout(10_000),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server }),
      credentials: 'same-origin',
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) return refusalText(res.status, json);
    return null;
  } catch {
    return 'Could not reach Loadout. Check the connection and try again.';
  }
}

export function useLogins(initialSignIns: SignInStates, readOnly = false) {
  const [data, setData] = useState(initialSignIns);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [recheckError, setRecheckError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [checkingNow, setCheckingNow] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(initialSignIns);
  const waits = useRef<Waits>({});
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    if (readOnly) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Only the newest read may change the page: a slow older one is dropped.
    let asked = 0;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(read, pollEvery(latest.current, waits.current));
    };
    const read = async () => {
      const mine = ++asked;
      let next: SignInStates | null = null;
      try {
        // A read that hangs is given up after 10 seconds, so the page keeps asking.
        const res = await fetch('/api/mcp/sign-ins', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
        if (res.ok) next = asStates(await res.json());
      } catch {
        // the app is restarting: keep what the page has
      }
      if (!live || mine !== asked) return;
      const t = Date.now();
      if (next) {
        latest.current = next;
        waits.current = nextWaits(waits.current, next, t);
        setData(next);
      }
      setNow(t);
      schedule();
    };
    const visible = () => {
      if (document.visibilityState === 'visible') void read();
      else clearTimeout(timer);
    };
    kick.current = schedule;
    schedule();
    document.addEventListener('visibilitychange', visible);
    return () => {
      live = false;
      kick.current = () => {};
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [readOnly]);

  async function startSignIn(name: string) {
    setBusy(name);
    setErrors((e) => {
      const rest = { ...e };
      delete rest[name];
      return rest;
    });
    const error = await requestSignIn(name);
    setBusy(null);
    if (error) {
      setErrors((e) => ({ ...e, [name]: error }));
      return;
    }
    const next: SignInStates = { ...latest.current, signingIn: [...new Set([...latest.current.signingIn, name])] };
    latest.current = next;
    waits.current = { ...waits.current, [name]: null };
    setData(next);
    kick.current();
  }

  async function triggerRecheck() {
    setCheckingNow(true);
    setRecheckError(null);
    try {
      const res = await fetch('/api/mcp/sign-ins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setRecheckError(refusalText(res.status, json));
      } else {
        const next = asStates(json);
        if (!next) {
          setRecheckError('Could not read the sign-in check. Try again.');
        } else {
          latest.current = next;
          setData(next);
          setNow(Date.now());
          kick.current();
        }
      }
    } catch {
      setRecheckError('Could not reach Loadout. Check the connection and try again.');
    } finally {
      setCheckingNow(false);
    }
  }

  const summary = signInSummary(data, now);
  return { readOnly, data, summary, states: stateMap(data), busy, startSignIn, errors, recheckError, checkingNow, triggerRecheck };
}

export type Logins = ReturnType<typeof useLogins>;
