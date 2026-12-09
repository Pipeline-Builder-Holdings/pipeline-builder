// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The server, rate-limit and Mongo knobs have lower bounds: a `PORT` outside
 * 1-65535, or a zero / negative timeout, pool or limiter budget, is nonsense —
 * recorded, so startServer's `assertEnvValid` refuses the boot naming it. A
 * sensible value (the defaults among them) is read as written.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';

const BAD = {
  PORT: '70000',
  READINESS_MONITOR_INTERVAL_MS: '0',
  SHUTDOWN_TIMEOUT_MS: '-1',
  LIMITER_MAX: '0',
  LIMITER_WINDOW_MS: '0',
  AUTH_LIMITER_MAX: '-5',
  AUTH_LIMITER_WINDOW_MS: '0',
  AUTH_DISCOVERY_LIMITER_MAX: '0',
  AUTH_DISCOVERY_LIMITER_WINDOW_MS: '0',
  ACCOUNT_SECURITY_LIMITER_MAX: '0',
  ACCOUNT_SECURITY_LIMITER_WINDOW_MS: '0',
  LOGIN_ACCOUNT_LIMITER_MAX: '0',
  LOGIN_ACCOUNT_LIMITER_WINDOW_MS: '0',
  LOGIN_ACCOUNT_LOCKOUT_MAX_FAILURES: '0',
  LOGIN_ACCOUNT_LOCKOUT_WINDOW_MS: '0',
  LOGIN_ACCOUNT_LOCKOUT_MS: '0',
  MONGO_MAX_POOL: '0',
  MONGO_MIN_POOL: '-1',
  MONGO_SERVER_SELECTION_MS: '0',
  // Every other timeout, TTL, interval, count and port platform reads at import.
  AUTH_VERIFICATION_TOKEN_TTL_MS: '0',
  AUTH_PASSWORD_RESET_TOKEN_TTL_MS: '0',
  DEVICE_CODE_TTL_MS: '0',
  DEVICE_APPROVAL_GRACE_MS: '0',
  FIDO_MDS_FETCH_TIMEOUT_MS: '0',
  FIDO_MDS_REFRESH_MS: '0',
  PASSWORD_BREACH_CHECK_TIMEOUT_MS: '0',
  TOTP_LOCKOUT_MS: '0',
  TOTP_LOGIN_CHALLENGE_TTL_MS: '0',
  EMAIL_SEND_TIMEOUT_MS: '0',
  INVITATION_SWEEP_INTERVAL_MS: '0',
  ORG_PURGE_SWEEP_INTERVAL_MS: '0',
  ORG_CASCADE_HTTP_TIMEOUT_MS: '0',
  ORG_CASCADE_REGISTRY_HTTP_TIMEOUT_MS: '0',
  OAUTH_STATE_TTL_MS: '0',
  OAUTH_CLEANUP_INTERVAL_MS: '0',
  PLATFORM_SCRAPER_INTERVAL_MS: '0',
  AUDIT_SPOOL_DRAIN_INTERVAL_MS: '0',
  QUOTA_SERVICE_TIMEOUT_MS: '0',
  REFRESH_TOKEN_EXPIRES_IN: '0',
  SESSION_REVOCATION_TTL_SECONDS: '0',
  DEVICE_CODE_INTERVAL_SECONDS: '0',
  DEVICE_CODE_MAX_POLLS: '0',
  DEVICE_MAX_PENDING: '0',
  TOTP_MAX_FAILURES: '0',
  TOTP_MAX_PENDING_CHALLENGES: '0',
  INVITATION_EXPIRATION_DAYS: '0',
  INVITATION_MAX_PENDING_PER_ORG: '0',
  OAUTH_MAX_PENDING_STATES: '0',
  AUDIT_RETENTION_DAYS: '0',
  BILLING_RECONCILE_BATCH_SIZE: '0',
  BILLING_PROVISION_RETRY_ATTEMPTS: '0',
  ORG_DELETION_RETENTION_DAYS: '-1',
  PASSWORD_MIN_LENGTH: '0',
  BCRYPT_SALT_ROUNDS: '3',
  SMTP_PORT: '0',
  QUOTA_SERVICE_PORT: '65536',
  BILLING_SERVICE_PORT: '0',
  COMPLIANCE_SERVICE_PORT: '70000',
  MESSAGE_SERVICE_PORT: '70000',
  IMAGE_REGISTRY_SERVICE_PORT: '70000',
  PIPELINE_SERVICE_PORT: '70000',
  PLUGIN_SERVICE_PORT: '70000',
  OPS_CENTER_SERVICE_PORT: '70000',
  REPORTING_SERVICE_PORT: '70000',
  // Downstream timeouts, SAML/OIDC windows and the domain/billing sweep knobs:
  // a negative or zero value used to be read as written (a 0ms timeout aborts
  // every call; a negative SAML clock skew refuses every assertion).
  BILLING_SERVICE_TIMEOUT_MS: '0',
  COMPLIANCE_SERVICE_TIMEOUT_MS: '0',
  MESSAGE_SERVICE_TIMEOUT_MS: '0',
  REPORTING_SERVICE_TIMEOUT_MS: '0',
  BILLING_PROVISION_RETRY_BASE_MS: '-1',
  BILLING_RECONCILE_INTERVAL_MS: '-1',
  BILLING_RECONCILE_JITTER_MS: '-1',
  DOMAIN_REVERIFY_INTERVAL_MS: '-1',
  DOMAIN_REVERIFY_STALE_MS: '0',
  OIDC_DOC_CACHE_TTL_MS: '-1',
  SAML_CLOCK_SKEW_MS: '-1',
  SAML_REQUEST_TTL_MS: '0',
  SAML_ASSERTION_REPLAY_TTL_MS: '0',
  SAML_HANDOFF_TTL_MS: '0',
} as const;
const saved = Object.fromEntries(Object.keys(BAD).map((k) => [k, process.env[k]]));

beforeAll(() => {
  process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
  process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('platform config lower bounds', () => {
  it('reads the defaults with nothing set, recording nothing', async () => {
    for (const k of Object.keys(BAD)) delete process.env[k];
    const { resetEnvProblems, envProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    // A query string forces a FRESH module instance (TypeScript cannot resolve a
    // specifier carrying a query, so it goes through a variable).
    const freshDefaults: string = '../src/config/index.js?defaults';
    const { config } = (await import(freshDefaults)) as typeof import('../src/config/index.js');
    expect(config.app.port).toBe(3000);
    expect(config.rateLimit).toMatchObject({ max: 100, windowMs: 900_000 });
    expect(config.mongodb).toMatchObject({ maxPoolSize: 20, minPoolSize: 2, serverSelectionTimeoutMs: 5000 });
    expect(Object.keys(BAD).filter((k) => envProblems().has(k))).toEqual([]);
  });

  it('records every out-of-range value, so the boot check refuses it', async () => {
    Object.assign(process.env, BAD);
    const { resetEnvProblems, envProblems, assertEnvValid } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const freshBad: string = '../src/config/index.js?bad';
    await import(freshBad);
    expect(Object.keys(BAD).filter((k) => !envProblems().has(k))).toEqual([]);
    expect(() => assertEnvValid()).toThrow(/PORT="70000" is outside the allowed range 1\.\.65535/);
    resetEnvProblems();
  });
});
