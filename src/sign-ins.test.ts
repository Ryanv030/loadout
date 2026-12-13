import { describe, expect, it } from 'vitest';

import type { CatalogServer } from './servers';

import { createSignIns, FRESH_MS, parseNoLogin, parseProbe, signInTry, probeTimeoutMs, RETRY_MS, STATUS_TIMEOUT_MS, type CommandRun } from './sign-ins';

// The probe's lines as mcp-catalog printed them on 2026-11-29.
const REAL = [
  'atlassian        FAILED  MCP error -32001: not signed in to atlassian. Run: mcp-catalog login atlassian',
  'cloudflare       ok        5 tools  562 ms',
  'linear           ok       78 tools  642 ms',
  'meta-ads         FAILED  MCP error -32001: not signed in to meta-ads. Run: mcp-catalog login meta-ads',
  'stripe           ok       16 tools  1725 ms',
  '5 of 7 answered.',
].join('\n');

describe('parseProbe', () => {
  it('reads the real lines', () => {
    const names = ['atlassian', 'cloudflare', 'linear', 'meta-ads', 'stripe'];
    expect(Object.fromEntries(parseProbe(REAL, names))).toEqual({
      atlassian: 'sign-in',
      cloudflare: 'good',
      linear: 'good',
      'meta-ads': 'sign-in',
      stripe: 'good',
    });
  });

  it('a FAILED line with other words, an unknown line and a missing name are down; a name not asked is ignored', () => {
    const out = [
      'alpha   FAILED  connect ECONNREFUSED SENTINEL_ADDRESS',
      'beta    MAYBE   SENTINEL_UNKNOWN',
      'other   ok      3 tools  10 ms',
      'gamma   ok      1 tools  9 ms',
      'gamma   FAILED  not signed in to gamma',
      '3 of 4 answered.',
    ].join('\n');
    const states = parseProbe(out, ['alpha', 'beta', 'delta', 'gamma']);
    expect(Object.fromEntries(states)).toEqual({ alpha: 'down', beta: 'down', delta: 'down', gamma: 'good' });
    expect([...states.keys()]).toEqual(['alpha', 'beta', 'delta', 'gamma']);
    expect(JSON.stringify([...states])).not.toMatch(/SENTINEL|ECONN|tools|ms/);
  });

  it('never keeps the raw words', () => {
    const states = parseProbe(REAL, ['atlassian', 'stripe']);
    expect(JSON.stringify([...states])).toBe('[["atlassian","sign-in"],["stripe","good"]]');
  });
});

const server = (name: string, signIn: boolean, signInHint?: string): CatalogServer => ({ name, group: null, tags: [], local: false, signIn, ...(signInHint ? { signInHint } : {}) });

function world(opts: { catalog?: CatalogServer[] | null; status?: CommandRun | Error; spawns?: boolean } = {}) {
  let catalog: Map<string, CatalogServer> | null =
    opts.catalog === null ? null : new Map((opts.catalog ?? [server('beta', true), server('alpha', true), server('keyed', false)]).map((s) => [s.name, s]));
  let clock = 1_000_000;
  const runs: { args: string[]; timeoutMs: number; answer: (r: CommandRun | Error) => void }[] = [];
  const starts: { args: string[]; exit: (code: number, stderr?: string) => void }[] = [];
  // Status answers at once (by default: no line says "not signed in"), so the probe tests stay about probes.
  const statuses: { args: string[]; timeoutMs: number }[] = [];
  const io = {
    run: (args: string[], { timeoutMs }: { timeoutMs: number }) =>
      new Promise<CommandRun>((resolve, reject) => {
        if (args[0] === 'status') {
          statuses.push({ args, timeoutMs });
          const a = opts.status ?? { code: 0, stdout: '' };
          return a instanceof Error ? reject(a) : resolve(a);
        }
        runs.push({ args, timeoutMs, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) });
      }),
    start: (args: string[]) => {
      let exit!: (code: number, stderr?: string) => void;
      const done = new Promise<{ code: number; stderr: string }>((r) => (exit = (code, stderr = '') => r({ code, stderr })));
      starts.push({ args, exit });
      return { spawned: Promise.resolve(opts.spawns ?? true), done };
    },
  };
  const w = createSignIns({ io, catalog: async () => catalog, now: () => clock });
  const tick = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return {
    ...w,
    runs,
    statuses,
    starts,
    tick,
    advance: (ms: number) => (clock += ms),
    setCatalog: (c: Map<string, CatalogServer> | null) => (catalog = c),
    answer: async (stdout: string, code = 1) => {
      runs[runs.length - 1].answer({ code, stdout });
      await w.settled();
    },
  };
}

