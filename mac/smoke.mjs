// Run the packaged main process and renderer under Electron with isolated
// fixture files. This harness and its fake picker never enter the archive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const load = createRequire(import.meta.url);

if (!process.versions.electron) {
  const home = mkdtempSync(join(tmpdir(), 'loadout-smoke-'));
  try {
    mkdirSync(join(home, 'Code/Example'), { recursive: true });
    const archive = resolve(import.meta.dirname, '../out/loadout/Loadout-darwin-' + process.arch, 'Loadout.app/Contents/Resources/app.asar');
    execFileSync(load('electron'), ['--use-mock-keychain', '--user-data-dir=' + join(home, 'data'), import.meta.filename, archive], {
      stdio: 'inherit', timeout: 45000,
      env: {
        HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', TMPDIR: tmpdir(),
        MCP_CATALOG_FILE: join(home, 'catalog.json'), MCP_CATALOG_THREADS_DIR: join(home, 'threads'),
        MCP_CATALOG_SETTINGS: join(home, 'settings.json'), MCP_CATALOG_BIN: join(home, 'fake'),
      },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} else {
  const { app, dialog, nativeTheme } = load('electron');
  const archive = process.argv.at(-1);
  const home = process.env.HOME;
  assert(home.startsWith(join(tmpdir(), 'loadout-smoke-')));
  assert.equal(process.env.MCP_CATALOG_FILE, join(home, 'catalog.json'));
  assert.equal(process.env.MCP_CATALOG_BIN, join(home, 'fake'));
  app.getAppPath = () => archive;
  app.dock?.hide();
  dialog.showOpenDialog = async (_, options) => ({
    filePaths: [join(home, options.properties.includes('openDirectory') ? 'Code/Example' : 'client.json')],
  });
  writeFileSync(join(home, 'client.json'), JSON.stringify({
    mcpServers: { 'Example One.2': { command: 'node', args: ['./omitted.js'], env: { OMITTED: 'omitted' } }, bad: null },
  }));
  app.once('browser-window-created', (_, win) => {
    win.setOpacity(0);
    win.setFocusable(false);
    const wc = win.webContents;
    wc.setBackgroundThrottling(false);
    const run = expression => wc.executeJavaScript(expression);
    let lastAction = 'open';
    const click = async label => {
      lastAction = label;
      const button = 'Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes(' + JSON.stringify(label) + ')&&!b.disabled)';
      await until('!!' + button);
      await run(button + '.click()');
    };
    async function until(expression) {
      for (let i = 0; i < 100; i++) {
        await pause(75);
        if (await run(expression)) return;
      }
      throw Error('Timed out waiting for ' + expression);
    }
    const wait = label => until('document.body.innerText.includes(' + JSON.stringify(label) + ')');
    const post = route => run('fetch("/api/mcp/' + route + '",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(r=>r.status)');
    async function close() {
      await click('Close workspace');
      await wait('Explore a sample');
      assert.equal(wc.navigationHistory.length(), 1);
      assert.equal(await post('refresh'), 403);
    }
    wc.once('did-finish-load', async () => {
      try {
        nativeTheme.themeSource = 'light';
        await wait('Explore a sample');
        await click('Open my catalog');
        await wait('No catalog found');
        await click('Explore a sample');
        await wait('Sample workspace');
        await until('document.images.length>5 && [...document.images].every(i=>i.naturalWidth>0)');
        for (const path of ['sign-ins', 'folder-switch', 'vaults', 'sign-in']) assert.equal(await post(path), 403);
        await click('Analytics');
        await wait('Folder access');
        await run('window.dispatchEvent(new WheelEvent("wheel",{deltaX:-200}))');
        await wait('All servers');
        await close();
        await click('Inspect a client file');
        await wait('1 skipped');
        await run('document.querySelector(".lo-tile").click()');
        await wait('Folder access');
        assert.equal(await run('document.body.innerText.includes("omitted")'), false);
        await close();

        symlinkSync(resolve(import.meta.dirname, '../engine/bin/mcp-catalog'), join(home, 'fake'));
        await click('Create my catalog');
        await wait('Loadout Clock');
        await click('Loadout Clock');
        await wait('Edit access');
        await click('Edit access');
        await until('document.querySelector(".lo-folder-list button")?.innerText.includes("Example")');
        await run('document.querySelector(".lo-folder-list button").click()');
        await wait('Turn off');
        await click('Turn off');
        await until('!!document.querySelector(".lo-saved")');
        const clock = () => JSON.parse(readFileSync(join(home, 'catalog.json'), 'utf8')).servers['loadout-clock'];
        assert.deepEqual(clock().on, []);
        await click('Choose another folder');
        await wait('Turn on');
        await click('Turn on');
        await until('!!document.querySelector(".lo-saved")');
        assert.equal(clock().on.length, 1);
        await click('Done');
        await close();
        await click('Create my catalog');
        await wait('A catalog already exists');
        unlinkSync(join(home, 'fake'));

        nativeTheme.themeSource = 'dark';
        writeFileSync(join(home, 'catalog.json'), JSON.stringify({
          version: 1, servers: { alpha: { remote: { url: 'https://mcp.linear.app/mcp' }, login: { kind: 'sign-in' }, on: ['~/Code/Example'] } },
        }));
        await click('Open my catalog');
        await wait('Install mcp-catalog');
        assert.equal(await post('sign-ins'), 403);
        await close();
        writeFileSync(join(home, 'fake'), '#!/bin/sh\n[ "$1" = probe ] && echo "alpha  ok  2 tools  5 ms" && echo "1 of 1 answered."\n', { mode: 0o700 });
        await click('Open my catalog');
        await wait('My catalog');
        await until('fetch("/api/mcp/sign-ins").then(r=>r.json()).then(s=>s.states?.[0]?.state==="good")');
        await run('document.dispatchEvent(new Event("visibilitychange"))');
        await until('document.querySelector(".lo-status")?.textContent.includes("Signed in")');
        await click('Linear');
        await wait('Edit access');
        await click('Edit access');
        await until('document.querySelector(".lo-dialog")?.innerText.includes("Example")');
        assert.equal(await post('refresh'), 200);
        console.log('Loadout Mac preview passed all workspace checks.');
        app.exit(0);
      } catch (error) {
        console.error(lastAction, error.message);
        app.exit(1);
      }
    });
  });
  load(join(archive, 'main.cjs'));
}
