// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import { createLogger, sendError, ErrorCode, createEnvRedisClient, emitCounter, errorMessage, stableStringify } from '@pipeline-builder/api-core';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import type { Request, Response, NextFunction } from 'express';
import { apiServerConfig } from '../config.js';

const logger = createLogger('idempotency');

/**
 * What a log line carries in place of the store key: its SHA-256, truncated.
 * The store key embeds the org id, the user id and the client's Idempotency-Key,
 * none of which belongs in a log; the hash still correlates one key's lines.
 */
function logKey(fullKey: string): string {
  return createHash('sha256').update(fullKey).digest('hex').slice(0, 16);
}

/**
 * Short, stable fingerprint of a request body, stored in the {@link CachedEntry}
 * (NOT part of the store key). A request reusing a key with a DIFFERENT
 * fingerprint is a client bug and is refused 422 `IDEMPOTENCY_KEY_REUSED`, as
 * the IETF Idempotency-Key draft prescribes — running it as a fresh operation
 * would perform a second mutation in exactly the retry case the key exists for.
 * Empty/absent bodies collapse to '-' so body-less mutations stay unaffected.
 */
function bodyFingerprint(body: unknown): string {
  if (body === undefined || body === null) return '-';
  if (typeof body === 'object' && Object.keys(body as object).length === 0) return '-';
  try {
    return createHash('sha256').update(stableStringify(body)).digest('hex').slice(0, 16);
  } catch {
    // Non-serializable body (e.g. a stream/circular ref): skip fingerprinting
    // rather than fail the request — key stays scoped by method+route+org.
    return '-';
  }
}

/**
 * How a cached body was produced, so a replay sends the SAME bytes back:
 * - `json`: an object/array/number/boolean/null sent via `res.json` / `res.send(obj)`
 * - `string`: a string body (`res.send('<html>')`, `res.end('text')`) — replayed as-is,
 *   never re-encoded as a JSON string literal
 * - `buffer`: binary (`res.send(Buffer)`), stored base64 so it survives JSON storage
 * - `empty`: no body (204, `res.end()`, and the in-flight reservation placeholder)
 */
type CachedBodyKind = 'json' | 'string' | 'buffer' | 'empty';

interface CachedEntry {
  statusCode: number;
  /** {@link bodyFingerprint} of the request that claimed the key. */
  fingerprint: string;
  /**
   * Set when the response body was larger than `IDEMPOTENCY_MAX_BODY_BYTES` and
   * was not stored: the replay sends the status (and `Location`) with
   * `Idempotency-Replayed: body-omitted`.
   */
  bodyOmitted?: boolean;
  /** The original `Location` header, kept for a body-omitted replay. */
  location?: string;
  body: unknown;
  /** See {@link CachedBodyKind}. */
  bodyKind: CachedBodyKind;
  /** The original `Content-Type`, replayed for `string`/`buffer` bodies. */
  contentType?: string;
  expiresAt: number;
  /** Reservation placeholder: the request is in-flight, no real response yet.
   *  A duplicate that sees a pending entry is rejected with 409, not replayed. */
  pending?: boolean;
}

/**
 * Pluggable backend for idempotency-key replay cache. The default in-memory
 * implementation works fine single-replica; a Redis-backed implementation
 * is required for correct deduplication across horizontally-scaled replicas
 * (otherwise two replicas behind a load-balancer cache independently and a
 * retry hitting a different pod won't replay).
 */
export interface IdempotencyStore {
  get(key: string): Promise<CachedEntry | null>;
  set(key: string, entry: CachedEntry, ttlSeconds: number): Promise<void>;
  /**
   * Atomically claim `key` IFF it is currently absent. Returns `true` when THIS
   * caller set the entry (won the race), `false` when an entry already exists.
   * This is what serializes concurrent first-time requests that share an
   * Idempotency-Key — a plain get-then-set leaves a window where two requests
   * both see "not cached" and both execute the mutation.
   */
  reserve(key: string, entry: CachedEntry, ttlSeconds: number): Promise<boolean>;
  /** Remove a key — releases a reservation after a non-cacheable (non-2xx) response. */
  delete(key: string): Promise<void>;
}