const PROBED = 'alpha  ok  2 tools  5 ms\nbeta  FAILED  MCP error -32001: not signed in to beta. Run: mcp-catalog login beta\n1 of 2 answered.\n';

describe('the sign-in states', () => {
  it('returns at once with unknown before the first answer, for sign-in servers only, and starts one probe', async () => {
    const w = world();
    expect(await w.signInStates()).toEqual({
      at: null,
      states: [
        { name: 'alpha', state: 'unknown' },
        { name: 'beta', state: 'unknown' },
      ],
      signingIn: [],
      probing: true,
      hints: {},
      lastTry: {},
    });
    expect(w.runs.map((r) => [r.args, r.timeoutMs])).toEqual([[['probe', 'alpha', 'beta'], probeTimeoutMs(2)]]);
    await w.signInStates();
    await w.signInStates();
    expect(w.runs).toHaveLength(1);
    await w.answer(PROBED);
    const s = await w.signInStates();
    expect(s.at).toBe(new Date(1_000_000).toISOString());
    expect(s.states).toEqual([
      { name: 'alpha', state: 'good' },
      { name: 'beta', state: 'sign-in' },
    ]);
    expect(w.runs).toHaveLength(1);
  });

  it('probes again only after 10 minutes', async () => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    w.advance(FRESH_MS - 1);
    await w.signInStates();
    expect(w.runs).toHaveLength(1);
    w.advance(1);
    const s = await w.signInStates();
    expect(w.runs).toHaveLength(2);
    expect(s.states.map((r) => r.state)).toEqual(['good', 'sign-in']);
  });

  it('probes again when the catalog gains a sign-in server', async () => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    w.setCatalog(new Map([server('alpha', true), server('beta', true), server('gamma', true)].map((s) => [s.name, s])));
    const s = await w.signInStates();
    expect(s.states.find((r) => r.name === 'gamma')).toEqual({ name: 'gamma', state: 'unknown' });
    expect(w.runs.map((r) => r.args)).toEqual([
      ['probe', 'alpha', 'beta'],
      ['probe', 'alpha', 'beta', 'gamma'],
    ]);
  });

  it.each([
    ['a command that cannot run', new Error('ENOENT')],
    ['a probe stopped at its limit', { code: -1, stdout: '' }],
    ['an answer with no summary line', { code: 1, stdout: 'Usage: mcp-catalog probe <name>\n' }],
    ['another exit code', { code: 2, stdout: PROBED }],
  ])('%s keeps the old answer and is tried again no sooner than a minute later', async (_, failure) => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    w.advance(FRESH_MS);
    await w.signInStates();
    w.runs[1].answer(failure as CommandRun | Error);
    await w.settled();
    const s = await w.signInStates();
    expect(s.checkFailed).toBe(true);
    expect(s.at).toBe(new Date(1_000_000).toISOString());
    expect(s.states.map((r) => r.state)).toEqual(['good', 'sign-in']);
    w.advance(RETRY_MS - 1);
    await w.signInStates();
    expect(w.runs).toHaveLength(2);
    w.advance(1);
    await w.signInStates();
    expect(w.runs).toHaveLength(3);
  });

  it('with no catalog lists nothing and runs nothing', async () => {
    const w = world({ catalog: null });
    expect(await w.signInStates()).toEqual({ at: null, states: [], signingIn: [], probing: false, hints: {}, lastTry: {} });
    expect(w.runs).toHaveLength(0);
  });

  it('recheck starts a fresh probe immediately even while the cache is fresh, without stacking duplicate probes', async () => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    expect((await w.signInStates()).probing).toBe(false);
    expect(w.runs).toHaveLength(1);

    const started = await w.recheck();
    expect(started.probing).toBe(true);
    expect(w.runs).toHaveLength(2);

    // Calling recheck again while a probe is already running does not queue another run.
    expect((await w.recheck()).probing).toBe(true);
    expect(w.runs).toHaveLength(2);

    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  4 tools  7 ms\n2 of 2 answered.\n', 0);
    const done = await w.signInStates();
    expect(done.probing).toBe(false);
    expect(done.states.map((r) => r.state)).toEqual(['good', 'good']);
    expect(w.runs).toHaveLength(2);
  });

  it('with no sign-in server runs nothing', async () => {
    const w = world({ catalog: [server('keyed', false)] });
    expect((await w.signInStates()).states).toEqual([]);
    expect(w.runs).toHaveLength(0);
  });
});

