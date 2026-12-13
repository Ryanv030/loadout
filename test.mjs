import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'loadout-engine-'));
try {
  for (const name of ['catalog', 'browser', 'thread', 'folder', 'scope', 'client', 'keys', 'discovery', 'antigravity', 'network', 'init']) {
    execFileSync(process.execPath, ['test/' + name + '-check.ts'], {
      cwd: join(import.meta.dirname, 'engine'), stdio: 'inherit', timeout: 90000,
      env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir() },
    });
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
