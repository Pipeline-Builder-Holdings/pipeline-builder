// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform secret naming and sign-in, shared by `store-token` (which WRITES the
 * service-account key to Secrets Manager) and `setup-events` (which deploys the
 * Lambda that READS it). Both must agree on the same secret path, so the naming
 * lives here once: `{SECRETS_PATH_PREFIX}/{orgId}/platform` and its scoped
 * siblings, plus the login that obtains a PLATFORM_TOKEN when none is set.
 */

import { CoreConstants } from '@pipeline-builder/pipeline-core';
import axios from 'axios';
import { getApiConfig } from './config-loader.js';
import { printInfo, printSection, printSuccess, printWarning } from './output-utils.js';
import { requestCorrelationHeaders } from './request-context.js';
import { assertSslDisableAllowed, platformHttpsAgent } from './tls.js';
import { cliEnv } from '../config/cli.constants.js';

/** Login/secret options shared across the platform-secret helpers. */
export interface PlatformSecretOptions {
  /**
   * Login identifier (username OR email) for the NON-INTERACTIVE machine login
   * below. This is the only password path left in the CLI: `auth login` and
   * `auth pat` sign in through the browser (device authorization), but
   * `store-token` / `setup-events` run on hosts with nobody present to approve a
   * code, and what they mint is a machine credential, not a person's session.
   */
  readonly identifier?: string;
  readonly password?: string;
  readonly verifySsl?: boolean;
}

/**
 * The Secrets Manager path a stored machine credential lives at:
 * `{SECRETS_PATH_PREFIX}/{orgId}/{leaf}`.
 *
 * `leaf` is `platform` for the org's full-privilege automation credential, and
 * the scope's slug (`reporting-ingest`, `registry-push`) for a least-privilege
 * one — so a scoped credential can never clobber the platform one, and the
 * events Lambda's secret is a different object from CodeBuild's.
 */
export function secretNameForOrg(orgId: string, leaf: string = 'platform'): string {
  return `${CoreConstants.SECRETS_PATH_PREFIX}/${orgId}/${leaf}`;
}

/**
 * The secret a credential with path leaf `leaf` lives at, given the PLATFORM
 * credential's secret name: that name itself for `platform`, else its sibling
 * `…/<leaf>`. `PLATFORM_SECRET_NAME` names the platform secret (synth reads it
 * with `--store-tokens`), so a scoped credential must never be written to — or
 * read from — that name itself: the platform secret would then hold a key that
 * carries one scope and can do nothing else.
 */
export function siblingSecretName(platformSecretName: string, leaf: string): string {
  if (leaf === 'platform') return platformSecretName;
  return platformSecretName.includes('/')
    ? platformSecretName.replace(/[^/]*$/, leaf)
    : `${platformSecretName}-${leaf}`;
}

/** A capability scope as a secret-path leaf: `reporting:ingest` → `reporting-ingest`. */
export function scopeSecretLeaf(scope: string): string {
  return scope.replace(/[^a-z0-9]+/gi, '-');
}

/**
 * Ensure `process.env.PLATFORM_TOKEN` is set. No-op if it already is. Otherwise,
 * if login creds are available (`--identifier/--password` or `PLATFORM_IDENTIFIER`/
 * `PLATFORM_PASSWORD` env — the env path lets `provision` pass creds without
 * putting the password on the command line), log in and set PLATFORM_TOKEN.
 */
export async function ensurePlatformToken(options: PlatformSecretOptions): Promise<void> {
  if (cliEnv('PLATFORM_TOKEN')) return;
  const loginIdentifier = options.identifier || cliEnv('PLATFORM_IDENTIFIER');
  const loginPassword = options.password || cliEnv('PLATFORM_PASSWORD');
  if (!loginIdentifier || !loginPassword) return;

  if (options.password) {
    printWarning('Passing --password on the command line can expose it via shell history; prefer the PLATFORM_PASSWORD env var.');
  }

  printSection('Login');
  printInfo('Authenticating with identifier/password...');
  // Resolve the base URL WITHOUT demanding a token — this login step runs
  // pre-auth (no PLATFORM_TOKEN yet), so `getConfig()` would throw here. The
  // token-optional loader still honors config files + PLATFORM_BASE_URL/TLS env.
  const apiConfig = getApiConfig();
  // SECURITY: this inline login POSTs the password. Refuse to disable cert
  // verification in production (mirrors config-loader / login) so a MITM can't
  // harvest it; honored in non-production for self-signed dev platforms.
  if (options.verifySsl === false) {
    assertSslDisableAllowed('inline login');
  }
  const rejectUnauthorized = options.verifySsl === false ? false : apiConfig.api.rejectUnauthorized;
  const loginResponse = await axios.post(
    `${apiConfig.api.baseUrl}/api/auth/login`,
    // The server's loginSchema requires `identifier` (email OR username), not
    // `email` — sending `email` fails zod validation with a 400.
    { identifier: loginIdentifier, password: loginPassword },
    {
      headers: requestCorrelationHeaders(),
      httpsAgent: platformHttpsAgent(rejectUnauthorized),
      // axios has no default timeout: a platform that accepts the connection and
      // never answers would hang store-token / setup-events / provision forever.
      timeout: apiConfig.api.timeout,
    },
  );
  const loginData = loginResponse.data?.data ?? loginResponse.data;
  const loginToken = loginData?.accessToken;
  if (!loginToken || typeof loginToken !== 'string') {
    throw new Error('Login failed — no access token in response');
  }
  process.env.PLATFORM_TOKEN = loginToken;
  printSuccess('Login successful');
}
