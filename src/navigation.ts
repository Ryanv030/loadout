import { useSyncExternalStore } from 'react';

import { SERVER_NAME } from './servers';

// Loadout uses the browser's Back and Forward stack, including the Mac
// app's trackpad gestures. Keep filters and folder data out of the URL.
const changed = 'loadout:navigation';
const serverPrefix = '#server=';

export function loadoutView(hash: string, client = false) {
  if (hash === '#sources') return { panel: 'sources' as const, selected: null };
  const name = hash.startsWith(serverPrefix) ? hash.slice(serverPrefix.length) : '';
  if (client && /^[a-z0-9](?:[a-z0-9._-]|%20){0,79}$/i.test(name)) {
    return { panel: 'servers' as const, selected: name.replaceAll('%20', ' ') };
  }
  return { panel: 'servers' as const, selected: SERVER_NAME.test(name) ? name : null };
}

function subscribe(update: () => void) {
  // pushState and replaceState don't fire popstate or hashchange. A host
  // can also clear the fragment when reselecting the host navigation link.
  const afterNavigation = () => queueMicrotask(update);
  window.navigation?.addEventListener('currententrychange', afterNavigation);
  window.addEventListener('popstate', update);
  window.addEventListener('hashchange', update);
  window.addEventListener(changed, update);
  return () => {
    window.navigation?.removeEventListener('currententrychange', afterNavigation);
    window.removeEventListener('popstate', update);
    window.removeEventListener('hashchange', update);
    window.removeEventListener(changed, update);
  };
}

export function useLoadoutView(client = false) {
  return loadoutView(useSyncExternalStore(subscribe, () => window.location.hash, () => ''), client);
}

// A stack has one history entry, even when you switch members. A detail
// opened from a pasted URL may have an unrelated page behind it.
export function openView(server: string | null, fromGrid: boolean) {
  const { history, location } = window;
  const hash = server === null ? '#sources' : serverPrefix + encodeURIComponent(server);
  if (location.hash === hash) return;
  if (fromGrid) history.pushState({ loadoutFromGrid: true }, '', hash);
  else history.replaceState({ loadoutFromGrid: history.state?.loadoutFromGrid === true }, '', hash);
  window.dispatchEvent(new Event(changed));
}

export function returnToGrid() {
  const { history, location } = window;
  // A refresh after saving a folder or vault can replace history.state.
  // If that happened, only traverse to a known grid at the exact same URL.
  const nav = window.navigation;
  const previous = nav?.currentEntry && nav.entries()[nav.currentEntry.index - 1];
  const grid = location.origin + location.pathname + location.search;
  if (history.state?.loadoutFromGrid === true || previous?.url === grid) {
    history.back();
    return;
  }
  history.replaceState(null, '', location.pathname + location.search);
  window.dispatchEvent(new Event(changed));
}