/** Default in-memory store. Single-replica only. Exported for testing. */
export function createMemoryStore(): IdempotencyStore {
  const map = new Map<string, CachedEntry>();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of map) {
      if (now > v.expiresAt) map.delete(k);
    }
  }, CoreConstants.IDEMPOTENCY_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  /** Return the live (non-expired) entry, evicting it lazily if expired. */
  const live = (key: string): CachedEntry | null => {
    const entry = map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      map.delete(key);
      return null;
    }
    return entry;
  };
  /**
   * At capacity, evict the OLDEST entry (Map preserves insertion order) rather
   * than silently dropping the NEW key — otherwise, once full, the store stops
   * deduplicating fresh requests until the TTL sweep runs. Stays bounded; favors
   * recent keys (most likely to be retried).
   */
  const evictIfFull = (key: string): void => {
    if (!map.has(key) && map.size >= CoreConstants.IDEMPOTENCY_MAX_STORE_SIZE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  };
  return {
    async get(key) {
      return live(key);
    },
    async set(key, entry) {
      evictIfFull(key);
      map.set(key, entry);
    },
    async reserve(key, entry) {
      // Atomic in a single-threaded runtime: no await between the liveness check
      // and the set, so two concurrent callers can't both observe "absent".
      if (live(key)) return false;
      evictIfFull(key);
      map.set(key, entry);
      return true;
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

/**
 * Minimal Redis surface the idempotency store needs (an ioredis subset).
 * `set` supports the variadic option tail: `SET key val EX <ttl> [NX]`, which
 * returns `'OK'` on success and `null` when an `NX` set was refused.
 */
export interface RedisIdempotencyClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: (string | number)[]): Promise<string | null>;
  del(key: string): Promise<number>;
}

const REDIS_KEY_PREFIX = 'idem:';

/**
 * Redis-backed {@link IdempotencyStore} for correct deduplication across
 * horizontally-scaled replicas. `reserve` maps to an atomic `SET … NX` so two
 * pods behind a load-balancer can't both win a first-time request sharing an
 * Idempotency-Key; a retry landing on ANY pod sees the same committed response.
 * Redis TTL owns expiry (the `CachedEntry.expiresAt` field is carried only for
 * API-shape parity with the memory store).
 */
export function createRedisIdempotencyStore(redis: RedisIdempotencyClient): IdempotencyStore {
  const k = (key: string): string => `${REDIS_KEY_PREFIX}${key}`;
  return {
    async get(key) {
      const raw = await redis.get(k(key));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as CachedEntry;
      } catch {
        // Corrupt entry → treat as absent so the request proceeds fresh.
        return null;
      }
    },
    async set(key, entry, ttlSeconds) {
      await redis.set(k(key), JSON.stringify(entry), 'EX', Math.max(1, ttlSeconds));
    },
    async reserve(key, entry, ttlSeconds) {
      // Atomic claim: SET key val EX ttl NX → 'OK' only if the key was absent.
      const res = await redis.set(k(key), JSON.stringify(entry), 'EX', Math.max(1, ttlSeconds), 'NX');
      return res === 'OK';
    },
    async delete(key) {
      await redis.del(k(key));
    },
  };
}

/**
 * Build a Redis-backed idempotency store from the shared env Redis (the same
 * `REDIS_URL` / `REDIS_SENTINELS` wiring the rate-limiter and audit-spool use).
 * Returns `null` when Redis isn't configured/available so the caller keeps the
 * in-memory default (single-replica correctness). Never throws.
 */
export function createEnvRedisIdempotencyStore(): IdempotencyStore | null {
  const client = createEnvRedisClient<RedisIdempotencyClient>('idempotency');
  if (!client) return null;
  logger.info('Redis idempotency store initialized');
  return createRedisIdempotencyStore(client);
}

const memoryStore = createMemoryStore();

/**
 * Process-wide default store used by `idempotencyMiddleware()` when no explicit
 * `store` is passed. Defaults to the in-memory store; `createApp` promotes it to
 * the shared env-Redis store (multi-replica dedup) at startup via
 * {@link setIdempotencyStore}. The route factories keep calling
 * `idempotencyMiddleware()` with no args and transparently pick this up.
 */
let defaultStore: IdempotencyStore = memoryStore;

/** Inject the process-wide idempotency store (e.g. a Redis-backed one). */
export function setIdempotencyStore(store: IdempotencyStore): void {
  defaultStore = store;
}

