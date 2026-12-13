// Checks for high-latency network tuning and network error descriptions. Touches nothing real.
//   node test/network-check.ts
import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { CONNECT_ATTEMPT_TIMEOUT_MS, describeError, publicMessage, tuneNetwork } from '../src/upstream.ts';
import { launchSpec } from '../src/run.ts';
import type { Catalog } from '../src/catalog.ts';

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

// tuneNetwork raises Node's 250 ms Happy Eyeballs default without lowering a higher caller-set timeout.
const before = getDefaultAutoSelectFamilyAttemptTimeout();
setDefaultAutoSelectFamilyAttemptTimeout(250);
tuneNetwork();
check(getDefaultAutoSelectFamilyAttemptTimeout() === CONNECT_ATTEMPT_TIMEOUT_MS, `tuneNetwork raises 250 ms to ${CONNECT_ATTEMPT_TIMEOUT_MS} ms`);

setDefaultAutoSelectFamilyAttemptTimeout(10_000);
tuneNetwork();
check(getDefaultAutoSelectFamilyAttemptTimeout() === 10_000, 'tuneNetwork preserves a higher timeout already set');
setDefaultAutoSelectFamilyAttemptTimeout(before);

// describeError surfaces error codes from Node fetch AggregateError and Error causes.
const agg = Object.assign(new Error(''), {
  code: 'ETIMEDOUT',
  errors: [
    Object.assign(new Error('connect ETIMEDOUT 1.2.3.4:443'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('connect EHOSTUNREACH ::1:443'), { code: 'EHOSTUNREACH' }),
    Object.assign(new Error('connect ETIMEDOUT 5.6.7.8:443'), { code: 'ETIMEDOUT' }),
  ],
});
const fetchAgg = new TypeError('fetch failed', { cause: agg });
check(describeError(fetchAgg) === 'fetch failed (ETIMEDOUT, EHOSTUNREACH)', `describeError lists distinct AggregateError codes: ${describeError(fetchAgg)}`);
check(publicMessage('linear', fetchAgg) === 'mcp-catalog could not reach linear: fetch failed (ETIMEDOUT, EHOSTUNREACH)', 'publicMessage includes cause codes');

const fetchCode = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
check(describeError(fetchCode) === 'fetch failed (ENOTFOUND)', `describeError includes cause.code: ${describeError(fetchCode)}`);

const fetchMsg = new TypeError('fetch failed', { cause: new Error('certificate has expired') });
check(describeError(fetchMsg) === 'fetch failed (certificate has expired)', `describeError falls back to cause.message: ${describeError(fetchMsg)}`);

const plain = new Error('plain failure');
check(describeError(plain) === 'plain failure', 'describeError leaves plain errors unchanged');

// launchSpec sets NODE_OPTIONS for local servers without clobbering existing flags or overrides.
const catalog: Catalog = {
  version: 1,
  callbackPort: 47823,
  servers: {
    local: {
      local: { command: process.execPath, args: ['-v'] },
      login: { kind: 'none' },
      on: 'everywhere',
    },
  },
};

const specEmpty = launchSpec(catalog, 'local', { PATH: process.env.PATH });
check(specEmpty.env.NODE_OPTIONS === `--network-family-autoselection-attempt-timeout=${CONNECT_ATTEMPT_TIMEOUT_MS}`, 'launchSpec sets NODE_OPTIONS when absent');

const specAppend = launchSpec(catalog, 'local', { PATH: process.env.PATH, NODE_OPTIONS: '--max-old-space-size=4096' });
check(specAppend.env.NODE_OPTIONS === `--max-old-space-size=4096 --network-family-autoselection-attempt-timeout=${CONNECT_ATTEMPT_TIMEOUT_MS}`, 'launchSpec appends to existing NODE_OPTIONS');

const specCustom = launchSpec(catalog, 'local', { PATH: process.env.PATH, NODE_OPTIONS: '--network-family-autoselection-attempt-timeout=9000' });
check(specCustom.env.NODE_OPTIONS === '--network-family-autoselection-attempt-timeout=9000', 'launchSpec keeps an existing timeout override');

const specDisabled = launchSpec(catalog, 'local', { PATH: process.env.PATH, NODE_OPTIONS: '--no-network-family-autoselection' });
check(specDisabled.env.NODE_OPTIONS === '--no-network-family-autoselection', 'launchSpec keeps --no-network-family-autoselection');

process.exit(failed ? 1 : 0);
