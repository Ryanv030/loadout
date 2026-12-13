export function tilde(home: string, path: string): string {
  const h = home.replace(/\/+$/, '');
  if (path === h) return '~';
  return path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

export type CatalogPaths = { catalog: string; threads: string };

// Where mcp-catalog keeps its files, with the same two overrides it reads.
export function catalogPaths(home: string, env: Record<string, string | undefined>): CatalogPaths {
  const root = `${home.replace(/\/+$/, '')}/.mcp-catalog`;
  // `??`, as mcp-catalog reads them: an override set to nothing is not the default, it is a path that
  // is not there, so the card is empty and the route refuses instead of using the real files.
  return { catalog: env.MCP_CATALOG_FILE ?? `${root}/catalog.json`, threads: env.MCP_CATALOG_THREADS_DIR ?? `${root}/threads` };
}