const STATUS = [
  'alpha                            signed in, due to renew on next use      a note that says not signed in',
  'beta                             not signed in',
  'gamma                            not signed in                            a note',
  'keyed                            key in the Keychain',
  'shared bridge: running (process 1)',
  '',
].join('\n');

describe('a server that was never signed in', () => {
  it('parseNoLogin keeps only asked names whose state is "not signed in"', () => {
    expect([...parseNoLogin(STATUS, ['alpha', 'beta', 'keyed'])]).toEqual(['beta']);
    expect([...parseNoLogin(STATUS, ['alpha', 'gamma'])]).toEqual(['gamma']);
    expect([...parseNoLogin('  beta  not signed in\nbeta-2 not signed in\n', ['beta'])]).toEqual([]);
  });

  it('is never, not lapsed, when status says it has no saved login', async () => {
    const w = world({ status: { code: 0, stdout: STATUS } });
    await w.signInStates();
    await w.answer(PROBED);
    expect((await w.signInStates()).states).toEqual([
      { name: 'alpha', state: 'good' },
      { name: 'beta', state: 'never' },
    ]);
    expect(w.statuses).toEqual([{ args: ['status'], timeoutMs: STATUS_TIMEOUT_MS }]);
  });

  it('stays lapsed when status has a saved login, fails or cannot run, and status is not asked when all are good', async () => {
    for (const status of [{ code: 0, stdout: STATUS.replace('beta ', 'other') }, { code: 1, stdout: STATUS }, new Error('gone')]) {
      const w = world({ status });
      await w.signInStates();
      await w.answer(PROBED);
      expect((await w.signInStates()).states.map((r) => r.state)).toEqual(['good', 'sign-in']);
    }
    const w = world({ status: { code: 0, stdout: STATUS } });
    await w.signInStates();
    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  1 tools  5 ms\n2 of 2 answered.\n', 0);
    expect(w.statuses).toHaveLength(0);
  });
});

