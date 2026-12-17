// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import crypto from 'crypto';

import { createEnvRedisClient } from './env-redis.js';
import { serviceIdentity } from './service-keys.js';
import { AI_DRAFT_ID_PATTERN, AI_DRAFT_ID_TTL_MS, AI_DRAFT_PROMPT_FAMILIES, type AiDraftFeature } from '../types/ai-catalog.js';
import { isAskProposalKind, type AskProposalKind } from '../types/ask-proposals.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage } from '../utils/response.js';

const logger = createLogger('ai-draft-store');

/**
 * What a draft was, recorded with its id when it is issued and handed back by
 * {@link AiDraftStore.redeem}: the operator metric's labels
 * (`ai_draft_outcomes_total{kind,prompt_version}`). Bound server-side by the
 * generator, so a client reporting an outcome can never claim them. Bounded:
 * `kind` is an Ask proposal kind (agent drafts only), `promptVersion` is in its
 * feature's {@link AI_DRAFT_PROMPT_FAMILIES} family; anything else is dropped
 * at issue. Neither names a person or carries content.
 */
export interface AiDraftLabels {
  /** The Ask proposal kind (feature `agent` only). */
  kind?: AskProposalKind;
  /** The generator's prompt version, e.g. `ask-agent@8`. */
  promptVersion?: string;
}

/** Who a draft was produced for and by which feature: the binding a redeem must match. */
export interface AiDraftOwner {
  orgId: string;
  userId: string;
  feature: AiDraftFeature;
}

/** A draft as its generator issues it: the binding, plus its labels. */
export interface AiDraftRef extends AiDraftOwner, AiDraftLabels {}

/**
 * Verdict of {@link AiDraftStore.redeem}:
 *  - `ok`          — the id was live, issued to this org + user for this feature, and is now spent;
 *  - `invalid`     — unknown, expired, forged, or issued to another org / user / feature;
 *  - `used`        — the id was already redeemed once;
 *  - `unavailable` — the backend could not answer (fail-closed: nothing is counted).
 */
export type AiDraftRedeemVerdict = 'ok' | 'invalid' | 'used' | 'unavailable';

/** Result of {@link AiDraftStore.redeem}: an `ok` carries the labels the draft was issued with. */
export type AiDraftRedeemResult =
  | { verdict: 'ok'; labels: AiDraftLabels }
  | { verdict: Exclude<AiDraftRedeemVerdict, 'ok'> };

/**
 * Short-lived, single-use draft ids for AI-generated drafts.
 *
 * Every generator that hands a user a draft (pipeline / plugin generate, the
 * Ask agent's proposals) issues one id, bound to the org, the user and the
 * producing feature. `POST /ask-agent/draft-outcome` redeems it ONCE, so an
 * outcome can only ever be reported for a draft the server actually produced
 * for that caller — a member can no longer swing the org's acceptance rate by
 * posting outcomes in a loop.
 *
 * The id is 24 random bytes (unguessable), and the record is what authorizes
 * it: the key binds org + user, so another user's (or a forged) id simply does
 * not resolve. A redeemed id is kept, marked spent, until it expires, so a
 * reuse is told apart (409) from an unknown id (400).
 *
 * The Redis backend is shared by every service (`REDIS_URL` / `REDIS_SENTINELS`),
 * which is what lets ask-agent redeem an id the pipeline or plugin service
 * issued. Without Redis the in-memory backend is process-local: only ask-agent
 * (the redeemer) issues ids on it — its own agent drafts. The pipeline and
 * plugin services then serve their drafts WITHOUT an id ({@link issueAiDraftId}),
 * so the dashboard never reports an outcome nobody could verify.
 */
export interface AiDraftStore {
  /** True when ids issued here are visible to every service (Redis); false for the process-local memory backend. */
  readonly crossService: boolean;
  /** Issue a draft id for `ref`, or null when the backend could not record it. */
  issue(ref: AiDraftRef): Promise<string | null>;
  /**
   * Redeem `draftId` for `owner`, exactly once. An `ok` answers the labels the
   * draft was ISSUED with; any labels on `owner` are ignored.
   */
  redeem(draftId: string, owner: AiDraftOwner): Promise<AiDraftRedeemResult>;
  /**
   * Undo a redeem whose outcome could not be recorded (the quota write
   * failed): a spent id, still live and bound to `ref`, becomes redeemable
   * again for the rest of its lifetime. Anything else is left alone. Never
   * throws: an id that cannot be released just stays spent.
   */
  release(draftId: string, owner: AiDraftOwner): Promise<void>;
  /** Release timers. */
  stop(): void;
}

/** Store options. */
export interface AiDraftStoreConfig {
  /** Draft id lifetime (default {@link AI_DRAFT_ID_TTL_MS}). */
  ttlMs?: number;
}

function newDraftId(): string {
  return crypto.randomBytes(24).toString('base64url');
}

