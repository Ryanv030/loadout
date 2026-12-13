#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCatalog, bridged } from './catalog.ts';
import { readRecord, deleteRecord, withLock, runDir } from './store.ts';
import { tuneNetwork } from './upstream.ts';

tuneNetwork();

const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const words = rest.filter((a) => !a.startsWith('--'));
const name = words[0];
const only = () => [...flags].filter((f) => f.startsWith('--only=')).flatMap((f) => f.slice(7).split(',')).filter(Boolean);

function usage(): never {
  console.error(
    [
      'usage: mcp-catalog <command>',
      '  init <folder>          create a new catalog with the local clock, leaving existing catalogs intact',
      '  list [folder]          what is on where, for every agent, in this folder (--folders: every folder known, --json)',
      '  tags [tag]             every tag with its servers, or the servers that carry one tag',
      '  plan                   what a sync would change in each agent. Changes nothing (--only=a,b; servers or agents)',
      '  apply                  give each agent a pointer to every catalog server. Each server is tried first,',
      '                         and every file is backed up before its first change (--only=a,b, --no-probe)',
      '  probe [name ...]       try servers through the exact command an agent would start, and count their tools.',
      '                         A check is not held to the folder rule or a thread, so it works from any folder',
      '  check                  is the catalog sound, and is every login it needs in place',
      '  keys                   every key the catalog names: where it lives and whether it is in place. Never a value',
      '  keys refresh           copy the 1Password keys the catalog names into the Keychain. Shows the list and asks',
      '                         first, reads only allowed vaults (~/.mcp-catalog/settings.json), runs only in a terminal',
      '  import [folder ...]    draft catalog entries from the servers the agents already have (--skip=a,b). Writes a draft only',
      '  status                 which servers have a saved login, and whether the shared bridge is running',
      '  thread                 this thread\'s switches (--thread=<id> for another thread, --json)',
      '  thread off|on <name>   switch servers off or on for this thread only. Other threads are not touched',
      '  thread only <tag|name> a starting set: what the words name is on, every other catalog server is off',
      '  thread all             back to every server its agent was given',
      '  threads                the threads the bridge has seen (--json, --forget-older-than=<days>)',
      '  daemon start [name]    start the shared bridge if it is not running (agents do this themselves)',
      '  daemon stop            stop it and close every open connection',
      '  bridge <name>          one connection in its own process (tests, and the fallback)',
      '  run <name>             become a local server (what bin/mcp-run does)',
      'Agents start: bin/mcp-connect <name> for a remote server, bin/mcp-run <name> for a local one.',
      'A server is on for the folders its "on" names in the catalog, less any its "except" names, in every agent. A change there needs no sync.',
    ].join('\n'),
  );
  process.exit(2);
}

// Fallback for a launcher without the Node link created by setup.
try {
  writeFileSync(join(runDir(), 'node-path'), process.execPath, { mode: 0o600 });
} catch {
  /* not needed to go on */
}