/** The current process-wide default store (in-memory unless overridden). */
export function getIdempotencyStore(): IdempotencyStore {
  return defaultStore;
}

/**
 * Marks a request idempotency has already handled. Route chains are stacked —
 * several `app.use(prefix, ...createAuthenticatedWithOrgRoute(), router)` mounts
 * share a prefix, and a request that falls through the first router runs the
 * next chain's idempotency middleware again. That second pass found its OWN
 * pending reservation and answered 409.
 */
const IDEMPOTENCY_HANDLED = Symbol('pipeline-builder.idempotency.handled');

/**
 * `res.locals` key set to `true` when the response was REPLAYED from the
 * idempotency cache instead of running the handler. A replay did no work, so
 * anything that bills per successful response (`meterQuotaOnSuccess`) must skip
 * it — the original request already paid. Use {@link isIdempotentReplay}.
 */
const IDEMPOTENT_REPLAY_LOCAL = 'idempotentReplay';

/** `res.locals` key: the server's request deadline answered this request (see {@link markRequestTimedOut}). */
const REQUEST_TIMED_OUT_LOCAL = 'requestTimedOut';
/** `res.locals` key: extends this request's pending reservation (see {@link extendIdempotencyReservation}). */
const EXTEND_RESERVATION_LOCAL = 'idempotencyExtendReservation';

/**
 * Mark `res` as answered by the server-wide request deadline, BEFORE that 503
 * is sent. The handler keeps running and may still commit, so the reservation
 * must stay pending rather than be released by the 503: the handler's own
 * (late) completion settles it, and a retry meanwhile gets 409.
 */
export function markRequestTimedOut(res: Response): void {
  (res.locals ??= {})[REQUEST_TIMED_OUT_LOCAL] = true;
}

/**
 * Keep this request's pending reservation alive for `ms`. Called by a route
 * that moves its own deadline past the default pending TTL
 * (`extendRequestTimeout`): otherwise a retry arriving after the pending TTL but
 * before the handler finishes would find no reservation and run the mutation
 * a second time. A no-op for a request with no reservation.
 */
export function extendIdempotencyReservation(res: Response, ms: number): void {
  const extend = res.locals?.[EXTEND_RESERVATION_LOCAL] as ((ms: number) => void) | undefined;
  extend?.(ms);
}

/** True when `res` is a replay of a cached idempotent response. */
export function isIdempotentReplay(res: Response): boolean {
  return res.locals?.[IDEMPOTENT_REPLAY_LOCAL] === true;
}

/**
 * The store key a request's `Idempotency-Key` is recorded under, or `undefined`
 * when the request has no org to namespace it by (unauthenticated — skipped).
 *
 * Namespace by orgId to prevent cross-org cache collisions. Prefer the VERIFIED
 * auth org (`req.user`, populated by requireAuth after signature verification)
 * over `req.context.identity`, which some services populate pre-auth from an
 * UNVERIFIED token peek — namespacing a mutation's replay cache on an
 * unverified, caller-influenced org id would be unsafe.
 *
 * Namespace the stored key by (method, route, org) so an Idempotency-Key is
 * scoped to ONE specific endpoint. Reusing a single key across two routes (e.g.
 * POST /pipelines then POST /plugins) must not replay the first endpoint's 2xx
 * for the second — the store is a module-level singleton shared by every route.
 * The BODY is deliberately not part of the key: its fingerprint is stored in the
 * entry, and a mismatch is refused 422 (see {@link bodyFingerprint}). Also namespace by
 * the VERIFIED user. `Idempotency-Key` is chosen by the client, so two users in
 * the same org sending the same body with the same key collided: the second
 * user's mutation was SKIPPED and they were served the first user's cached
 * response. Falls back to the org alone only when there is no verified subject
 * (service principals carry one).
 */
function idempotencyStoreKey(req: Request, key: string): string | undefined {
  const orgId = req.user?.organizationId || req.context?.identity?.orgId;
  if (!orgId) return undefined;
  const sub = req.user?.sub;
  // The CONCRETE path, never the route pattern: `req.route.path` is `/:id`, so
  // the same key + body on `/pipelines/a` and `/pipelines/b` (e.g. two DELETEs)
  // shared one entry and the second replayed the first's response without
  // running. `baseUrl + path` is also the same full path in every mount
  // context (requireAuth's pre-check runs at a different mount than the route).
  const routePath = (req.baseUrl ?? '') + (req.path ?? '');
  return `${req.method}:${routePath}:${orgId}:${sub ?? '-'}:${key}`;
}

