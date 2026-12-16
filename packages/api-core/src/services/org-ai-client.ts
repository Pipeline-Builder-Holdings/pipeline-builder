// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org half of every AI call: is AI switched on for this organization, which
 * providers has it configured its OWN key for, and — when the call is going to
 * use one — the decrypted key.
 *
 * Platform holds both facts (the org's `aiEnabled` switch and its encrypted
 * `aiProviderKeys`), so they are INTERNAL reads on platform, gated by
 * `requireInternalService` to their contract callers and by the mesh on the
 * Istio targets:
 *
 *  - `GET /internal/ai/switch/:orgId`         → `{ aiEnabled }`: every service that
 *    honours the switch, and the ONLY read for ask-agent (Ask answers only with
 *    the Platform model) and message (its offers sentiment read), so neither
 *    learns which providers a tenant holds keys for. `requireOrgAIEnabled` uses it.
 *  - `GET /internal/ai/access/:orgId`         → `{ aiEnabled, providers: string[] }`:
 *    the services that resolve an org key (pipeline, plugin, reporting)
 *  - `GET /internal/ai/keys/:orgId/:provider` → `{ provider, apiKey, region? }` (audited on platform;
 *    `region` is the org's saved Amazon Bedrock region)
 *
 * KEY MATERIAL HANDLING. A key fetched here is held in process memory for at most
 * {@link ORG_AI_KEY_TTL_MS} (so a rotated or cleared key stops being used within
 * that window, and platform's read audit is not one row per model call), is never
 * logged, never written to Redis or any shared cache, and never placed in an error
 * message. Callers hand it straight to a model factory.
 *
 * FAILURE IS NOT A FALLBACK. An unreachable platform makes {@link fetchOrgAIAccess}
 * throw an {@link AIConfigurationError} rather than answer "enabled, no org keys":
 * that answer would silently bill the platform's key for an org that configured its
 * own, and would run AI for an org whose administrators switched it off.
 *
 * CROSS-REPLICA INVALIDATION. Platform bumps `orgai:v:<orgId>` in Redis on every
 * AI-config change (the org and each of its teams, since teams inherit). Each
 * lookup reads that version once and drops the org's cached switch and keys when
 * it moved, so a cleared key or a switch turned off takes effect on the next
 * request rather than when the TTL runs out. Without Redis, or when the version
 * read fails, the TTL alone applies.
 */

import type { NextFunction, Request, Response } from 'express';
import type { RedisCacheClient } from './cache-service.js';
import { createEnvRedisClient } from './env-redis.js';
import { createSafeClient } from './http-client.js';
import { serviceIdentity } from './service-keys.js';
import { apiCoreConfig } from '../config.js';
import { callInternal } from '../contracts/call.js';
import { PLATFORM_INTERNAL } from '../contracts/platform.js';
import { AIConfigurationError, AIDisabledError, AppError } from '../errors/app-errors.js';
import { getServiceAuthHeader } from '../middleware/service-tokens.js';
import { ErrorCode } from '../types/error-codes.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage, sendError } from '../utils/response.js';
import { serviceEndpoint } from '../utils/service-registry.js';

/** The two platform reads, defined once in `contracts/platform.ts`. */
const { orgAIAccess: ACCESS, orgAIKey: KEY, orgAISwitch: SWITCH } = PLATFORM_INTERNAL;

/** How long an org's switch + configured-provider list is reused (default 30s). */
export const ORG_AI_ACCESS_TTL_MS = apiCoreConfig.orgAi.accessTtlMs;
/** How long a decrypted org key is held in memory (default 60s; 0 disables caching). */
export const ORG_AI_KEY_TTL_MS = apiCoreConfig.orgAi.keyTtlMs;

/** An org's AI posture, as platform reports it. */
export interface OrgAIAccess {
  /** False when the org's administrators switched AI features off. */
  aiEnabled: boolean;
  /** Provider ids the org has configured its OWN key for (catalog ids). */
  providers: string[];
}

/** An org's saved key for one provider, with the region an Amazon Bedrock key is called in. */
export interface OrgAIKey {
  apiKey: string;
  /** Amazon Bedrock only: the org's saved region (`aiProviderRegions['amazon-bedrock']`). */
  region?: string;
}

/**
 * The org's change counter, written by platform ({@link publishOrgAIChange}) and
 * read here. Publisher and readers share this one prefix.
 */
export const ORG_AI_VERSION_KEY_PREFIX = 'orgai:v:';

/** The change-counter key of one org. */
export function orgAIVersionKey(orgId: string): string {
  return `${ORG_AI_VERSION_KEY_PREFIX}${orgId}`;
}

/** KEYS[1] = version key; ARGV[1] = ttl seconds. Atomic increment, TTL refreshed. */
const INCR_WITH_TTL_LUA = `
local v = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return v
`;

const logger = createLogger('org-ai-client');

/**
 * Platform side: record that the AI config of each of `orgIds` changed, so every
 * replica of every AI service drops its cached switch and keys for them on the
 * next lookup. Best-effort: never throws, and returns false when any publish did
 * not land (the callers' caches then expire by TTL). The TTL only needs to outlive
 * the readers' cache TTLs; a day leaves a wide margin.
 */
export async function publishOrgAIChange(redis: RedisCacheClient, orgIds: readonly string[], ttlSeconds = 86_400): Promise<boolean> {
  if (typeof redis.eval !== 'function') return false;
  const results = await Promise.all(orgIds.map(async (orgId) => {
    try {
      await redis.eval!(INCR_WITH_TTL_LUA, 1, orgAIVersionKey(orgId), Math.max(1, Math.floor(ttlSeconds)));
      return true;
    } catch (err) {
      logger.warn('Org AI change publish failed (callers fall back to their cache TTL)', { orgId, error: errorMessage(err) });
      return false;
    }
  }));
  return results.every(Boolean);
}

/** undefined = not yet built; null = no Redis configured. */
let versionRedis: RedisCacheClient | null | undefined;

function versionClient(): RedisCacheClient | null {
  if (versionRedis === undefined) {
    try {
      versionRedis = createEnvRedisClient<RedisCacheClient>('org-ai-version-reader');
    } catch (err) {
      logger.warn('Org AI version reader unavailable (cache TTL only)', { error: errorMessage(err) });
      versionRedis = null;
    }
  }
  return versionRedis;
}

/** Test seam: the Redis client the version reads use (`undefined` rebuilds it from the env). */
export function _setOrgAIVersionRedisForTests(client: RedisCacheClient | null | undefined): void {
  versionRedis = client;
}

/**
 * The org's published change counter: a string, `null` when none was published,
 * or `undefined` when it cannot be known (no Redis, or the read failed) — the
 * caller then trusts its TTL.
 */
async function currentVersion(orgId: string): Promise<string | null | undefined> {
  const redis = versionClient();
  if (!redis) return undefined;
  try {
    return await redis.get(orgAIVersionKey(orgId));
  } catch {
    return undefined;
  }
}

interface Cached<T> { value: T; expiresAt: number; version?: string | null }

/**
 * The live entry for `key` of `orgId`, checked against the org's published
 * version. A moved version drops every cached entry of the org. Returns the hit,
 * or the version to store a fresh read under.
 */
async function versionedGet<T>(
  cache: Map<string, Cached<T>>, key: string, orgId: string,
): Promise<{ hit: T } | { version: string | null | undefined }> {
  const version = await currentVersion(orgId);
  const hit = cacheGet(cache, key);
  if (hit === undefined) return { version };
  const stored = cache.get(key)!.version;
  if (version !== undefined && version !== stored) {
    resetOrgAICache(orgId);
    return { version };
  }
  return { hit };
}

const accessCache = new Map<string, Cached<OrgAIAccess>>();
const switchCache = new Map<string, Cached<boolean>>();
const keyCache = new Map<string, Cached<OrgAIKey>>();

/** The live entry for `key`; an expired one is deleted, never just skipped. */
function cacheGet<T>(cache: Map<string, Cached<T>>, key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt > Date.now()) return hit.value;
  cache.delete(key);
  return undefined;
}

/**
 * Store `value` for `ttlMs` (a non-positive TTL caches nothing), first sweeping
 * every expired entry of BOTH caches, so a key read once is not held in memory
 * past its TTL and the maps don't grow with every org ever seen.
 */
function cacheSet<T>(cache: Map<string, Cached<T>>, key: string, value: T, ttlMs: number, version?: string | null): void {
  if (ttlMs <= 0) return;
  const now = Date.now();
  for (const c of [accessCache, switchCache, keyCache] as Array<Map<string, Cached<unknown>>>) {
    for (const [k, v] of c) if (v.expiresAt <= now) c.delete(k);
  }
  cache.set(key, { value, expiresAt: now + ttlMs, version });
}

let client: ReturnType<typeof createSafeClient> | undefined;
function platform(): ReturnType<typeof createSafeClient> {
  client ??= createSafeClient({ ...serviceEndpoint('platform'), timeout: 5_000 });
  return client;
}

/** A service token scoped to the org being asked about — platform binds the read to it. */
function authFor(orgId: string): Record<string, string> {
  return { Authorization: getServiceAuthHeader({ serviceName: serviceIdentity(), orgId, role: 'member' }) };
}

/**
 * The org's AI switch and the providers it has its own key for. Cached
 * {@link ORG_AI_ACCESS_TTL_MS}. Throws {@link AIConfigurationError} (503) when platform
 * cannot answer — see the module comment for why that is not "enabled".
 */
export async function fetchOrgAIAccess(orgId: string): Promise<OrgAIAccess> {
  const cached = await versionedGet(accessCache, orgId, orgId);
  if ('hit' in cached) return cached.hit;

  const result = await callInternal(platform(), ACCESS, { params: { orgId }, options: { headers: authFor(orgId) } });
  if (!result.ok || result.status !== 200) {
    throw new AIConfigurationError('The organization\'s AI settings could not be read, so no AI request was made. Try again shortly.');
  }
  // The contract drops non-string provider ids and reads a missing list as none.
  const value: OrgAIAccess = { aiEnabled: result.data.aiEnabled, providers: result.data.providers };
  cacheSet(accessCache, orgId, value, ORG_AI_ACCESS_TTL_MS, cached.version);
  return value;
}

/**
 * The org's decrypted key for `provider` (and, for Amazon Bedrock, its saved region). Call ONLY after {@link fetchOrgAIAccess}
 * listed the provider. Throws {@link AIConfigurationError} when the key cannot be
 * loaded — the caller must then fail the request, never fall back to the platform key.
 */
export async function fetchOrgAIKey(orgId: string, provider: string): Promise<OrgAIKey> {
  const cacheKey = `${orgId}\u0000${provider}`;
  const cached = await versionedGet(keyCache, cacheKey, orgId);
  if ('hit' in cached) return cached.hit;

  const result = await callInternal(platform(), KEY, { params: { orgId, provider }, options: { headers: authFor(orgId) } });
  const apiKey = result.ok && result.status === 200 ? result.data.apiKey : undefined;
  if (apiKey === undefined) {
    // Status only: the body is never echoed, and the key is never in a message.
    throw new AIConfigurationError(
      `The organization's ${provider} API key could not be loaded, so the request was not sent. `
      + 'It was NOT retried on the platform\'s key — re-save the key in Settings, or try again shortly.',
    );
  }
  const value: OrgAIKey = result.ok && result.data.region ? { apiKey, region: result.data.region } : { apiKey };
  cacheSet(keyCache, cacheKey, value, ORG_AI_KEY_TTL_MS, cached.version);
  return value;
}

/**
 * The org's AI switch alone (the effective one: a team is off when an ancestor
 * is). Cached {@link ORG_AI_ACCESS_TTL_MS}, invalidated like the access read.
 * Throws {@link AIConfigurationError} (503) when platform cannot answer.
 */
export async function fetchOrgAISwitch(orgId: string): Promise<boolean> {
  const cached = await versionedGet(switchCache, orgId, orgId);
  if ('hit' in cached) return cached.hit;

  const result = await callInternal(platform(), SWITCH, { params: { orgId }, options: { headers: authFor(orgId) } });
  if (!result.ok || result.status !== 200) {
    throw new AIConfigurationError('The organization\'s AI settings could not be read, so no AI request was made. Try again shortly.');
  }
  cacheSet(switchCache, orgId, result.data.aiEnabled, ORG_AI_ACCESS_TTL_MS, cached.version);
  return result.data.aiEnabled;
}

/**
 * Throw {@link AIDisabledError} (403 `AI_DISABLED`) when the org switched AI off,
 * reading the switch alone: for a caller that never resolves an org key.
 */
export async function assertOrgAISwitchOn(orgId: string): Promise<void> {
  if (!(await fetchOrgAISwitch(orgId))) throw new AIDisabledError();
}

/**
 * Throw {@link AIDisabledError} (403 `AI_DISABLED`) when the org switched AI off,
 * and answer its access (switch + saved-key providers): for the services that
 * resolve an org key. A caller that only honours the switch uses
 * {@link assertOrgAISwitchOn}.
 */
export async function assertOrgAIEnabled(orgId: string): Promise<OrgAIAccess> {
  const access = await fetchOrgAIAccess(orgId);
  if (!access.aiEnabled) throw new AIDisabledError();
  return access;
}

/**
 * Route guard: refuse every AI entry point for an org whose administrators switched
 * AI off (403 `AI_DISABLED`), or whose settings platform cannot confirm (503). Mount
 * AFTER auth and BEFORE any quota reservation, so a disabled org is never charged.
 */
export async function requireOrgAIEnabled(req: Request, res: Response, next: NextFunction): Promise<void> {
  const orgId = req.user?.organizationId;
  if (!orgId) {
    sendError(res, 403, 'No organization associated with this request', ErrorCode.INSUFFICIENT_PERMISSIONS);
    return;
  }
  try {
    await assertOrgAISwitchOn(String(orgId));
  } catch (err) {
    // AIDisabledError / AIConfigurationError carry a message written for the
    // caller. Anything else (a signing-key ServiceKeyError naming a file path, a
    // ContractRequestError naming the internal endpoint) is an internal fault:
    // answer a generic 503 rather than echoing its message.
    if (err instanceof AppError) {
      sendError(res, err.statusCode, err.message, err.code);
    } else {
      sendError(res, 503, 'The organization\'s AI settings could not be read. Try again shortly.', ErrorCode.SERVICE_UNAVAILABLE);
    }
    return;
  }
  next();
}

/** Drop the cached org AI posture + keys (tests; an org whose settings just changed). */
export function resetOrgAICache(orgId?: string): void {
  if (orgId === undefined) {
    accessCache.clear();
    switchCache.clear();
    keyCache.clear();
    return;
  }
  accessCache.delete(orgId);
  switchCache.delete(orgId);
  for (const k of keyCache.keys()) if (k.startsWith(`${orgId}\u0000`)) keyCache.delete(k);
}

/** Test seam: how many entries each cache holds. */
export function _orgAICacheSizesForTests(): { access: number; switches: number; keys: number } {
  return { access: accessCache.size, switches: switchCache.size, keys: keyCache.size };
}