try {
  if (cmd === 'init' && words.length === 1 && !flags.size) {
    const { init } = await import('./init.ts');
    init(name);
    console.log('Created a catalog with loadout-clock. No client configuration changed.');
  } else if (cmd === 'bridge' && name) {
    const { bridge } = await import('./bridge.ts');
    await bridge(name);
  } else if (cmd === 'daemon' && name === 'run') {
    const { runDaemon } = await import('./daemon.ts');
    await runDaemon();
  } else if (cmd === 'daemon' && name === 'start') {
    const { ensureDaemon, socketPath } = await import('./daemon.ts');
    const { existsSync } = await import('node:fs');
    const pid = await ensureDaemon();
    const want = words[1];
    if (want) {
      // A server added to the catalog a moment ago: ask the running process to look again, then wait.
      for (let i = 0; i < 60 && !existsSync(socketPath(want)); i++) {
        if (i === 0) process.kill(pid, 'SIGHUP');
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!existsSync(socketPath(want))) throw new Error(`no server named "${want}" in the catalog (bridge serves: ${Object.keys(bridged(loadCatalog())).join(', ')})`);
    }
    process.exit(0);
  } else if (cmd === 'daemon' && name === 'stop') {
    const { stopDaemon } = await import('./daemon.ts');
    console.log((await stopDaemon()) ? 'shared bridge stopped' : 'shared bridge was not running');
    process.exit(0);
  } else if (cmd === 'login' && name) {
    const { login } = await import('./login.ts');
    const wait = Number([...flags].find((f) => f.startsWith('--wait='))?.slice(7));
    await login(name, { force: flags.has('--force'), noCheck: flags.has('--no-check'), newClient: flags.has('--new-client'), waitMinutes: Number.isFinite(wait) && wait > 0 ? wait : undefined });
    process.exit(0);
  } else if (cmd === 'logout' && name) {
    const had = readRecord(name) !== undefined;
    await withLock(name, () => deleteRecord(name));
    console.log(had ? `${name}: saved login removed from the Keychain` : `${name}: there was no saved login`);
  } else if (cmd === 'run' && name) {
    const { run } = await import('./run.ts');
    run(loadCatalog(), name);
  } else if (cmd === 'plan') {
    const { makePlan, printPlan } = await import('./sync.ts');
    const catalog = loadCatalog();
    console.log(printPlan(makePlan(catalog, only()), 'What a sync would change. Nothing has been changed.', catalog));
  } else if (cmd === 'apply') {
    const { apply, printResult } = await import('./sync.ts');
    const result = await apply({ only: only(), probe: !flags.has('--no-probe'), say: (line) => console.error(line) });
    console.log(printResult(result));
    process.exit(result.failed.length ? 1 : 0);
  } else if (cmd === 'probe') {
    const { probeAll } = await import('./probe.ts');
    const catalog = loadCatalog();
    const names = words.length ? words : Object.keys(catalog.servers);
    for (const n of names) if (!catalog.servers[n]) throw new Error(`no server named "${n}" in the catalog`);
    const results = await probeAll(names.map((n) => [n, catalog.servers[n]]));
    const width = Math.max(...results.map((r) => r.name.length));
    for (const r of results) console.log(`${r.name.padEnd(width)}  ${r.ok ? `ok      ${String(r.tools).padStart(3)} tools  ${r.ms} ms` : `FAILED  ${r.why}`}`);
    const bad = results.filter((r) => !r.ok).length;
    console.log(`${results.length - bad} of ${results.length} answered.`);
    process.exit(bad ? 1 : 0);
  } else if (cmd === 'list') {
    const { runList } = await import('./list.ts');
    console.log(runList({ folder: name, json: flags.has('--json'), folders: flags.has('--folders') }));
  } else if (cmd === 'tags') {
    const { printTags } = await import('./list.ts');
    console.log(printTags(loadCatalog(), name));
  } else if (cmd === 'import') {
    const { runImport, printImport } = await import('./import.ts');
    const skip = [...flags].filter((f) => f.startsWith('--skip=')).flatMap((f) => f.slice(7).split(','));
    console.log(printImport(await runImport(words.length ? words : [process.cwd()], skip)));
  } else if (cmd === 'check') {
    const { warnings, catalogPath } = await import('./catalog.ts');
    const { loginState } = await import('./list.ts');
    const catalog = loadCatalog(); // throws with every problem listed
    const names = Object.keys(catalog.servers);
    console.log(`catalog ${catalogPath()}: sound, ${names.length} server(s)`);
    const { vaultProblems, loadSettings } = await import('./keys.ts');
    const settings = loadSettings();
    const bad: string[] = [];
    for (const n of names) {
      const state = loginState(n, catalog.servers[n], settings);
      if (/NOT|MISSING/.test(state)) bad.push(`${n}: ${state}`);
    }
    bad.push(...vaultProblems(catalog, settings));
    console.log(bad.length ? `logins not in place:\n  - ${bad.join('\n  - ')}` : 'every login it needs is in place');
    const w = warnings(catalog);
    if (w.length) console.log(`worth a look:\n  - ${w.join('\n  - ')}`);
    process.exit(bad.length ? 1 : 0);
  } else if (cmd === 'keys' && name === 'refresh') {
    const { refreshKeys, loadSettings, realDeps } = await import('./keys.ts');
    await refreshKeys(loadCatalog(), loadSettings(), realDeps());
    process.exit(0);
  } else if (cmd === 'keys' && (name === undefined || name === 'list')) {
    const { loadSettings, isOpRef, keyLocation, keyPresent, vaultAllowed, OP_REF } = await import('./keys.ts');
    const catalog = loadCatalog();
    const settings = loadSettings();
    const rows: string[][] = [];
    for (const [n, s] of Object.entries(catalog.servers)) {
      const l = s.login;
      const entries: [string, string][] =
        l.kind === 'key'
          ? [['key', l.secret]]
          : l.kind === 'env-keys'
            ? Object.entries(l.env)
            : l.kind === 'sign-in' && l.client
              ? [
                  ['client.id', l.client.id],
                  ['client.secret', l.client.secret],
                ]
              : [];
      for (const [label, ref] of entries) {
        const op = OP_REF.exec(ref);
        const vault = op ? settings.allowedVaults.find((v) => v.id === op[1])?.name : undefined;
        const where = op ? `1Password, vault "${vault ?? op[1]}"` : `Keychain ${keyLocation(ref).service}`;
        const state = isOpRef(ref) && !vaultAllowed(ref, settings) ? 'VAULT NOT ALLOWED' : keyPresent(ref) ? 'in place' : isOpRef(ref) ? 'MISSING (run: mcp-catalog keys refresh)' : 'MISSING';
        rows.push([n, label, where, state]);
      }
    }
    if (!rows.length) console.log('The catalog names no keys.');
    else {
      const w = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length)));
      for (const r of rows) console.log(`${r[0].padEnd(w[0])}  ${r[1].padEnd(w[1])}  ${r[2].padEnd(w[2])}  ${r[3]}`);
    }
    console.log(`Allowed 1Password vaults: ${settings.allowedVaults.length ? settings.allowedVaults.map((v) => `"${v.name}"`).join(', ') : 'none'}`);
  } else if (cmd === 'thread') {
    const { threadFromEnv, threadName, readThread, setSwitch, setOnly, clearThread } = await import('./threads.ts');
    const given = [...flags].find((f) => f.startsWith('--thread='))?.slice(9);
    // An id is taken as the app gives it (`mcp:<uuid>`) or as it is filed (`mcp_<uuid>`).
    const thread = given !== undefined ? threadName(given) : threadFromEnv();
    if (!thread) throw new Error('no thread to act on: this was not started inside a thread. Name one with --thread=<id>');
    const catalog = loadCatalog();
    const names = Object.keys(catalog.servers);
    const local = (n: string) => !bridged(catalog)[n];
    const [action, ...picked] = words;
    const said: string[] = [];
    if (action === 'on' || action === 'off') {
      if (!picked.length) usage();
      for (const n of picked) if (!catalog.servers[n]) throw new Error(`"${n}" is not in the catalog`);
      for (const n of picked) setSwitch(thread, n, action);
      if (picked.some(local)) said.push(`${picked.filter(local).join(', ')}: runs on this Mac, so the change takes effect the next time this thread's agent starts.`);
    } else if (action === 'only') {
      // Each word is a tag or a server name. Everything they name is on, every other catalog server is off.
      if (!picked.length) usage();
      const on = new Set<string>();
      for (const w of picked) {
        const hit = names.filter((n) => n === w || (catalog.servers[n].tags ?? []).includes(w));
        if (!hit.length) throw new Error(`"${w}" is not a server or a tag in the catalog. Tags in use: ${[...new Set(names.flatMap((n) => catalog.servers[n].tags ?? []))].sort().join(', ')}`);
        for (const n of hit) on.add(n);
      }
      setOnly(thread, [...on], names);
      said.push("Servers that run on this Mac follow this the next time the thread's agent starts.");
    } else if (action === 'all') clearThread(thread);
    else if (action) usage();
    const switches = readThread(thread).servers;
    if (flags.has('--json')) {
      console.log(JSON.stringify({ thread, servers: names.map((n) => ({ name: n, on: switches[n] !== 'off', set: switches[n] ?? null, runs: local(n) ? 'this Mac' : 'bridge', group: catalog.servers[n].group ?? null, tags: catalog.servers[n].tags ?? [] })) }, null, 2));
    } else {
      const off = names.filter((n) => switches[n] === 'off');
      console.log(`thread ${thread}`);
      console.log(off.length ? `  off here (${off.length}): ${off.join(', ')}\n  on here: every other server its agent was given` : '  nothing switched off: every server its agent was given is on');
      for (const line of said) console.log(`  ${line}`);
    }
  } else if (cmd === 'threads') {
    const { seenThreads, readThread, forgetOld } = await import('./threads.ts');
    const forget = [...flags].find((f) => f.startsWith('--forget-older-than='))?.slice(20);
    if (forget !== undefined) {
      const days = Number(forget);
      if (!Number.isFinite(days) || days < 1) throw new Error('--forget-older-than takes a number of days, 1 or more');
      console.log(`forgot ${forgetOld(days)} thread(s) not seen for ${days} day(s)`);
    }
    const rows = seenThreads().map((s) => ({ ...s, off: Object.entries(readThread(s.thread).servers).filter(([, to]) => to === 'off').map(([n]) => n) }));
    if (flags.has('--json')) console.log(JSON.stringify(rows, null, 2));
    else if (!rows.length) console.log('no thread has connected through the bridge yet');
    else for (const r of rows) console.log(`${r.thread}  last seen ${r.last.slice(0, 16).replace('T', ' ')}  ${r.folder ?? ''}\n    connected: ${r.servers.join(', ')}${r.off.length ? `\n    off here: ${r.off.join(', ')}` : ''}`);
  } else if (cmd === 'status') {
    const { runningPid } = await import('./daemon.ts');
    const catalog = loadCatalog();
    const { loginState } = await import('./list.ts');
    for (const [n, s] of Object.entries(catalog.servers)) {
      let state = loginState(n, s);
      if (s.login.kind === 'sign-in') {
        const rec = readRecord(n);
        const left = rec?.expiresAt ? Math.round((rec.expiresAt - Date.now()) / 60000) : undefined;
        state = !rec?.tokens ? 'not signed in' : left === undefined ? 'signed in, no expiry given' : left > 0 ? `signed in, ${left} min left${rec.tokens.refresh_token ? ', renews itself' : ''}` : rec.tokens.refresh_token ? 'signed in, due to renew on next use' : 'expired, sign in again';
      }
      console.log(`${n.padEnd(32)} ${state.padEnd(40)} ${s.note ?? ''}`.trimEnd());
    }
    const pid = runningPid();
    console.log(pid ? `shared bridge: running (process ${pid})` : 'shared bridge: not running (it starts on first use)');
  } else usage();
} catch (err) {
  console.error(`mcp-catalog: ${(err as Error).message}`);
  process.exit(1);
}
