// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * BILLING_ENABLED / COMPLIANCE_ENABLED / MESSAGE_ENABLED are read through
 * api-core's `envBool`, like every other boolean switch — and like the billing
 * service and api-core's own `isBillingEnabled`, which read the SAME
 * `BILLING_ENABLED`. Platform used to test `!== 'false'`, so `0`, `no` and `off`
 * left platform's half ENABLED while the billing service had switched off, and a
 * typo was silently "on" rather than refusing the boot.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

const KNOBS = ['BILLING_ENABLED', 'COMPLIANCE_ENABLED', 'MESSAGE_ENABLED', 'TRUST_PROXY'] as const;
const saved = Object.fromEntries(KNOBS.map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const k of KNOBS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

type Cfg = typeof import('../src/config/index.js')['config'];
let config: Cfg;
let problems: ReadonlyMap<string, string>;
beforeAll(async () => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
  process.env.BILLING_ENABLED = '0';
  process.env.COMPLIANCE_ENABLED = 'off';
  process.env.MESSAGE_ENABLED = 'flase';
  process.env.TRUST_PROXY = '-1';
  const apiCore = await import('@pipeline-builder/api-core');
  apiCore.resetEnvProblems();
  ({ config } = await import('../src/config/index.js'));
  problems = apiCore.envProblems();
});

describe('downstream-service switches', () => {
  it('reads every boolean spelling envBool accepts (0 / off disable, as they do in the billing service)', () => {
    expect(config.billing.enabled).toBe(false);
    expect(config.compliance.enabled).toBe(false);
  });

  it('records an unrecognised value so the boot is refused, rather than treating it as "on"', () => {
    expect(problems.has('MESSAGE_ENABLED')).toBe(true);
    expect(problems.has('BILLING_ENABLED')).toBe(false);
  });
});

describe('TRUST_PROXY', () => {
  // A hop count. A negative one is not a topology, and Express's `trust proxy`
  // would read it as some other trust rule than the operator meant — the one
  // setting every per-IP rate limiter keys off.
  it('refuses a negative hop count', () => {
    expect(problems.has('TRUST_PROXY')).toBe(true);
    expect(config.server.trustProxy).toBeGreaterThanOrEqual(0);
  });
});
