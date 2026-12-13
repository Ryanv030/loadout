// Antigravity adapter and sync tests. Everything runs against throwaway scratch folders and a throwaway
// catalog and Keychain name: no real config file, real catalog or real login is ever touched.
//   node test/antigravity-check.ts
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const box = realpathSync(mkdtempSync(join(tmpdir(), 'mca-')));
process.env.MCP_CATALOG_KC_SERVICE = 'mcp-catalog-test';
process.env.MCP_CATALOG_FILE = join(box, 'data', 'catalog.json');
process.env.MCP_CATALOG_THREADS_DIR = join(box, 'threads');
process.env.CLAUDE_CONFIG_DIR = join(box, 'claude');
process.env.CODEX_HOME = join(box, 'codex');
const agyGlobal = join(box, 'agy-global');
const agyT3 = join(box, 'agy-t3');
process.env.ANTIGRAVITY_CONFIG_DIR = `${agyGlobal}:${agyT3}`;

const { Antigravity, antigravityFiles, parseAntigravityJson } = await import('../src/adapters/antigravity.ts');
const { buildListing, printListing } = await import('../src/list.ts');
const { apply, makePlan, printPlan } = await import('../src/sync.ts');
const { loadCatalog } = await import('../src/catalog.ts');

const bin = fileURLToPath(new URL('../bin/', import.meta.url));
let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

