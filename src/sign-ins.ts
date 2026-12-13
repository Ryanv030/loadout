import { SERVER_NAME, type CatalogServer } from './servers';

// Check which catalog servers with a browser sign-in still answer, from mcp-catalog's own
// probe, and a sign-in again on one click through its own login command.
// Pure apart from the io, the clock and the catalog it is handed, so tests
// drive it with fakes.
//
// From the probe only a server's name and a state are kept. Its words (an
// error, an address, anything else) are never kept, returned or logged. The
// probe cannot tell a sign-in that lapsed from one that was never made, so
// when it names any as not signed in, mcp-catalog's status is asked once and
// only "this name has no saved login" is kept from it: that one is `never`,
// which the card lists and the top bar does not count.

export type SignInState = 'good' | 'sign-in' | 'never' | 'down';
export type SignInRow = { name: string; state: SignInState | 'unknown' };
// How the last sign-in from the app ended, when it did not save a login.
// One of these words is all that is kept from mcp-catalog's output.
export type SignInTry = 'wrong-place' | 'timed-out' | 'not-approved' | 'busy' | 'failed';
export type SignInStates = {
  at: string | null;
  states: SignInRow[];
  signingIn: string[];
  probing: boolean;
  checkFailed?: true;
  // Per server that is not good: the catalog's own line on where to approve, and how the last try ended.
  hints: Record<string, string>;
  lastTry: Record<string, SignInTry>;
};

export type CommandRun = { code: number; stdout: string };
export type CatalogCommandIo = {
  run(args: string[], opts: { timeoutMs: number }): Promise<CommandRun>;
  // A long-running command, detached from the request. `spawned` is whether it
  // started at all; `done` is its exit code (-1 when it could not run) and the
  // end of what it wrote to stderr, which is only ever read by `signInTry`.
  start(args: string[]): { spawned: Promise<boolean>; done: Promise<{ code: number; stderr: string }> };
};

// mcp-catalog probes four servers at a time, gives each up to 30 seconds and
// prints nothing until all are done, so the limit grows with the list.
export const probeTimeoutMs = (names: number) => Math.ceil(Math.max(1, names) / 4) * 30_000 + 15_000;
export const STATUS_TIMEOUT_MS = 15_000;
export const FRESH_MS = 10 * 60_000;
export const RETRY_MS = 60_000;

const LINE = /^([a-z0-9][a-z0-9_-]{0,62})\s+(ok|FAILED)(?:\s|$)(.*)$/;
const SUMMARY = /^\d+ of \d+ answered\.\s*$/m;

// Per asked name: `good` for an ok line, `sign-in` for a FAILED line that says
// it is not signed in, `down` for any other FAILED line or no line at all. A
// line for a name not asked is ignored; the first line for a name wins.
export function parseProbe(stdout: string, names: readonly string[]): Map<string, SignInState> {
  const asked = new Set(names);
  const found = new Map<string, SignInState>();
  for (const raw of stdout.split(/\r?\n/)) {
    const m = LINE.exec(raw.trim());
    if (!m || !asked.has(m[1]) || found.has(m[1])) continue;
    found.set(m[1], m[2] === 'ok' ? 'good' : /\bnot signed in to\b/.test(m[3]) ? 'sign-in' : 'down');
  }
  return new Map(names.map((n) => [n, found.get(n) ?? 'down']));
}

// The asked names whose status line says there is no saved login. The rest of
// a line (its note) is never read past the state's first words.
const NO_LOGIN = /^([a-z0-9][a-z0-9_-]{0,62})\s+not signed in(?:\s|$)/;
export function parseNoLogin(stdout: string, names: readonly string[]): Set<string> {
  const asked = new Set(names);
  const found = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    const m = NO_LOGIN.exec(raw);
    if (m && asked.has(m[1])) found.add(m[1]);
  }
  return found;
}

// How a sign-in ended, from its exit code and mcp-catalog's own fixed phrases.
// null when it saved a login. Nothing else of the text is kept.
export function signInTry(code: number, stderr: string): SignInTry | null {
  if (code === 0) return null;
  if (/reached the wrong place/.test(stderr)) return 'wrong-place';
  if (/no sign-in within \d+ minutes/.test(stderr)) return 'timed-out';
  if (/the sign-in page reported/.test(stderr)) return 'not-approved';
  if (/could not listen on/.test(stderr)) return 'busy';
  return 'failed';
}

// A probe ran when mcp-catalog exited 0 (all answered) or 1 (some did not) and
// printed its summary line. Anything else (missing, stopped, another answer)
// did not run, and the last answer stands.
const ran = (r: CommandRun) => (r.code === 0 || r.code === 1) && SUMMARY.test(r.stdout);

export type SignInOutcome = { ok: true; line: string } | { ok: false; status: number; reason: string };

export type SignInDeps = {
  io: CatalogCommandIo;
  // The catalog's servers, or null when there is no catalog the app can read.
  catalog: () => Promise<Map<string, CatalogServer> | null>;
  now: () => number;
};

type Held = {
  answer: { at: number; states: Map<string, SignInState> } | null;
  probing: Promise<void> | null;
  // Another probe is owed when the running one ends (a sign-in finished while it ran).
  again: string[] | null;
  failedAt: number | null;
  // A sign-in ended and no probe has run since, so the answer is not to be trusted as fresh.
  owed: boolean;
  signingIn: Set<string>;
  logins: Set<Promise<unknown>>;
  lastTry: Map<string, SignInTry>;
};

export type SignIns = {
  signInStates(): Promise<SignInStates>;
  recheck(): Promise<SignInStates>;
  startSignIn(name: unknown): Promise<SignInOutcome>;
  // For tests: resolves when the probe running now has ended.
  settled(): Promise<void>;
  // For tests: resolves when no probe and no sign-in is running or owed.
  idle(): Promise<void>;
};

