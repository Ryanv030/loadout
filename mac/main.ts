import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { app, BrowserWindow, dialog, Menu, protocol, session, shell } from 'electron';

import { backend } from './backend';

// Chromium can omit Origin on same-scheme POSTs. Only our window knows
// this per-launch hostname and uses the isolated in-memory session.
const origin = 'loadout://' + randomUUID() + '.app';
protocol.registerSchemesAsPrivileged([{ scheme: 'loadout', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }]);

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff',
};
const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const refuse = () => new Response(null, { status: 403 });
let win: BrowserWindow | undefined;

async function start() {
  process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');
  const local = session.fromPartition('loadout');
  local.setPermissionRequestHandler((_web, _permission, reply) => reply(false));
  local.setPermissionCheckHandler(() => false);
  const handle = backend(async () => {
    if (!win) return;
    const result = await dialog.showOpenDialog(win, {
      title: 'Inspect MCP configuration', buttonLabel: 'Inspect',
      properties: ['openFile'], filters: [{ name: 'JSON files', extensions: ['json'] }],
    });
    return result.filePaths[0];
  }, async () => {
    if (!win) return;
    const result = await dialog.showOpenDialog(win, {
      title: 'Select a project folder', buttonLabel: 'Choose folder', properties: ['openDirectory'],
    });
    return result.filePaths[0];
  });
  local.protocol.handle('loadout', async request => {
    try {
      const url = new URL(request.url);
      if (url.protocol + '//' + url.host !== origin || url.username || url.password) return refuse();
      const route = /^\/api\/mcp\/([a-z-]+)$/.exec(url.pathname);
      if (route) {
        if (request.method === 'GET' && route[1] === 'sign-ins') return await handle('sign-ins', 'GET', null);
        const source = request.headers.get('origin');
        if (request.method !== 'POST' || (source !== null && source !== origin) ||
            request.headers.get('content-type') !== 'application/json') return refuse();
        const response = await handle(route[1], 'POST', await request.json());
        if (route[1] === 'close') win?.webContents.navigationHistory.clear();
        return response;
      }
      if (request.method !== 'GET') return refuse();
      const index = url.pathname === '/';
      const file = index ? 'index.html' : url.pathname.slice(1);
      const type = types[extname(file)];
      if (!type || (!index && !/^assets\/[\w.-]+$/.test(file))) return refuse();
      if (index) await handle('close', 'POST', {});
      const bytes = await readFile(join(app.getAppPath(), 'ui', file));
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': type, 'Content-Security-Policy': policy, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      } });
    } catch {
      return Response.json({ error: 'Could not complete that request. Please try again.' }, { status: 500 });
    }
  });
  win = new BrowserWindow({
    title: 'Loadout', width: 1100, height: 808, minWidth: 690, minHeight: 580, show: false,
    webPreferences: { session: local, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  const contents = win.webContents;
  contents.on('will-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://github.com/googleanalytics/google-analytics-mcp') void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-finish-load', () => contents.navigationHistory.clear());
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' },
    { label: 'Go', submenu: [
      { label: 'Back', accelerator: 'Cmd+[', click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', accelerator: 'Cmd+]', click: () => contents.navigationHistory.goForward() },
    ] },
    { role: 'windowMenu' },
  ]));
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => { win = undefined; });
  await win.loadURL(origin + '/');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { win?.show(); win?.focus(); });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(start);
}
