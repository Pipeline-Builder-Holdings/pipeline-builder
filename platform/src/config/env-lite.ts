// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Environment settings for modules that must NOT load `config/index.ts`.
 *
 * The main config runs platform's boot-time guards at import (a missing
 * `MONGODB_URI` / `SECRET_ENCRYPTION_KEY` throws). The auth middleware and the
 * helpers it imports run on every route chain and in many test suites that
 * have no business booting those guards, so the handful of settings they need
 * live here instead: parsed through api-core's shared readers, with no other
 * dependency. Every value is read on access, so an operator's change (e.g. the
 * bootstrap email list) and a test's per-case stub both take effect without a
 * reload. Documented in docs/environment-variables.md with the rest.
 */

import { envBool, envInt, MAX_TIMER_MS, envList, envOneOf, envStr } from '@pipeline-builder/api-core';

export const envLite = {
  /**
   * Path the refresh cookie is scoped to, as the BROWSER sees it. nginx strips
   * the `/api` prefix before proxying, so this is the public path.
   */
  get refreshCookiePath(): string {
    return envStr('AUTH_REFRESH_COOKIE_PATH', '/api/auth/refresh');
  },

  /**
   * PUBLIC path the login-binding cookie (helpers/login-binding.ts) is scoped
   * to: the OAuth/SSO callback, SAML completion and OAuth invitation-accept
   * endpoints all live under `/api` as the browser sees it.
   */
  get loginBindingCookiePath(): string {
    return envStr('AUTH_LOGIN_BINDING_COOKIE_PATH', '/api');
  },

  /**
   * `Secure` on the session cookies. Every shipped target terminates TLS in
   * front of the gateway and browsers treat `http://localhost` as a secure
   * context, so this stays on by default. `AUTH_COOKIE_SECURE=false` is for a
   * plain-http deployment on a non-localhost hostname, where the browser would
   * drop the cookie and no session could ever refresh.
   */
  get authCookieSecure(): boolean {
    return envBool('AUTH_COOKIE_SECURE', true);
  },

  /**
   * Refresh-token lifetime in seconds — the same variable (and default) as
   * `config.auth.refreshToken.expiresIn`, so the cookie's Max-Age never
   * disagrees with the token inside it.
   */
  get refreshTokenExpiresInSeconds(): number {
    return envInt('REFRESH_TOKEN_EXPIRES_IN', 2592000, { min: 1 });
  },

  /** Per-org KMS data keys for secret encryption (opt-in). */
  get perOrgKmsEnabled(): boolean {
    return envBool('SECRET_ENCRYPTION_PER_ORG_KMS', false);
  },

  /**
   * Postgres RLS context enforcement mode (reported, not enforced, here). Unset,
   * it is the mode pipeline-data actually enforces: strict in production, warn
   * elsewhere. A value outside the three is recorded (pipeline-data refuses it too).
   */
  get rlsContextMode(): string {
    return envOneOf('RLS_CONTEXT_MODE', ['silent', 'warn', 'strict'], process.env.NODE_ENV === 'production' ? 'strict' : 'warn');
  },

  /**
   * Operator-authorized platform super-admin emails (`BOOTSTRAP_SUPERADMIN_EMAILS`,
   * comma-separated), normalized to lowercase. Unset in customer/SaaS
   * environments, where the set is empty and nobody is authorized.
   */
  get bootstrapSuperAdminEmails(): Set<string> {
    return new Set(envList('BOOTSTRAP_SUPERADMIN_EMAILS').map((e) => e.toLowerCase()));
  },

  /** Requests the impersonation reaper expires per pass (bounds the per-row
   *  audit fan-out; a backlog drains over successive sweeps). */
  get impersonationReapBatchSize(): number {
    return envInt('IMPERSONATION_REAP_BATCH_SIZE', 500, { min: 1 });
  },

  /** Rows `/audit/verify` streams per cursor batch while walking a chain
   *  (helpers/audit-chain.ts, imported by every audit write). */
  get auditChainVerifyBatchSize(): number {
    return envInt('AUDIT_CHAIN_VERIFY_BATCH_SIZE', 500, { min: 1 });
  },

  /** The internal reporting reads (controllers/reporting-internal.ts): the most
   *  reader ids one report-readers answer carries (the rest reported as
   *  `truncated`), how many memberships each lookup batch resolves (bounded so
   *  one org cannot flood Mongo), and the most admin memberships one
   *  org-entitlement answer checks. */
  get reportReadersCap(): number {
    return envInt('REPORT_READERS_CAP', 500, { min: 1 });
  },
  get reportReadersResolveBatchSize(): number {
    return envInt('REPORT_READERS_RESOLVE_BATCH_SIZE', 25, { min: 1 });
  },
  get reportEntitlementAdminCap(): number {
    return envInt('REPORT_ENTITLEMENT_ADMIN_CAP', 50, { min: 1 });
  },

  /** Most domains one org may register for domain-join (abuse / squatting bound). */
  get orgMaxDomains(): number {
    return envInt('ORG_MAX_DOMAINS', 20, { min: 1 });
  },

  /** Bound on the domain-ownership DNS TXT lookup, so a slow or hostile
   *  resolver cannot hang the verify request. */
  get domainDnsTimeoutMs(): number {
    return envInt('DOMAIN_DNS_TIMEOUT_MS', 4000, { min: 500, max: MAX_TIMER_MS });
  },

  /** Mongo `maxTimeMS` on the member-roster search aggregation. */
  get memberSearchMaxTimeMs(): number {
    return envInt('ORG_MEMBER_SEARCH_MAX_TIME_MS', 5000, { min: 500, max: MAX_TIMER_MS });
  },

  /** Wall-clock cap on fetching an org's SAML IdP metadata URL in self-setup. */
  get samlMetadataFetchTimeoutMs(): number {
    return envInt('SAML_METADATA_FETCH_TIMEOUT_MS', 5000, { min: 500, max: MAX_TIMER_MS });
  },

  /** How long a just-rotated refresh token still yields the pair that replaced
   *  it (two tabs / a CLI retry refreshing at once) instead of reading as reuse
   *  and revoking the slot (helpers/refresh-grace.ts). Read once, at load. */
  get refreshTokenReuseGraceMs(): number {
    return envInt('REFRESH_TOKEN_REUSE_GRACE_MS', 30_000, { min: 1000, max: 300_000 });
  },

  /** A pending domain-join request nobody acts on for this long is removed
   *  (the person may ask again). */
  get joinRequestPendingTtlDays(): number {
    return envInt('JOIN_REQUEST_PENDING_TTL_DAYS', 30, { min: 1 });
  },

  /** How long an MFA-reset request waits for a second admin before it can no
   *  longer be approved (services/mfa-recovery.ts). */
  get mfaResetRequestTtlMs(): number {
    return envInt('MFA_RESET_REQUEST_TTL_MS', 86_400_000, { min: 60_000, max: MAX_TIMER_MS });
  },

  /** Break-glass rate limit (services/impersonation-service.ts): emergency
   *  accesses per sysadmin per rolling window. Exceeding it never refuses (that
   *  would be a lockout during the incident) — it ESCALATES to a second sysadmin. */
  get breakglassWindowDays(): number {
    return envInt('IMPERSONATION_BREAKGLASS_WINDOW_DAYS', 30, { min: 1 });
  },
  get breakglassCap(): number {
    return envInt('IMPERSONATION_BREAKGLASS_CAP', 5, { min: 1 });
  },

  /** `BOOTSTRAP_SETUP_WINDOW_MS`, or undefined when unset / not a positive integer. */
  get bootstrapSetupWindowMs(): number | undefined {
    const ms = envInt('BOOTSTRAP_SETUP_WINDOW_MS', 0);
    return ms > 0 ? ms : undefined;
  },
};
