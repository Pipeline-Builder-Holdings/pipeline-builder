// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every timer millisecond knob (timeout, interval, delay, lock TTL) is capped at MAX_TIMER_MS (2^31-1): Node runs a longer
 * timer after 1 ms (TimeoutOverflowWarning), so a 30-day timeout or interval
 * would fire at once. An out-of-range value is recorded, so the start-up
 * `assertEnvValid` refuses the boot naming it.
 */

import { afterEach, describe, expect, it } from '@jest/globals';

const TIMERS = [
  'DOMAIN_DNS_TIMEOUT_MS',
  'ORG_MEMBER_SEARCH_MAX_TIME_MS',
  'SAML_METADATA_FETCH_TIMEOUT_MS',
  'MFA_RESET_REQUEST_TTL_MS',
  'SCIM_RATE_LIMIT_WINDOW_MS',
  'READINESS_MONITOR_INTERVAL_MS',
  'SHUTDOWN_TIMEOUT_MS',
  'LIMITER_WINDOW_MS',
  'AUTH_LIMITER_WINDOW_MS',
  'AUTH_DISCOVERY_LIMITER_WINDOW_MS',
  'ACCOUNT_SECURITY_LIMITER_WINDOW_MS',
  'AUTH_VERIFICATION_TOKEN_TTL_MS',
  'AUTH_PASSWORD_RESET_TOKEN_TTL_MS',
  'PASSWORD_CHANGE_CHALLENGE_TTL_MS',
  'DEVICE_CODE_TTL_MS',
  'DEVICE_APPROVAL_GRACE_MS',
  'WEBAUTHN_CHALLENGE_TTL_MS',
  'WEBAUTHN_LOGIN_BUTTON_TTL_MS',
  'FIDO_MDS_FETCH_TIMEOUT_MS',
  'FIDO_MDS_REFRESH_MS',
  'FIDO_MDS_RETRY_AFTER_FAILURE_MS',
  'PASSWORD_BREACH_CHECK_TIMEOUT_MS',
  'LOGIN_ACCOUNT_LIMITER_WINDOW_MS',
  'LOGIN_ACCOUNT_LOCKOUT_WINDOW_MS',
  'LOGIN_ACCOUNT_LOCKOUT_MS',
  'TOTP_LOCKOUT_MS',
  'TOTP_LOGIN_CHALLENGE_TTL_MS',
  'MONGO_SERVER_SELECTION_MS',
  'MONGO_CONNECT_RETRY_BASE_MS',
  'MONGO_CONNECT_RETRY_MAX_MS',
  'EMAIL_SEND_TIMEOUT_MS',
  'INVITATION_SWEEP_INTERVAL_MS',
  'ORG_PURGE_SWEEP_INTERVAL_MS',
  'ORG_CASCADE_HTTP_TIMEOUT_MS',
  'ORG_CASCADE_REGISTRY_HTTP_TIMEOUT_MS',
  'CASCADE_OUTBOX_INTERVAL_MS',
  'CASCADE_OUTBOX_BACKOFF_BASE_MS',
  'CASCADE_OUTBOX_BACKOFF_MAX_MS',
  'CASCADE_OUTBOX_LEASE_MS',
  'DOMAIN_REVERIFY_INTERVAL_MS',
  'ORG_PURGE_CLAIM_STALE_MS',
  'KMS_VERIFY_INTERVAL_MS',
  'KMS_VERIFY_LEASE_MS',
  'OAUTH_PROVIDER_FETCH_TIMEOUT_MS',
  'OAUTH_STATE_TTL_MS',
  'OAUTH_CLEANUP_INTERVAL_MS',
  'OIDC_DOC_CACHE_TTL_MS',
  'SAML_CLOCK_SKEW_MS',
  'SAML_REQUEST_TTL_MS',
  'SAML_ASSERTION_REPLAY_TTL_MS',
  'SAML_HANDOFF_TTL_MS',
  'PLATFORM_SCRAPER_INTERVAL_MS',
  'AUDIT_RETENTION_PRUNE_INTERVAL_MS',
  'AUDIT_SPOOL_DRAIN_INTERVAL_MS',
  'AUDIT_HEAD_EXPORT_INTERVAL_MS',
  'AUDIT_HEAD_EXPORT_S3_TIMEOUT_MS',
  'IMPERSONATION_REAPER_INTERVAL_MS',
  'QUOTA_SERVICE_TIMEOUT_MS',
  'BILLING_SERVICE_TIMEOUT_MS',
  'BILLING_PROVISION_RETRY_BASE_MS',
  'BILLING_RECONCILE_INTERVAL_MS',
  'BILLING_PLAN_NOT_FOUND_RETRY_MS',
  'BILLING_RECONCILE_JITTER_MS',
  'COMPLIANCE_SERVICE_TIMEOUT_MS',
  'MESSAGE_SERVICE_TIMEOUT_MS',
  'RUNNER_KEY_REENCRYPT_TIMEOUT_MS',
  'PLUGIN_SECRET_REENCRYPT_TIMEOUT_MS',
  'REPORTING_SERVICE_TIMEOUT_MS',
  'IMPERSONATION_SESSION_TTL_MS',
  'IMPERSONATION_REQUEST_TTL_MS',
];

afterEach(() => { for (const name of TIMERS) delete process.env[name]; });

describe('millisecond knobs are capped at 2^31-1', () => {
  it('records every timer value past 2147483647 ms', async () => {
    process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
    process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
    for (const name of TIMERS) process.env[name] = '2147483648';
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    // Query strings force FRESH instances of the modules that read at import
    // (through variables: TypeScript cannot resolve a specifier with a query).
    const fresh: string[] = ['../src/config/index.js?timers', '../src/constants/scim.js?timers', '../src/constants/impersonation.js?timers'];
    for (const specifier of fresh) await import(specifier);
    const { readEveryPlatformSetting } = await import('../src/config/read-every-setting.js');
    readEveryPlatformSetting();
    expect(TIMERS.filter((name) => !envProblems().has(name))).toEqual([]);
  });
});
