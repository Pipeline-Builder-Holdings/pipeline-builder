// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The signed Ask proposal token: what makes an audit row's `proposedBy:
 * 'ask-agent'` a verified fact rather than the browser's say-so.
 *
 * WHAT IS SIGNED, AND WHAT IS NOT. ask-agent signs, when it emits a draft:
 * `{ type: 'ask_proposal', kind, org, uid, routes, entityId?, draftId, exp }` —
 * this user, in this org, may apply an Ask draft of this kind through these
 * routes (to this entity) until `exp`. NOT the request body: most bodies are
 * assembled in the browser at Apply time (org settings even from a fresh read),
 * and the body is the user's own request under the user's own permissions, so a
 * body that differs from the draft gains the sender nothing they could not do
 * without the header. The audit docs say so in the same words.
 *
 * `routes` is a list (`'PUT /pipelines/:id'`) because one org-settings Apply
 * writes up to three surfaces with one token; every other kind signs exactly one.
 *
 * THE KEY. ask-agent's own ES256 service key and the public bundle every
 * service already mounts, so no new secret, but under the PURPOSE-BOUND kid
 * `<ask-agent kid>.ask-proposal` (`signPurposeJwt`), never ask-agent's service
 * kid. `sub` is forced to `service:ask-agent`, so the user is `uid`.
 *
 * NOT A CREDENTIAL, AND NOT A SERVICE TOKEN. The token reaches the browser, so
 * anyone can replay a stale one or hand-craft one. Its kid is no service kid, so
 * every bearer chain sends it down the user chain, which refuses it (401), and
 * it never reaches `verifyServiceJwt` or `service_token_verify_total`, the
 * counter the critical `ServiceTokenVerifyFailing` alert reads as cross-service
 * forgery. This verifier resolves only the purpose kid, refuses a proposal under
 * ask-agent's real service kid, and counts only
 * `ask_provenance_refused_total{method,reason}` (at the `proposable` gate).
 *
 * REUSABLE within its lifetime: an org-settings Apply sends it up to three times,
 * and a partial-apply retry sends it again. Single use would need a store shared
 * by four services, which a deployment without Redis does not have.
 */

import jwt from 'jsonwebtoken';
import { SERVICE_SUBJECT_PREFIX, SERVICE_TOKEN_ALGORITHM, purposeVerificationKey, signPurposeJwt } from './service-keys.js';
import { issuerAudienceOptions } from '../middleware/jwt-verify.js';
import { AI_DRAFT_ID_TTL_MS } from '../types/ai-catalog.js';
import {
  askProposalCommitRoute,
  askProposalRouteKey,
  isAskProposalKind,
  type AskProposalKind,
} from '../types/ask-proposals.js';
import { decodeJwtHeader } from '../utils/jwk.js';

/** The `type` claim that makes a token a proposal token and nothing else. */
export const ASK_PROPOSAL_TOKEN_TYPE = 'ask_proposal';

/** The one service whose key may sign a proposal token. */
export const ASK_PROPOSAL_SIGNER = 'ask-agent';

/** The kid purpose a proposal token is signed under (`<ask-agent kid>.ask-proposal`). */
const ASK_PROPOSAL_KID_PURPOSE = 'ask-proposal';

/**
 * How long a proposal token lives: exactly as long as the draft id it carries,
 * so a draft can never be counted "accepted" while its write is refused as
 * expired. A key rotation of ask-agent waits this long before `--finish`.
 */
export const ASK_PROPOSAL_TTL_MS = AI_DRAFT_ID_TTL_MS;

/** What a proposal token grants: the signed claims, minus the JWT envelope. */
export interface AskProposalGrant {
  kind: AskProposalKind;
  /** The org the draft was made in (normalized, as the handlers see it). */
  org: string;
  /** The user the draft was made for. */
  uid: string;
  /** `'METHOD /route/pattern'` keys, each a row of the kind's commit table. */
  routes: string[];
  /** The entity the draft edits, for a route with an `:id`. */
  entityId?: string;
  /** The draft id ask-agent issued with the proposal: the audit join key. */
  draftId: string;
}

/**
 * Why a proposal was refused: the `reason` label of `ask_provenance_refused_total`.
 * A closed set, so the label stays bounded.
 *
 * - `missing`          the proposer header without a token
 * - `malformed`        not a proposal token (bad shape or claims), or a token with no proposer header
 * - `expired`          a genuine token past its lifetime
 * - `bad_signature`    no published proposal key verifies it
 * - `wrong_signer`     verified, but by a key that is not ask-agent's
 * - `mismatch`         genuine, but for another user, org, route, kind or entity
 * - `keys_unavailable` the key bundle could not be read (answered 503, retryable)
 * - `foreign_proposer` the proposer header names anyone but the agent
 */
export const ASK_PROVENANCE_REFUSAL_REASONS = [
  'missing', 'malformed', 'expired', 'bad_signature', 'wrong_signer', 'mismatch', 'keys_unavailable', 'foreign_proposer',
] as const;
export type AskProvenanceRefusal = typeof ASK_PROVENANCE_REFUSAL_REASONS[number];

/** Which binding a `mismatch` failed, for the log line (never a metric label). */
export type AskProposalMismatch = 'route' | 'org' | 'user' | 'entity';

/** The request a proposal token is checked against. */
export interface AskProposalRequest {
  method: string;
  /** The Express route pattern the request matched (`/pipelines/:id`). */
  route: string;
  /** The org the handler will scope the write to (normalized). */
  org: string;
  /** The verified caller's user id (`req.user.sub`). */
  uid: string;
  /** The matched route parameters. */
  params: Readonly<Record<string, string | undefined>>;
}

export type AskProposalVerdict =
  | { ok: true; grant: AskProposalGrant }
  | { ok: false; reason: AskProvenanceRefusal; mismatch?: AskProposalMismatch };

/**
 * Sign a proposal token as ask-agent. Throws (`ServiceKeyError`) in any process
 * that does not hold ask-agent's key — only ask-agent can mint one.
 */
export function signAskProposalToken(grant: AskProposalGrant): string {
  return signPurposeJwt(
    {
      type: ASK_PROPOSAL_TOKEN_TYPE,
      kind: grant.kind,
      org: grant.org,
      uid: grant.uid,
      routes: [...grant.routes],
      ...(grant.entityId !== undefined ? { entityId: grant.entityId } : {}),
      draftId: grant.draftId,
    },
    { serviceName: ASK_PROPOSAL_SIGNER, purpose: ASK_PROPOSAL_KID_PURPOSE, expiresInSeconds: Math.floor(ASK_PROPOSAL_TTL_MS / 1000), ...issuerAudienceOptions() },
  );
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** The grant a verified payload carries, or undefined when its claims are not a proposal's. */
function grantOf(payload: Record<string, unknown>): AskProposalGrant | undefined {
  const { type, kind, org, uid, routes, entityId, draftId } = payload;
  if (type !== ASK_PROPOSAL_TOKEN_TYPE || !isAskProposalKind(kind)) return undefined;
  if (!nonEmpty(org) || !nonEmpty(uid) || !nonEmpty(draftId)) return undefined;
  if (!Array.isArray(routes) || routes.length === 0 || !routes.every(nonEmpty)) return undefined;
  if (entityId !== undefined && !nonEmpty(entityId)) return undefined;
  return { kind, org, uid, routes: [...routes], ...(entityId !== undefined ? { entityId } : {}), draftId };
}

/**
 * Verify a proposal token against the request applying it. Synchronous, never
 * throws, and emits no metric: the caller (`proposable`) counts the refusal.
 *
 * Checks, in order: the header names a published proposal key (`kid`), the signature and
 * `exp` (with the issuer/audience pins), that the key is ask-agent's and `sub`
 * agrees, that the claims are a proposal's, and then the bindings — the request's
 * `METHOD route` is one of the token's routes AND a row of its kind's commit
 * table, the org and user are the caller's, and an `:id` route's entity is the
 * token's.
 */
export function verifyAskProposalToken(token: string, request: AskProposalRequest): AskProposalVerdict {
  const header = decodeJwtHeader(token);
  if (header?.alg !== SERVICE_TOKEN_ALGORITHM || !nonEmpty(header.kid)) return { ok: false, reason: 'malformed' };

  let entry: ReturnType<typeof purposeVerificationKey>;
  let pins: ReturnType<typeof issuerAudienceOptions>;
  try {
    pins = issuerAudienceOptions();
    entry = purposeVerificationKey(header.kid, ASK_PROPOSAL_KID_PURPOSE);
  } catch {
    // No bundle to verify against, or a production process without its pins:
    // the token's validity is UNKNOWN, which is not the user's fault.
    return { ok: false, reason: 'keys_unavailable' };
  }
  // No published PROPOSAL key: an unknown kid, or a service kid (ask-agent's own
  // included: a proposal is never signed under it).
  if (!entry) return { ok: false, reason: 'bad_signature' };

  let payload: Record<string, unknown>;
  try {
    const verified = jwt.verify(token, entry.key, { algorithms: [SERVICE_TOKEN_ALGORITHM], ...pins });
    if (typeof verified !== 'object' || verified === null) return { ok: false, reason: 'malformed' };
    payload = verified as Record<string, unknown>;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) return { ok: false, reason: 'expired' };
    if (error instanceof jwt.JsonWebTokenError && error.message === 'invalid signature') return { ok: false, reason: 'bad_signature' };
    return { ok: false, reason: 'malformed' };
  }

  // A valid signature by another service's key: that service cannot speak for
  // ask-agent, whatever its token says.
  if (entry.serviceName !== ASK_PROPOSAL_SIGNER || payload.sub !== `${SERVICE_SUBJECT_PREFIX}${ASK_PROPOSAL_SIGNER}`) {
    return { ok: false, reason: 'wrong_signer' };
  }

  const grant = grantOf(payload);
  if (!grant) return { ok: false, reason: 'malformed' };

  const key = askProposalRouteKey(request.method, request.route);
  const row = askProposalCommitRoute(grant.kind, request.method, request.route);
  if (!row || !grant.routes.includes(key)) return { ok: false, reason: 'mismatch', mismatch: 'route' };
  if (grant.org !== request.org) return { ok: false, reason: 'mismatch', mismatch: 'org' };
  if (grant.uid !== request.uid) return { ok: false, reason: 'mismatch', mismatch: 'user' };
  const entity = row.entityParam ? request.params[row.entityParam] : undefined;
  if (entity !== grant.entityId || (row.entityParam && !nonEmpty(entity))) return { ok: false, reason: 'mismatch', mismatch: 'entity' };
  return { ok: true, grant };
}