/** The response's Content-Type header, when set (test doubles may lack getHeader). */
function responseContentType(res: Response): string | undefined {
  const getHeader = (res as { getHeader?: (name: string) => unknown }).getHeader;
  const ct = typeof getHeader === 'function' ? getHeader.call(res, 'Content-Type') : undefined;
  return typeof ct === 'string' && ct ? ct : undefined;
}

/** The response's Location header, when set (kept for a body-omitted replay). */
function responseLocation(res: Response): string | undefined {
  const getHeader = (res as { getHeader?: (name: string) => unknown }).getHeader;
  const loc = typeof getHeader === 'function' ? getHeader.call(res, 'Location') : undefined;
  return typeof loc === 'string' && loc ? loc : undefined;
}

/** Bytes an encoded body takes in the store (what the cap is measured on). */
function encodedBodyBytes(encoded: Pick<CachedEntry, 'body' | 'bodyKind'>): number {
  if (encoded.bodyKind === 'empty') return 0;
  const text = encoded.bodyKind === 'json' ? JSON.stringify(encoded.body) ?? '' : String(encoded.body);
  return Buffer.byteLength(text, 'utf8');
}

/** Encode a captured body for storage (JSON-safe for the Redis store). */
function encodeBody(body: unknown, viaJson: boolean): Pick<CachedEntry, 'body' | 'bodyKind'> {
  if (viaJson) return { body: body ?? null, bodyKind: 'json' };
  if (body === undefined || body === null) return { body: null, bodyKind: 'empty' };
  if (typeof body === 'string') return { body, bodyKind: 'string' };
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return { body: Buffer.from(body as Uint8Array).toString('base64'), bodyKind: 'buffer' };
  }
  // res.send(object) → express sends it as JSON.
  return { body, bodyKind: 'json' };
}

/**
 * Replay a cached response as it was first sent: a JSON value through
 * `res.json`, a string or binary body verbatim with its original Content-Type
 * (`res.json` double-encoded a string and turned a Buffer into
 * `{"type":"Buffer",...}`), and an empty body as an empty response.
 */
function replayCached(res: Response, cached: CachedEntry): void {
  res.status(cached.statusCode);
  if (cached.bodyOmitted) {
    res.setHeader('Idempotency-Replayed', 'body-omitted');
    if (cached.location) res.setHeader('Location', cached.location);
    res.end();
    return;
  }
  const kind = cached.bodyKind;
  if (kind === 'json') {
    res.json(cached.body);
    return;
  }
  if (kind === 'empty') {
    res.end();
    return;
  }
  if (cached.contentType) {
    if (typeof res.type === 'function') res.type(cached.contentType);
    else res.setHeader('Content-Type', cached.contentType);
  }
  res.send(kind === 'buffer' ? Buffer.from(String(cached.body), 'base64') : String(cached.body));
}

/** Methods the idempotency middleware applies to. */
const IDEMPOTENT_METHODS = ['POST', 'PUT', 'DELETE'];

/**
 * True when this request is a RETRY of an idempotent mutation whose original
 * has COMPLETED (a cached 2xx on record) — i.e. the idempotency middleware will
 * replay it without running the handler. The apiCalls check uses it to skip
 * the gate for such a retry: the replay does no work and is never metered, so
 * refusing it at the quota gate (which runs in requireAuth, BEFORE replay
 * detection in most chains) would 429 a client for re-reading its own result.
 *
 * One store read, and only for a mutation carrying `Idempotency-Key`; every
 * failure answers `false` (the gate then runs as usual). Uses the process-wide
 * store — the same one the route chains' middleware resolves.
 */
export async function hasCompletedIdempotentResponse(req: Request): Promise<boolean> {
  const key = req.headers?.['idempotency-key'];
  if (typeof key !== 'string' || !key || !IDEMPOTENT_METHODS.includes(req.method)) return false;
  const fullKey = idempotencyStoreKey(req, key);
  if (!fullKey) return false;
  try {
    const cached = await defaultStore.get(fullKey);
    // Only a replay counts: a different body is refused 422, not replayed.
    return !!cached && !cached.pending && cached.fingerprint === bodyFingerprint(req.body);
  } catch {
    return false;
  }
}

