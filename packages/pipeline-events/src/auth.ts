// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Reporting-API authentication. The stored credential is an OPAQUE
 * service-account key (`pb_sa_…`), traded at platform for a short-lived JWT.
 * Nothing is verified here: an opaque key has no claims and no signature, and
 * the exchange re-reads the account, its org and the key's own state every time,
 * which is what makes a revocation take effect within one token lifetime.
 *
 * Contract: cache the token in the warm container, refresh EARLY (before
 * expiry) so a batch never presents a token that dies mid-flight, and fail the
 * batch on an exchange failure rather than shipping events unauthenticated.
 */

import { createPlatformCredential } from '@pipeline-builder/pipeline-core/runtime';
import { loadEventsConfig, PLATFORM_ACCESS_KEY_ENV } from './config.js';
import { fetchWithTimeout, log } from './util.js';

/** Refresh at this fraction of the token's life — never at the last moment. */
const TOKEN_REFRESH_FRACTION = 0.8;
// No floor on the cached lifetime: a floor longer than the token's own life
// would serve a dead token. The cache always expires strictly inside it.

/**
 * The service-account key: `PLATFORM_ACCESS_KEY` if set, otherwise the
 * `password` field of the Secrets Manager secret named by `PLATFORM_SECRET_NAME`.
 * A stored JWT is refused loudly, naming the fix, instead of failing later as an
 * opaque 401 from the reporting API.
 */
const credential = createPlatformCredential({
  secretName: () => loadEventsConfig().platformSecretName,
  envKeyVar: PLATFORM_ACCESS_KEY_ENV,
});

let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;
/**
 * The exchange in flight, shared by every concurrent caller: a cold container
 * resolves each record of a batch in parallel, and platform rate-limits the
 * exchange per key, so N callers must not make N exchanges.
 */
let inflight: Promise<string> | null = null;
/**
 * Bumped by every invalidation. An exchange caches its token only if no
 * invalidation happened while it ran: one still in flight when a 401 declared
 * the credential dead would otherwise cache that dead credential's token.
 */
let generation = 0;

/**
 * Trade the stored key for a short-lived platform token, cached per warm
 * container until it is 80% through its life. Throws on any failure, which fails
 * the batch so SQS retries it — an unauthenticated ship is never an option.
 */
export async function getAuthToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedTokenExpiresAt) return cachedToken;
  if (!inflight) {
    const exchange = exchangeKey();
    inflight = exchange;
    // Cleared on settle either way, so a failed exchange is retried by the next call.
    void exchange.finally(() => { if (inflight === exchange) inflight = null; }).catch(() => undefined);
  }
  return inflight;
}

/** One exchange of the stored key for a token; caches the result. */
async function exchangeKey(): Promise<string> {
  const startedAt = generation;
  const baseUrl = loadEventsConfig().platformBaseUrl;
  if (!baseUrl) throw new Error('PLATFORM_BASE_URL environment variable is required');
  const key = await credential.getKey();

  // The reporting budget (REPORTING_FETCH_TIMEOUT_MS): the exchange is a call to our
  // own platform, like every other non-forge call in this package.
  const res = await fetchWithTimeout(`${baseUrl}/api/auth/token/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ key }),
  });

  if (!res.ok) {
    // A rejected key is the one failure an operator has to act on, and platform
    // deliberately answers every refusal the same way — so say what to check
    // rather than echoing an undifferentiated 401.
    if (res.status === 401 || res.status === 403) {
      // Forget the KEY too, not just the token: a rotation (store-token, the
      // token-renew Lambda) revokes the old key at once, and a warm container
      // that kept it would re-present the dead key on every batch until it
      // recycled. The next batch re-reads the secret and picks up the new one.
      credential.invalidate();
      throw new Error(
        `Access-key exchange refused (${res.status}) — the stored key is unknown, revoked, expired, `
        + 'its service account is disabled, or this address is outside the key’s IP allowlist',
      );
    }
    throw new Error(`Access-key exchange failed: ${res.status}`);
  }

  const body = await res.json().catch(() => ({})) as { data?: { accessToken?: string; expiresIn?: number } };
  const accessToken = body.data?.accessToken;
  if (!accessToken) throw new Error('Access-key exchange returned no access token');

  const ttlMs = (typeof body.data?.expiresIn === 'number' && body.data.expiresIn > 0 ? body.data.expiresIn : 300) * 1000;
  if (startedAt === generation) {
    cachedToken = accessToken;
    cachedTokenExpiresAt = Date.now() + ttlMs * TOKEN_REFRESH_FRACTION;
  }
  log.info('Exchanged the stored service-account key for a platform token');
  return accessToken;
}

/**
 * Drop everything the container holds about its credential after a 401/403 from
 * the API: the token, and the KEY — the token-renew Lambda rotates the secret
 * underneath us, so a warm container that only re-exchanged would keep
 * presenting the retired key forever. An env-provided key cannot change without
 * a new container, so it is kept. `staleToken` (the token the 401 answered) makes
 * concurrent 401s for one token share a single re-exchange.
 */
export function invalidateCredential(staleToken?: string): void {
  // A caller naming the token its 401 came from does not invalidate again when the
  // credential has already moved on: a newer token is cached, or a re-exchange
  // (started by a concurrent caller's invalidation) is in flight. Without this a
  // refused batch's per-event resends each re-read the key and re-exchanged.
  if (staleToken !== undefined && staleToken !== cachedToken && (cachedToken !== null || inflight !== null)) return;
  generation += 1;
  inflight = null;
  cachedToken = null;
  cachedTokenExpiresAt = 0;
  credential.invalidate();
}

/** @internal Test-only: forget every cached credential. */
export function _resetAuthForTests(): void {
  inflight = null;
  cachedToken = null;
  cachedTokenExpiresAt = 0;
  credential.reset();
}
