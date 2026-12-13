import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { backend } from '../mac/backend';
import { loadoutView } from './navigation';
import { inspectClient } from './preview';

describe('Mac preview workspaces', () => {
  it('projects only names, recognized origins and presence of env or headers', () => {
    const workspace = inspectClient(JSON.stringify({ mcpServers: {
      'Example One.2': { command: 'node', args: ['./omitted.js'], env: { OMITTED: 'omitted' } },
      tracker: { url: 'https://mcp.linear.app/omitted?id=omitted', headers: { omitted: 'omitted' } },
      invalid: { url: 'https://' }, both: { command: 'omitted', url: 'https://example.com' },
      'omitted/unsafe': { command: 'omitted' },
    } }));
    expect(workspace).toMatchObject({ readOnly: true, skipped: 3, catalog: { groups: [{ rows: [
      { name: 'Example One.2', tags: ['Environment variables'], origin: { kind: 'script' } },
      { name: 'tracker', tags: ['Request headers'], origin: { provider: 'Linear' } },
    ] }] } });
    expect(JSON.stringify(workspace)).not.toMatch(/omitted/i);
    expect(loadoutView('#server=Example%20One.2', true).selected).toBe('Example One.2');
    expect(loadoutView('#server=Example%20One.2').selected).toBeNull();
  });

  it('requires a native file selection and refuses empty or oversized inputs and symlinks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loadout-config-'));
    try {
      let selected: string | undefined;
      const handle = backend(async () => selected);
      const open = () => handle('open', 'POST', { mode: 'file', path: 'ignored' });
      expect((await open()).status).toBe(204);
      const path = join(dir, 'client.json');
      selected = path;
      await writeFile(path, '{"servers":{}}');
      expect((await open()).status).toBe(400);
      const config = '{"servers":{"example":{"command":"example"}}}';
      await writeFile(path, config + ' '.repeat(2 * 1024 * 1024));
      expect((await open()).status).toBe(400);
      await writeFile(path, config);
      expect(await (await open()).json()).toMatchObject({ readOnly: true, label: 'Client file' });
      expect((await handle('folder-switch', 'POST', {})).status).toBe(403);
      selected = join(dir, 'link.json');
      await symlink(path, selected);
      expect((await open()).status).toBe(400);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps catalog actions behind an explicit live session', async () => {
    const handle = backend(async () => undefined);
    for (const action of ['close', 'open', 'close']) {
      expect((await handle(action, 'POST', { mode: 'sample' })).ok).toBe(true);
      for (const path of ['sign-ins', 'sign-in', 'refresh', 'folder-options', 'folder-switch', 'vaults']) {
        expect((await handle(path, 'POST', {})).status).toBe(403);
      }
      expect((await handle('sign-ins', 'GET', null)).ok).toBe(false);
    }
  });
});