try {
  // ---- 1. file discovery under a scratch home (global + T3 provider instances + symlink dedup) ----
  const fakeHome = join(box, 'home');
  const p1 = join(fakeHome, '.t3', 'userdata', 'providers', 'antigravity', 'aaa111', 'config');
  const p2 = join(fakeHome, '.t3', 'userdata', 'providers', 'antigravity', 'bbb222', 'config');
  const globalCfg = join(fakeHome, '.gemini', 'config');
  mkdirSync(globalCfg, { recursive: true });
  mkdirSync(p1, { recursive: true });
  mkdirSync(p2, { recursive: true });
  writeFileSync(join(globalCfg, 'mcp_config.json'), '');
  writeFileSync(join(p1, 'mcp_config.json'), '');
  symlinkSync(join(globalCfg, 'mcp_config.json'), join(p2, 'mcp_config.json'));

  const found = antigravityFiles(fakeHome);
  check(
    found.length === 2 && found[0] === join(globalCfg, 'mcp_config.json') && found[1] === join(p1, 'mcp_config.json'),
    `discovery finds global + distinct T3 provider configs and deduplicates symlinks (got ${found.length})`,
  );

  // ---- 2. JSON/JSONC/empty parsing ----
  check(Object.keys(parseAntigravityJson('')).length === 0, 'empty 0-byte mcp_config.json parses as {}');
  check(Object.keys(parseAntigravityJson('\uFEFF   \n')).length === 0, 'BOM + whitespace parses as {}');
  const jsonc = parseAntigravityJson(`// header comment\n{\n  /* block */\n  "mcpServers": {\n    "demo": { "command": "node", "args": ["a.js"], },\n  },\n}`);
  check(jsonc.mcpServers?.demo?.command === 'node', 'JSONC comments and trailing commas parse cleanly');

  // ---- 3. Adapter read, raw, folders, disabled, serverUrl, plugins, divergence ----
  writeFileSync(
    join(globalCfg, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        't3-code': { command: '/usr/bin/true', args: [] },
        offSrv: { command: '/usr/bin/true', disabled: true },
        legacyRemote: { serverUrl: 'https://mcp.example.com/v1/mcp', headers: { Authorization: 'Bearer made-up-test-token' } },
        catPtr: { command: join(bin, 'mcp-connect'), args: ['catPtr'] },
      },
    }),
  );
  writeFileSync(
    join(p1, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        't3-code': { command: '/usr/bin/true', args: [] },
        catPtr: { command: join(bin, 'mcp-connect'), args: ['catPtr'] },
      },
    }),
  );
  const pluginDir = join(globalCfg, 'plugins', 'myplug');
  const disabledPluginDir = join(globalCfg, 'plugins', 'offplug');
  mkdirSync(pluginDir, { recursive: true });
  mkdirSync(disabledPluginDir, { recursive: true });
  writeFileSync(join(globalCfg, 'config.json'), JSON.stringify({ plugins: { myplug: { enabled: true }, offplug: { enabled: false } } }));
  writeFileSync(join(pluginDir, 'mcp_config.json'), JSON.stringify({ mcpServers: { helper: { url: 'https://plug.example.com/mcp' } } }));
  writeFileSync(join(disabledPluginDir, 'mcp_config.json'), JSON.stringify({ mcpServers: { hidden: { url: 'https://off.example.com/mcp' } } }));

  const adapter = new Antigravity(fakeHome);
  const rep = adapter.read('/anywhere');
  const rowOf = (n: string) => rep.rows.find((r) => r.name === n);
  check(rowOf('t3-code')?.state === 'on' && rowOf('t3-code')?.managed === true, 'adapter reads active stdio server');
  check(rowOf('offSrv')?.state === 'off' && rowOf('offSrv')?.why === 'switched off everywhere', 'adapter reads disabled: true as off');
  check(
    rowOf('legacyRemote')?.kind === 'remote' && rowOf('legacyRemote')?.target === 'mcp.example.com' && rowOf('legacyRemote')?.login === 'in-file',
    'adapter reads legacy serverUrl and detects in-file credential without exposing its value',
  );
  check(!JSON.stringify(rep).includes('made-up-test-token'), 'no credential value appears anywhere in the adapter report');
  check(rowOf('catPtr')?.login === 'catalog' && rowOf('catPtr')?.catalog === 'catPtr', 'adapter identifies mcp-connect catalog pointer');
  check(rowOf('plugin:myplug:helper')?.managed === false && rowOf('plugin:myplug:helper')?.from === 'plugin myplug', 'adapter reports enabled plugin MCP server as unmanaged');
  check(!rowOf('plugin:offplug:hidden'), 'adapter skips disabled plugin MCP server');
  check(rep.notes.some((n) => n.includes('legacyRemote') && n.includes('differs across config files')), 'adapter notes divergence across global and T3 config files');
  check(adapter.folders().length === 0, 'Antigravity reports no per-folder server settings');
  const raws = adapter.raw('/anywhere');
  check(raws.find((r) => r.name === 'offSrv')?.off === true && raws.find((r) => r.name === 't3-code')?.off === false, 'raw() reports server off state accurately');

  // Corrupt JSON note
  writeFileSync(join(p1, 'mcp_config.json'), '{ not json');
  const badRep = adapter.read('/anywhere');
  check(badRep.notes.some((n) => n.includes('could not be read')), 'corrupt JSON produces a readable note without crashing');

  // ---- 4. list + plan + apply end to end against scratch config dirs ----
  const proj = join(box, 'proj');
  const other = join(box, 'other');
  for (const d of [proj, other, join(box, 'data'), join(box, 'claude'), join(box, 'codex'), agyGlobal, agyT3]) mkdirSync(d, { recursive: true });

  const catalog: any = {
    version: 1,
    callbackPort: 47997,
    servers: {
      'srv-remote': { remote: { url: 'https://example.com/mcp' }, login: { kind: 'none' }, on: 'everywhere' },
      'srv-local': { local: { command: process.execPath, args: ['-v'] }, login: { kind: 'none' }, on: [proj] },
      'srv-held': { remote: { url: 'https://held.example.com/mcp' }, login: { kind: 'sign-in' }, on: 'everywhere' },
    },
  };
  const saveCatalog = () => writeFileSync(process.env.MCP_CATALOG_FILE!, JSON.stringify(catalog, null, 2) + '\n');
  saveCatalog();

  // Seed: global is 0 bytes (just like real ~/.gemini/config/mcp_config.json);
  // T3 has non-catalog servers (t3-code, mine) plus a hand-disabled copy of srv-local and another top-level key.
  writeFileSync(join(agyGlobal, 'mcp_config.json'), '');
  writeFileSync(
    join(agyT3, 'mcp_config.json'),
    JSON.stringify(
      {
        otherSetting: true,
        mcpServers: {
          't3-code': { command: '/usr/bin/true', args: ['--t3'] },
          mine: { url: 'https://mine.example.com/mcp' },
          'srv-local': { command: 'node', args: ['/old.js'], disabled: true },
        },
      },
      null,
      2,
    ) + '\n',
  );

  // Plan filtered to --only=antigravity
  const plan = makePlan(loadCatalog(), ['antigravity']);
  const planText = printPlan(plan, 'Dry run', loadCatalog());
  check(plan.agents?.length === 1 && plan.agents[0] === 'antigravity', 'plan --only=antigravity targets only Antigravity');
  check(!planText.includes('Claude Code') && !planText.includes('Codex') && planText.includes('Antigravity'), 'printPlan shows only the Antigravity section when filtered');
  check(
    plan.changes.filter((c) => c.server === 'srv-remote' && c.action === 'add').length === 2,
    'plan adds srv-remote to both global and T3 mcp_config.json',
  );
  check(
    plan.changes.some((c) => c.file === join(agyGlobal, 'mcp_config.json') && c.server === 'srv-local' && c.action === 'add') &&
      plan.changes.some((c) => c.file === join(agyT3, 'mcp_config.json') && c.server === 'srv-local' && c.action === 'replace' && c.was === 'switched off, set up by hand'),
    'plan adds srv-local to empty global file and replaces disabled hand-made entry in T3 file',
  );
  check(plan.held.length === 1 && plan.held[0].server === 'srv-held' && plan.held[0].agent === 'antigravity', 'plan holds back unready sign-in server once for Antigravity');
  check(!planText.includes('t3-code') && !planText.includes('mine'), 'plan never mentions non-catalog servers');

  // Unknown --only name throws
  let threw = false;
  try {
    makePlan(loadCatalog(), ['nonexistent-thing']);
  } catch {
    threw = true;
  }
  check(threw, 'unknown name in --only throws an error');

  // Apply --only=antigravity (probe: false so no network/bridge is touched)
  const res = await apply({ only: ['antigravity'], probe: false, say: () => {} });
  check(res.failed.length === 0 && res.done.length === 4, `apply wrote all 4 planned changes across 2 files with 0 failures (done=${res.done.length}, failed=${res.failed.length})`);
  check(!!res.backups && readdirSync(res.backups).length === 2, 'apply backed up both Antigravity files before editing');
  check(!existsSync(join(box, 'claude', '.claude.json')) && !existsSync(join(box, 'codex', 'config.toml')), 'apply --only=antigravity left Claude Code and Codex untouched');

  const gAfter = JSON.parse(readFileSync(join(agyGlobal, 'mcp_config.json'), 'utf8'));
  const tAfter = JSON.parse(readFileSync(join(agyT3, 'mcp_config.json'), 'utf8'));
  const ptrOk = (e: any, cmd: string, arg: string) => e?.command === join(bin, cmd) && JSON.stringify(e?.args) === JSON.stringify([arg]) && e?.disabled === undefined;
  check(
    ptrOk(gAfter.mcpServers['srv-remote'], 'mcp-connect', 'srv-remote') &&
      ptrOk(gAfter.mcpServers['srv-local'], 'mcp-run', 'srv-local') &&
      !gAfter.mcpServers['srv-held'],
    'global mcp_config.json has mcp-connect and mcp-run pointers and no held server',
  );
  check(
    tAfter.otherSetting === true &&
      tAfter.mcpServers['t3-code']?.command === '/usr/bin/true' &&
      tAfter.mcpServers.mine?.url === 'https://mine.example.com/mcp' &&
      ptrOk(tAfter.mcpServers['srv-remote'], 'mcp-connect', 'srv-remote') &&
      ptrOk(tAfter.mcpServers['srv-local'], 'mcp-run', 'srv-local') &&
      !tAfter.mcpServers['srv-held'],
    'T3 mcp_config.json preserves t3-code, custom servers and other top-level keys alongside catalog pointers',
  );

  // Listing shows Antigravity with folder rule applied
  const listingInProj = buildListing(proj, loadCatalog(), [new Antigravity()]);
  const listingInOther = buildListing(other, loadCatalog(), [new Antigravity()]);
  const outOther = printListing(listingInOther);
  check(
    listingInProj.lines.find((l) => l.name === 'srv-local')?.here === true &&
      listingInOther.lines.find((l) => l.name === 'srv-local')?.here === false &&
      outOther.includes('ANTIGRAVITY') &&
      outOther.includes('no tools here (folder rule)'),
    'list shows Antigravity column and applies catalog folder rule',
  );

  // Second plan/apply is a no-op
  const plan2 = makePlan(loadCatalog(), ['antigravity']);
  check(plan2.changes.length === 0 && plan2.kept.length === 2, `second plan has nothing to change and 2 kept (changes=${plan2.changes.length}, kept=${plan2.kept.length})`);
  const snapBefore = readFileSync(join(agyGlobal, 'mcp_config.json'), 'utf8') + readFileSync(join(agyT3, 'mcp_config.json'), 'utf8');
  const res2 = await apply({ only: ['antigravity'], probe: false, say: () => {} });
  const snapAfter = readFileSync(join(agyGlobal, 'mcp_config.json'), 'utf8') + readFileSync(join(agyT3, 'mcp_config.json'), 'utf8');
  check(res2.done.length === 0 && !res2.backups && snapBefore === snapAfter, 'second apply writes nothing and creates no backup');

  // Disabling a catalog pointer in one file is caught by plan
  tAfter.mcpServers['srv-remote'].disabled = true;
  writeFileSync(join(agyT3, 'mcp_config.json'), JSON.stringify(tAfter, null, 2) + '\n');
  const planDisabled = makePlan(loadCatalog(), ['antigravity']);
  check(
    planDisabled.changes.length === 1 &&
      planDisabled.changes[0].file === join(agyT3, 'mcp_config.json') &&
      planDisabled.changes[0].server === 'srv-remote' &&
      planDisabled.changes[0].action === 'replace' &&
      planDisabled.changes[0].was === 'switched off, an older catalog pointer',
    'disabled catalog pointer in one file is detected and planned for replacement',
  );
  await apply({ only: ['antigravity'], probe: false, say: () => {} });

  // Removing a server from the catalog removes only our pointer from both files, preserving non-catalog servers
  delete catalog.servers['srv-local'];
  saveCatalog();
  const res3 = await apply({ only: ['antigravity'], probe: false, say: () => {} });
  const gFinal = JSON.parse(readFileSync(join(agyGlobal, 'mcp_config.json'), 'utf8'));
  const tFinal = JSON.parse(readFileSync(join(agyT3, 'mcp_config.json'), 'utf8'));
  check(
    res3.failed.length === 0 &&
      !gFinal.mcpServers['srv-local'] &&
      !tFinal.mcpServers['srv-local'] &&
      ptrOk(gFinal.mcpServers['srv-remote'], 'mcp-connect', 'srv-remote') &&
      tFinal.mcpServers['t3-code']?.command === '/usr/bin/true' &&
      tFinal.mcpServers.mine?.url === 'https://mine.example.com/mcp',
    'removing a server from the catalog removes its pointers from both Antigravity files while leaving t3-code and custom servers intact',
  );

  // Server + agent filter together (--only=antigravity,srv-remote)
  const planCombo = makePlan(loadCatalog(), ['antigravity', 'srv-remote']);
  check(planCombo.agents?.length === 1 && planCombo.agents[0] === 'antigravity' && planCombo.kept.length === 1 && planCombo.held.length === 0, 'combining agent and server in --only filters both');
} finally {
  rmSync(box, { recursive: true, force: true });
}

console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