/** The record key: org and user are encoded so neither can spill into the other. */
function recordKey(draftId: string, ref: Pick<AiDraftRef, 'orgId' | 'userId'>): string {
  return `ai-draft:${encodeURIComponent(ref.orgId.toLowerCase())}:${encodeURIComponent(ref.userId)}:${draftId}`;
}

/** A redeemable ref: a well-formed id and a known org + user. */
function redeemable(draftId: string, ref: AiDraftOwner): boolean {
  return typeof draftId === 'string' && AI_DRAFT_ID_PATTERN.test(draftId) && !!ref.orgId && !!ref.userId;
}

/** `<family>@<n>` for each feature's own prompt family (the families are plain `[a-z-]` names). */
const PROMPT_VERSION_PATTERNS = Object.fromEntries(
  Object.entries(AI_DRAFT_PROMPT_FAMILIES).map(([feature, family]) => [feature, new RegExp(`^${family}@\\d{1,6}$`)]),
) as Record<AiDraftFeature, RegExp>;

/**
 * The labels a draft of `feature` may carry, bounded: an Ask proposal kind on
 * an agent draft only, and a prompt version of the feature's own family
 * (`<family>@<n>`). Anything else is dropped rather than refused: the draft is
 * still served, its outcome just counts under `none`.
 */
function boundedAiDraftLabels(feature: AiDraftFeature, labels: AiDraftLabels): AiDraftLabels {
  const out: AiDraftLabels = {};
  if (feature === 'agent' && isAskProposalKind(labels.kind)) out.kind = labels.kind;
  if (typeof labels.promptVersion === 'string' && PROMPT_VERSION_PATTERNS[feature].test(labels.promptVersion)) out.promptVersion = labels.promptVersion;
  return out;
}

const INVALID: AiDraftRedeemResult = Object.freeze({ verdict: 'invalid' });

/** In-memory backend — single-process fallback when Redis isn't configured. */
export function createMemoryAiDraftStore(config: AiDraftStoreConfig = {}): AiDraftStore {
  const ttlMs = config.ttlMs ?? AI_DRAFT_ID_TTL_MS;
  const records = new Map<string, { feature: AiDraftFeature; labels: AiDraftLabels; spent: boolean; expiresAt: number }>();
  const sweep = (): void => {
    const now = Date.now();
    for (const [k, r] of records) if (now >= r.expiresAt) records.delete(k);
  };
  const timer = setInterval(sweep, Math.max(1_000, Math.min(ttlMs, 60_000)));
  timer.unref();

  return {
    crossService: false,
    async issue(ref) {
      if (!ref.orgId || !ref.userId) return null;
      const id = newDraftId();
      records.set(recordKey(id, ref), { feature: ref.feature, labels: boundedAiDraftLabels(ref.feature, ref), spent: false, expiresAt: Date.now() + ttlMs });
      return id;
    },
    async redeem(draftId, ref) {
      if (!redeemable(draftId, ref)) return INVALID;
      const key = recordKey(draftId, ref);
      const r = records.get(key);
      if (!r || Date.now() >= r.expiresAt) {
        records.delete(key);
        return INVALID;
      }
      if (r.feature !== ref.feature) return INVALID;
      if (r.spent) return { verdict: 'used' };
      r.spent = true;
      return { verdict: 'ok', labels: { ...r.labels } };
    },
    async release(draftId, ref) {
      if (!redeemable(draftId, ref)) return;
      const r = records.get(recordKey(draftId, ref));
      if (r && r.spent && r.feature === ref.feature && Date.now() < r.expiresAt) r.spent = false;
    },
    stop() { clearInterval(timer); },
  };
}