export interface IdempotencyMiddlewareOptions {
  /** Custom store backend. Defaults to the process-wide store set via
   *  {@link setIdempotencyStore} (in-memory until `createApp` wires Redis). */
  store?: IdempotencyStore;
  /**
   * How long a route's answer is replayed, overriding IDEMPOTENCY_TTL_MS. For a
   * mutation whose caller retries over hours (billing subscription create is
   * retried by platform's reconcile sweep for a day), the default few minutes
   * would let a late retry run the mutation again.
   */
  ttlMs?: number;
}

/**
 * Middleware that supports idempotency keys for POST/PUT/DELETE mutations.
 *
 * When a request includes the `Idempotency-Key` header:
 * - First call: processes normally, caches the response
 * - Subsequent calls with same key: returns cached response (prevents duplicate mutations)
 *
 * Defaults to an in-memory store (single-replica). Pass a custom
 * cross-replica `{ store }` implementing `IdempotencyStore` to dedupe across
 * replicas.
 */
export function idempotencyMiddleware(options: IdempotencyMiddlewareOptions = {}) {
  // Resolve the store PER REQUEST (not at factory time) so a store injected by
  // createApp AFTER the route chains are built still takes effect. An explicit
  // `options.store` always wins.
  const explicitStore = options.store;
  const ttlMs = options.ttlMs ?? CoreConstants.IDEMPOTENCY_TTL_MS;
  const ttlSec = Math.floor(ttlMs / 1000);
  // A reservation lives only as long as a handler plausibly runs: if the
  // process dies mid-handler nothing ever settles it, and this — not the full
  // replay TTL — is how long retries of that key are refused.
  const pendingTtlMs = Math.min(CoreConstants.IDEMPOTENCY_PENDING_TTL_MS, ttlMs);
  const pendingTtlSec = Math.max(1, Math.floor(pendingTtlMs / 1000));

  return (req: Request, res: Response, next: NextFunction) => {
    const store = explicitStore ?? defaultStore;
    const key = req.headers['idempotency-key'] as string | undefined;
    if (!key) return next();

    // Only apply to mutation methods
    if (!IDEMPOTENT_METHODS.includes(req.method)) return next();

    // One pass per request: a later stacked chain must not re-check the key.
    const marked = req as Request & { [IDEMPOTENCY_HANDLED]?: true };
    if (marked[IDEMPOTENCY_HANDLED]) return next();

    const fullKey = idempotencyStoreKey(req, key);
    if (!fullKey) return next(); // skip idempotency for unauthenticated requests
    marked[IDEMPOTENCY_HANDLED] = true;
    const fingerprint = bodyFingerprint(req.body);

    /** Reject a duplicate whose original is still in-flight. */
    const sendInProgress = (): void => {
      res.setHeader('Retry-After', '1');
      sendError(res, 409, 'A request with this Idempotency-Key is already being processed', ErrorCode.IDEMPOTENCY_IN_PROGRESS);
    };

    /** Refuse a key reused with a different body: never replayed, never run. */
    const sendKeyReused = (): void => {
      sendError(res, 422, 'This Idempotency-Key was already used with a different request body; send a new key for a new request', ErrorCode.IDEMPOTENCY_KEY_REUSED);
    };

    /**
     * Set once the request is answered (replay / 409 / 422) or handed to the chain.
     * From then on a throw is the downstream's, not the store's: failing open
     * would run the mutation a second time.
     */
    let handedOff = false;

    store.get(fullKey).then(async (cached) => {
      if (cached && cached.fingerprint !== fingerprint) {
        logger.debug('Idempotent request rejected (key reused with a different body)', { keyHash: logKey(fullKey) });
        handedOff = true;
        return sendKeyReused();
      }
      if (cached && !cached.pending) {
        handedOff = true;
        // Completed response on record → replay it.
        logger.debug('Idempotent request replayed', { keyHash: logKey(fullKey) });
        (res.locals ??= {})[IDEMPOTENT_REPLAY_LOCAL] = true;
        res.setHeader('X-Idempotent-Replayed', 'true');
        replayCached(res, cached);
        return;
      }
      if (cached && cached.pending) {
        // The original is still running — don't run the mutation a second time.
        logger.debug('Idempotent request rejected (in progress)', { keyHash: logKey(fullKey) });
        handedOff = true;
        return sendInProgress();
      }

      // Atomically reserve the key. Losing this race means a concurrent request
      // with the same key got there first and is in-flight → 409.
      const won = await store.reserve(
        fullKey,
        { statusCode: 0, fingerprint, body: null, bodyKind: 'empty', pending: true, expiresAt: Date.now() + pendingTtlMs },
        pendingTtlSec,
      );
      if (!won) {
        logger.debug('Idempotent request rejected (lost reserve race)', { keyHash: logKey(fullKey) });
        handedOff = true;
        // The winner may have sent a different body: that is a 422, not a 409.
        const winner = await store.get(fullKey).catch(() => null);
        return winner && winner.fingerprint !== fingerprint ? sendKeyReused() : sendInProgress();
      }

      // A route that moves its own deadline past the pending TTL keeps the
      // reservation alive to match (extendIdempotencyReservation).
      (res.locals ??= {})[EXTEND_RESERVATION_LOCAL] = (ms: number): void => {
        if (settled) return;
        const extendedMs = Math.max(pendingTtlMs, ms);
        store.set(
          fullKey,
          { statusCode: 0, fingerprint, body: null, bodyKind: 'empty', pending: true, expiresAt: Date.now() + extendedMs },
          Math.ceil(extendedMs / 1000),
        ).catch((err) => {
          logger.warn('Idempotency reservation extension failed', { keyHash: logKey(fullKey), error: errorMessage(err) });
        });
      };

      // We own the reservation. It MUST be resolved exactly once — either the
      // real 2xx response is cached for replay, or the reservation is released so
      // a retry can proceed. `settled` guards against a double-resolve.
      let settled = false;
      let capturedBody: unknown;
      let bodyCaptured = false;
      /** True when the body came through `res.json` (always a JSON value). */
      let capturedViaJson = false;
      /** Streamed (res.write / SSE / sendFile): not replayable, never cached. */
      let streamed = false;
      /** True while the server deadline's own 503 is being sent (see markRequestTimedOut). */
      let answeringTimeout = false;
      const timedOut = (): boolean => res.locals?.[REQUEST_TIMED_OUT_LOCAL] === true;

      /** Remember the response body for replay (first capture wins). */
      const captureBody = (body: unknown): void => {
        if (!bodyCaptured) {
          capturedBody = body;
          bodyCaptured = true;
        }
      };

      const release = (): void => {
        if (settled) return;
        settled = true;
        store.delete(fullKey).catch((err) => {
          logger.warn('Idempotency reservation release failed', { keyHash: logKey(fullKey), error: errorMessage(err) });
        });
      };

      const cacheSuccess = (): void => {
        if (settled) return;
        const contentType = responseContentType(res);
        if (streamed || /^text\/event-stream\b/i.test(contentType ?? '')) {
          // A streamed body can't be replayed faithfully (only the first chunk,
          // if anything, was seen) — skip storing and free the key.
          logger.debug('Idempotency skipped for streamed response', { keyHash: logKey(fullKey) });
          release();
          return;
        }
        settled = true;
        const encoded = encodeBody(bodyCaptured ? capturedBody : undefined, capturedViaJson);
        // Cap the bytes one entry can take: the Redis store runs on a
        // noeviction instance shared by leader locks, rate limits and the audit
        // spool. Over the cap, keep the dedupe (status + Location) without the body.
        let entryBody: Partial<CachedEntry> = { ...encoded, ...(contentType ? { contentType } : {}) };
        if (encodedBodyBytes(encoded) > apiServerConfig.idempotency.maxBodyBytes) {
          const location = responseLocation(res);
          entryBody = { body: null, bodyKind: 'empty', bodyOmitted: true, ...(location ? { location } : {}) };
          emitCounter('idempotency_body_omitted_total');
          logger.debug('Idempotency body omitted from cache (over cap)', { keyHash: logKey(fullKey) });
        }
        store.set(fullKey, {
          statusCode: res.statusCode,
          fingerprint,
          body: null,
          bodyKind: 'empty',
          ...entryBody,
          expiresAt: Date.now() + ttlMs,
        }, ttlSec).catch((err) => {
          logger.warn('Idempotency store.set failed', { keyHash: logKey(fullKey), error: errorMessage(err) });
        });
      };

      /**
       * Resolve the reservation from the ACTUAL final status: a 2xx is cached for
       * replay; anything else (the handler refused or failed — the mutation did
       * not take effect) releases the key so a retry genuinely re-runs.
       */
      const settleFromStatus = (late = false): void => {
        if (settled) return;
        // After the server deadline answered 503 the handler is still running and
        // may commit: only its own (late) completion settles the reservation.
        if (timedOut() && !late) return;
        if (res.statusCode >= 200 && res.statusCode < 300) cacheSuccess();
        else release();
      };

      // Fast path: res.json is the common completion. Capture the body and settle
      // immediately off the status set by res.status(...).json(...).
      const originalJson = res.json.bind(res);
      res.json = (body: unknown) => {
        const late = timedOut() && res.headersSent === true;
        if (timedOut() && !late) {
          // The deadline's 503: sent as-is, recorded nowhere.
          answeringTimeout = true;
          try {
            return originalJson(body);
          } finally {
            answeringTimeout = false;
          }
        }
        // The handler finishing after the 503 went out: its send will fail
        // (headers already sent), but its outcome is what a retry must see.
        if (!late) res.setHeader('X-Idempotent-Replayed', 'false');
        if (!bodyCaptured) capturedViaJson = true;
        captureBody(body);
        settleFromStatus(late);
        return originalJson(body);
      };

      // Body-capture backstops for completions that bypass res.json
      // (res.send / res.end / res.sendFile → res.end). These only RECORD the body;
      // the actual settle happens on `finish` from the real status code. First
      // capture wins, so res.json's body is never clobbered by its internal
      // res.send/res.end calls.
      const patched = res as unknown as {
        send?: (body?: unknown) => unknown;
        end?: (...args: unknown[]) => unknown;
        write?: (...args: unknown[]) => unknown;
        on?: (event: string, cb: () => void) => unknown;
      };
      // Any res.write is a streamed body (SSE, sendFile/pipe, chunked writes):
      // mark it so the final settle skips caching instead of storing a partial.
      if (typeof patched.write === 'function') {
        const originalWrite = patched.write.bind(res);
        patched.write = (...args: unknown[]) => {
          streamed = true;
          return originalWrite(...args);
        };
      }
      if (typeof patched.send === 'function') {
        const originalSend = patched.send.bind(res);
        patched.send = (body?: unknown) => {
          if (!answeringTimeout) captureBody(body);
          return originalSend(body);
        };
      }
      if (typeof patched.end === 'function') {
        const originalEnd = patched.end.bind(res);
        patched.end = (...args: unknown[]) => {
          if (answeringTimeout) return originalEnd(...args);
          const chunk = args[0];
          if (chunk !== undefined && typeof chunk !== 'function') captureBody(chunk);
          if (timedOut() && res.headersSent === true) settleFromStatus(true);
          const out = originalEnd(...args);
          // The handler has produced its final status. Settle HERE rather than
          // waiting for 'finish': after a client disconnect 'finish' never fires,
          // and the handler's outcome must still be recorded.
          settleFromStatus();
          return out;
        };
      }

      // Backstop for ANY completion path — including a 2xx that finished via
      // res.send/res.end/res.sendFile/204 and never hit the patched res.json.
      // Deciding on the real final status here means a successful op is cached
      // (or a failed one released) instead of stranding the reservation and
      // 409-ing every retry for the full TTL. Guarded — test doubles may not be
      // EventEmitters; res.json's fast path already settled the common case.
      if (typeof patched.on === 'function') {
        patched.on('finish', () => settleFromStatus());
        // A client that disconnects emits 'close' WITHOUT 'finish' — but the
        // HANDLER keeps running and may still commit the mutation. Releasing
        // here let the client's retry run it a second time (a duplicate create /
        // double charge — the very thing the key exists to prevent). So the
        // reservation stays pending: the handler's own completion settles it
        // (res.json / res.end above), and if the process dies instead, the
        // short pending TTL frees the key.
      }

      handedOff = true;
      next();
    }).catch((err) => {
      if (handedOff) {
        next(err);
        return;
      }
      // If the store backend is down, fail open — process the request normally.
      logger.warn('Idempotency store.get failed; proceeding without dedup', { keyHash: logKey(fullKey), error: errorMessage(err) });
      next();
    });
  };
}
