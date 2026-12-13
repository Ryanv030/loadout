import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadoutView, openView, returnToGrid } from './navigation';

const base = 'http://localhost:4370/mcp?thread=example';

function host(hash = '', previous?: string) {
  const location = new URL(base + hash);
  const history = {
    state: null as unknown,
    pushState: vi.fn(move),
    replaceState: vi.fn(move),
    back: vi.fn(),
  };
  function move(state: unknown, _title: string, path: string) {
    history.state = state;
    location.href = new URL(path, location).href;
  }
  const navigation = previous && { currentEntry: { index: 1 }, entries: () => [{ url: previous }] };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location, history, navigation }));
  return { history, location };
}

describe('Loadout history', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pushes once for a stack, replaces members and pops back to the original grid', () => {
    const { history, location } = host();
    openView('team', true);
    expect(location.href).toBe(base + '#server=team');
    expect(loadoutView(location.hash).selected).toBe('team');
    openView('team-personal', false);
    openView('team-personal', false);
    expect(location.href).toBe(base + '#server=team-personal');
    expect(history.pushState).toHaveBeenCalledTimes(1);
    expect(history.replaceState).toHaveBeenCalledTimes(1);
    returnToGrid();
    expect(history.back).toHaveBeenCalledOnce();
  });

  it('keeps Sources one step away from the grid', () => {
    const { history, location } = host();
    openView('demo', true);
    openView(null, false);
    expect(loadoutView(location.hash)).toEqual({ panel: 'sources', selected: null });
    expect(history.pushState).toHaveBeenCalledOnce();
    returnToGrid();
    expect(history.back).toHaveBeenCalledOnce();
  });

  it('avoids a duplicate grid after a refresh replaced the history marker', () => {
    const { history } = host('#server=demo', base);
    returnToGrid();
    expect(history.back).toHaveBeenCalledOnce();
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it.each([undefined, 'http://localhost:4370/skills', base + '-other'])('keeps a direct link in Loadout with previous page %s', previous => {
    const { history, location } = host('#server=demo', previous);
    openView('second', false);
    returnToGrid();
    expect(location.href).toBe(base);
    expect(history.back).not.toHaveBeenCalled();
  });

  it('ignores unrelated fragments and malformed aliases', () => {
    for (const hash of ['#server=', '#server=bad/name', '#other', '#server=demo&extra', '#server=%ZZ']) {
      expect(loadoutView(hash)).toEqual({ panel: 'servers', selected: null });
    }
  });
});