export function createSignIns(deps: SignInDeps): SignIns {
  const held: Held = { answer: null, probing: null, again: null, failedAt: null, owed: false, signingIn: new Set(), logins: new Set(), lastTry: new Map() };

  async function signInServers(): Promise<CatalogServer[] | null> {
    const catalog = await deps.catalog().catch(() => null);
    if (!catalog) return null;
    return [...catalog.values()].filter((s) => s.signIn && SERVER_NAME.test(s.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  }
  const signInNames = async () => (await signInServers())?.map((s) => s.name) ?? null;

  function probe(names: string[]) {
    if (names.length === 0) return;
    if (held.probing) {
      held.again = names;
      return;
    }
    held.probing = (async () => {
      let r: CommandRun | null = null;
      try {
        r = await deps.io.run(['probe', ...names], { timeoutMs: probeTimeoutMs(names.length) });
      } catch {
        r = null;
      }
      const at = deps.now();
      if (r && ran(r)) {
        const states = parseProbe(r.stdout, names);
        const out = names.filter((n) => states.get(n) === 'sign-in');
        if (out.length > 0) {
          // If status cannot be asked, they stay `sign-in`: marked, with the button.
          const st = await deps.io.run(['status'], { timeoutMs: STATUS_TIMEOUT_MS }).catch(() => null);
          if (st && st.code === 0) for (const n of parseNoLogin(st.stdout, out)) states.set(n, 'never');
        }
        held.answer = { at, states };
        held.failedAt = null;
        held.owed = false;
      } else held.failedAt = at;
    })().finally(() => {
      held.probing = null;
      const next = held.again;
      held.again = null;
      if (next) probe(next);
    });
  }

  // A probe when there is no answer, it is over 10 minutes old, it misses a
  // server the catalog now has or a sign-in ended since, and none failed to
  // run in the last minute.
  function probeIfStale(names: string[]) {
    if (held.probing || names.length === 0) return;
    const now = deps.now();
    if (held.failedAt !== null && now - held.failedAt < RETRY_MS) return;
    const a = held.answer;
    if (a && !held.owed && now - a.at < FRESH_MS && names.every((n) => a.states.has(n))) return;
    probe(names);
  }

  async function signInStates(): Promise<SignInStates> {
    const servers = (await signInServers()) ?? [];
    const names = servers.map((s) => s.name);
    probeIfStale(names);
    const a = held.answer;
    const states = names.map((name) => ({ name, state: a?.states.get(name) ?? ('unknown' as const) }));
    // Words only for a server that is not good; a good one has nothing to say.
    const open = new Set(states.filter((r) => r.state !== 'good').map((r) => r.name));
    return {
      at: a ? new Date(a.at).toISOString() : null,
      states,
      signingIn: names.filter((n) => held.signingIn.has(n)),
      probing: held.probing !== null,
      ...(held.failedAt !== null && !held.probing && names.length > 0 ? { checkFailed: true as const } : {}),
      hints: Object.fromEntries(servers.filter((s) => s.signInHint && open.has(s.name)).map((s) => [s.name, s.signInHint as string])),
      lastTry: Object.fromEntries([...held.lastTry].filter(([n]) => open.has(n) && !held.signingIn.has(n))),
    };
  }

  async function recheck(): Promise<SignInStates> {
    const servers = (await signInServers()) ?? [];
    const names = servers.map((s) => s.name);
    if (names.length > 0 && !held.probing) probe(names);
    return signInStates();
  }

  async function startSignIn(name: unknown): Promise<SignInOutcome> {
    if (typeof name !== 'string' || !SERVER_NAME.test(name)) return { ok: false, status: 400, reason: 'server must be a catalog server name' };
    const catalog = await deps.catalog().catch(() => null);
    if (!catalog) return { ok: false, status: 409, reason: 'The catalog cannot be read, so no sign-in was started' };
    const server = catalog.get(name);
    if (!server) return { ok: false, status: 404, reason: 'The catalog has no server by that name' };
    if (!server.signIn) return { ok: false, status: 400, reason: `${name} has no browser sign-in` };
    if (held.signingIn.has(name)) return { ok: false, status: 409, reason: `A sign-in page for ${name} is already open. Approve it in your browser` };
    // One at a time: mcp-catalog's sign-ins all come back to one local port.
    const other = [...held.signingIn][0];
    if (other) return { ok: false, status: 409, reason: `A sign-in page for ${other} is already open. Finish that one first` };

    const refused: SignInOutcome = { ok: false, status: 502, reason: "mcp-catalog's sign-in could not be started" };
    held.signingIn.add(name);
    held.lastTry.delete(name);
    let started: ReturnType<CatalogCommandIo['start']>;
    try {
      started = deps.io.start(['login', name, '--force']);
    } catch {
      held.signingIn.delete(name);
      return refused;
    }
    if (!(await started.spawned.catch(() => false))) {
      held.signingIn.delete(name);
      return refused;
    }
    const finish = async (end: { code: number; stderr: string } | null) => {
      const how = end ? signInTry(end.code, end.stderr) : 'failed';
      if (how) held.lastTry.set(name, how);
      held.signingIn.delete(name);
      held.owed = true;
      probe((await signInNames()) ?? []);
    };
    const login = started.done.then(finish, () => finish(null)).finally(() => held.logins.delete(login));
    held.logins.add(login);
    return { ok: true, line: `A sign-in page for ${name} is opening in your browser. Approve it there.` };
  }

  async function settled() {
    if (held.probing) await held.probing;
  }

  async function idle() {
    while (held.probing || held.logins.size > 0) await Promise.all([held.probing, ...held.logins]);
  }

  return { signInStates, recheck, startSignIn, settled, idle };
}