/** Minimal ioredis surface the Redis backend needs (`KEEPTTL` requires Redis ≥ 6.0). */
export interface AiDraftRedis {
  set(key: string, value: string, ...args: (string | number)[]): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * The stored value: `<feature>|<kind>|<promptVersion>` (an absent label is an
 * empty segment), with `:spent` appended once redeemed. No segment can hold
 * `|` or `:` (features are a closed catalog, labels are bounded at issue).
 */
function recordValue(ref: AiDraftRef): string {
  const labels = boundedAiDraftLabels(ref.feature, ref);
  return `${ref.feature}|${labels.kind ?? ''}|${labels.promptVersion ?? ''}`;
}

/** The labels of a stored (unspent) value, re-bounded: the record is the only source. */
function labelsOfRecord(feature: AiDraftFeature, value: unknown): AiDraftLabels {
  if (typeof value !== 'string') return {};
  const [, kind, promptVersion] = value.split('|');
  return boundedAiDraftLabels(feature, { kind: (kind || undefined) as AskProposalKind | undefined, promptVersion: promptVersion || undefined });
}

/**
 * Atomic single-use redeem. Only the FEATURE part of the stored value (before
 * the first `|`) is compared; the labels ride along untouched. The value gains
 * `:spent` once redeemed (kept until the id's own expiry, so a reuse answers
 * `used`). A feature mismatch spends nothing. Answers `{'ok', <value>}`, so the
 * caller reads the labels from the same atomic step.
 *
 * KEYS: record key. ARGV: feature.
 */
const REDEEM_DRAFT_SCRIPT = `
local v = redis.call('GET', KEYS[1])
if not v then return {'invalid'} end
local spent = string.sub(v, -6) == ':spent'
local base = v
if spent then base = string.sub(v, 1, -7) end
if string.match(base, '^[^|]*') ~= ARGV[1] then return {'invalid'} end
if spent then return {'used'} end
redis.call('SET', KEYS[1], base .. ':spent', 'KEEPTTL')
return {'ok', base}`;

/**
 * Atomic release: `<value>:spent` back to `<value>`, keeping the id's own TTL
 * and the labels; an unspent, unknown or other-feature record is left alone.
 * Compares only the feature part, as the redeem does.
 *
 * KEYS: record key. ARGV: feature.
 */
const RELEASE_DRAFT_SCRIPT = `-- release
local v = redis.call('GET', KEYS[1])
if v and string.sub(v, -6) == ':spent' then
  local base = string.sub(v, 1, -7)
  if string.match(base, '^[^|]*') == ARGV[1] then
    redis.call('SET', KEYS[1], base, 'KEEPTTL')
  end
end
return 0`;

/**
 * Redis backend — multi-replica and cross-service safe. Fail-closed on redeem
 * (`unavailable`: no outcome is counted on an unverified id); an issue failure
 * returns null, so the draft is served without an id and its outcome is simply
 * not recorded.
 */
export function createRedisAiDraftStore(redis: AiDraftRedis, config: AiDraftStoreConfig = {}): AiDraftStore {
  const ttlMs = Math.max(1, Math.ceil(config.ttlMs ?? AI_DRAFT_ID_TTL_MS));
  return {
    crossService: true,
    async issue(ref) {
      if (!ref.orgId || !ref.userId) return null;
      try {
        const id = newDraftId();
        await redis.set(recordKey(id, ref), recordValue(ref), 'PX', ttlMs, 'NX');
        return id;
      } catch (err) {
        logger.warn('AI draft id issue failed', { error: errorMessage(err) });
        return null;
      }
    },
    async redeem(draftId, ref) {
      if (!redeemable(draftId, ref)) return INVALID;
      try {
        const out = await redis.eval(REDEEM_DRAFT_SCRIPT, 1, recordKey(draftId, ref), ref.feature);
        const [verdict, value] = Array.isArray(out) ? out : [];
        if (verdict === 'ok') return { verdict: 'ok', labels: labelsOfRecord(ref.feature, value) };
        return verdict === 'used' ? { verdict: 'used' } : INVALID;
      } catch (err) {
        logger.warn('AI draft id redeem failed (fail-closed)', { error: errorMessage(err) });
        return { verdict: 'unavailable' };
      }
    },
    async release(draftId, ref) {
      if (!redeemable(draftId, ref)) return;
      try {
        await redis.eval(RELEASE_DRAFT_SCRIPT, 1, recordKey(draftId, ref), ref.feature);
      } catch (err) {
        logger.warn('AI draft id release failed (the id stays spent)', { error: errorMessage(err) });
      }
    },
    stop() { /* keys expire on their own TTL */ },
  };
}

/**
 * Build an {@link AiDraftStore} from the standard Redis env: the Redis backend
 * when configured, otherwise the in-memory single-process backend.
 */
export function createEnvAiDraftStore(config: AiDraftStoreConfig = {}): AiDraftStore {
  const redis = createEnvRedisClient<AiDraftRedis>('ai-draft');
  if (redis) return createRedisAiDraftStore(redis, config);
  logger.info('AI draft store: in-memory backend (single-process fallback)');
  return createMemoryAiDraftStore(config);
}

let shared: AiDraftStore | undefined;

/** The process-wide draft store (built from the env on first use). */
export function getAiDraftStore(): AiDraftStore {
  shared ??= createEnvAiDraftStore();
  return shared;
}

/** Replace (or, with no argument, reset) the process-wide store. Tests only. */
export function _setAiDraftStoreForTests(store?: AiDraftStore): void {
  shared?.stop();
  shared = store;
}

/** The one service that redeems draft ids (`POST /ask-agent/draft-outcome`). */
const AI_DRAFT_REDEEMER = 'ask-agent';

/**
 * Issue a draft id for a draft about to be returned to the user, on the
 * process-wide store. Never throws: with no id the draft is still served, its
 * outcome just can't be recorded. Returns undefined for a caller with no user
 * (a service principal has nobody to report an outcome), and on a process-local
 * store when this service is not the redeemer: ask-agent could never resolve
 * that id, so issuing one would only make the dashboard report an outcome that
 * is refused.
 */
export async function issueAiDraftId(ref: AiDraftRef): Promise<string | undefined> {
  try {
    const store = getAiDraftStore();
    if (!store.crossService && serviceIdentity() !== AI_DRAFT_REDEEMER) return undefined;
    return (await store.issue(ref)) ?? undefined;
  } catch (err) {
    logger.warn('AI draft id issue failed', { error: errorMessage(err) });
    return undefined;
  }
}