describe('startSignIn', () => {
  it.each([
    ['not a string', 7, 400],
    ['not a server name', '--force', 400],
    ['not in the catalog', 'gone', 404],
    ['not a sign-in server', 'keyed', 400],
  ])('refuses a name %s and starts nothing', async (_, name, status) => {
    const w = world();
    const r = await w.startSignIn(name);
    expect(r).toMatchObject({ ok: false, status });
    expect(w.starts).toHaveLength(0);
  });

  it('refuses when the catalog cannot be read', async () => {
    const w = world({ catalog: null });
    expect(await w.startSignIn('alpha')).toMatchObject({ ok: false, status: 409 });
    expect(w.starts).toHaveLength(0);
  });

  it('starts the login with the exact arguments, holds the name while it runs, refuses a second, and probes after it exits', async () => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    expect(await w.startSignIn('beta')).toEqual({ ok: true, line: 'A sign-in page for beta is opening in your browser. Approve it there.' });
    expect(w.starts.map((s) => s.args)).toEqual([['login', 'beta', '--force']]);
    expect((await w.signInStates()).signingIn).toEqual(['beta']);
    expect(await w.startSignIn('beta')).toMatchObject({ ok: false, status: 409 });
    expect(w.starts).toHaveLength(1);
    expect(w.runs).toHaveLength(1);

    w.starts[0].exit(0);
    await w.tick();
    expect((await w.signInStates()).signingIn).toEqual([]);
    expect(w.runs.map((r) => r.args)).toEqual([
      ['probe', 'alpha', 'beta'],
      ['probe', 'alpha', 'beta'],
    ]);
    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  4 tools  7 ms\n2 of 2 answered.\n', 0);
    expect((await w.signInStates()).states.map((r) => r.state)).toEqual(['good', 'good']);
  });

  it('a sign-in that is not approved also leaves and probes, even inside the retry minute', async () => {
    const w = world();
    await w.signInStates();
    w.runs[0].answer(new Error('ENOENT'));
    await w.settled();
    await w.startSignIn('alpha');
    w.starts[0].exit(1);
    await w.tick();
    expect((await w.signInStates()).signingIn).toEqual([]);
    expect(w.runs).toHaveLength(2);
  });

  it('a sign-in that ends while a probe runs gets a fresh probe after that one', async () => {
    const w = world();
    await w.signInStates();
    await w.startSignIn('beta');
    w.starts[0].exit(0);
    await w.tick();
    expect(w.runs).toHaveLength(1);
    await w.answer(PROBED);
    expect(w.runs).toHaveLength(2);
    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  4 tools  7 ms\n2 of 2 answered.\n', 0);
    expect((await w.signInStates()).states.map((r) => r.state)).toEqual(['good', 'good']);
  });

  it('one sign-in at a time: a second server is refused while the first is open', async () => {
    const w = world();
    expect(await w.startSignIn('beta')).toMatchObject({ ok: true });
    expect(await w.startSignIn('alpha')).toEqual({ ok: false, status: 409, reason: 'A sign-in page for beta is already open. Finish that one first' });
    expect(w.starts).toHaveLength(1);
    w.starts[0].exit(1);
    await w.tick();
    expect(await w.startSignIn('alpha')).toMatchObject({ ok: true });
  });

  it('a login whose program is not there is refused, with nothing held', async () => {
    const w = world({ spawns: false });
    expect(await w.startSignIn('beta')).toEqual({ ok: false, status: 502, reason: "mcp-catalog's sign-in could not be started" });
    expect((await w.signInStates()).signingIn).toEqual([]);
  });

  it('when the probe after a sign-in cannot run, the old answer is not kept as fresh', async () => {
    const w = world();
    await w.signInStates();
    await w.answer(PROBED);
    await w.startSignIn('beta');
    w.starts[0].exit(0);
    await w.tick();
    expect(w.runs).toHaveLength(2);
    w.runs[1].answer(new Error('gone'));
    await w.settled();
    await w.signInStates();
    expect(w.runs).toHaveLength(2);
    w.advance(RETRY_MS);
    await w.signInStates();
    expect(w.runs).toHaveLength(3);
    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  4 tools  7 ms\n2 of 2 answered.\n', 0);
    w.advance(RETRY_MS);
    await w.signInStates();
    expect(w.runs).toHaveLength(3);
  });

  it('says how a try ended in one fixed word, with the hint, and only while the server is not good', async () => {
    expect(signInTry(0, 'anything')).toBeNull();
    expect(signInTry(1, 'mcp-catalog: that sign-in reached the wrong place, so it was not saved\n  got: SENTINEL')).toBe('wrong-place');
    expect(signInTry(1, 'mcp-catalog: no sign-in within 5 minutes')).toBe('timed-out');
    expect(signInTry(1, 'mcp-catalog: the sign-in page reported: access_denied')).toBe('not-approved');
    expect(signInTry(1, 'mcp-catalog: could not listen on 127.0.0.1:1 (EADDRINUSE)')).toBe('busy');
    expect(signInTry(1, 'SENTINEL something else')).toBe('failed');
    expect(signInTry(-1, '')).toBe('failed');

    const w = world({ catalog: [server('alpha', true), server('beta', true, 'Approve in the work account.')] });
    await w.signInStates();
    await w.answer(PROBED);
    expect(await w.signInStates()).toMatchObject({ hints: { beta: 'Approve in the work account.' }, lastTry: {} });
    await w.startSignIn('beta');
    w.starts[0].exit(1, 'mcp-catalog: that sign-in reached the wrong place, so it was not saved\n  got: SENTINEL_ACCOUNT');
    await w.tick();
    await w.answer(PROBED);
    const after = await w.signInStates();
    expect(after.lastTry).toEqual({ beta: 'wrong-place' });
    expect(JSON.stringify(after)).not.toMatch(/SENTINEL/);

    // A new try clears the old word; a saved one leaves none, and a good server has no hint.
    await w.startSignIn('beta');
    expect((await w.signInStates()).lastTry).toEqual({});
    w.starts[1].exit(0, '[beta] signed in, login saved to the Keychain');
    await w.tick();
    await w.answer('alpha  ok  2 tools  5 ms\nbeta  ok  4 tools  7 ms\n2 of 2 answered.\n', 0);
    expect(await w.signInStates()).toMatchObject({ hints: {}, lastTry: {} });
  });

  it('a login that cannot be started leaves nothing held', async () => {
    const w = world();
    const broken = createSignIns({
      io: {
        run: () => new Promise(() => {}),
        start: () => {
          throw new Error('spawn failed');
        },
      },
      catalog: async () => new Map([['alpha', server('alpha', true)]]),
      now: () => 0,
    });
    expect(await broken.startSignIn('alpha')).toMatchObject({ ok: false, status: 502 });
    expect((await broken.signInStates()).signingIn).toEqual([]);
    expect(w.starts).toHaveLength(0);
  });
});
