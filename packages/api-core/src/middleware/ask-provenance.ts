// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `proposable` — the gate on the one request header a client may use to
 * influence an audit event.
 *
 * The Ask panel's confirm path commits a drafted change through the SAME route
 * the dashboard's own button calls, with the user's own session. Design rule 6
 * says the resulting audit event must record that an AI drafted it, so an
 * incident review can tell "the admin changed this" from "an AI drafted it and
 * the admin clicked Apply". The browser says so with `X-PB-Proposed-By`.
 *
 * That is a client writing into the hash-chained audit trail, so the channel is
 * made as narrow as a channel can be: ONE header, ONE accepted value (the
 * shared `ASK_AGENT_PROPOSER` constant), writing TWO additive keys. There is no
 * free text and no object to merge — `withProposalProvenance` writes the
 * constant and the draft id out of the VERIFIED token rather than copying
 * anything off the request, so the worst a caller can do is assert the one
 * thing the header exists to assert, for a draft ask-agent signed for them.
 *
 * REJECT, NOT IGNORE. A value other than the constant fails the request with a
 * 400 before the handler runs, because:
 *
 *  - Silently dropping it reproduces the exact bug this work exists to fix. The
 *    reason provenance was never sent before is that the update schemas are
 *    non-strict `z.object`s that STRIP unknown keys, so a client could send the
 *    field and have it vanish. A header that is quietly ignored is the same
 *    trap one layer up, and the next reader would have to prove by experiment
 *    whether it lands.
 *  - No legitimate client sends any other value, so a rejection can break
 *    nothing that works today. An unexpected value is either a client bug —
 *    which should fail loudly, at the write, not leave a trail that is silently
 *    missing its marker — or someone probing what the audit trail will accept,
 *    which should be counted (`ask_provenance_refused_total`) rather than
 *    absorbed.
 *  - Failing BEFORE the mutation means a refusal never leaves a written change
 *    whose provenance was thrown away. The alternative — write, then drop the
 *    marker — is the one outcome that makes the trail actively misleading.
 *
 * SIGNED, NOT ASSERTED. The header alone proves nothing a browser could not
 * type, so it must come with `X-PB-Proposal-Token`: the token ask-agent signed
 * when it emitted the draft, for this user, org, kind, route and entity (see
 * `services/ask-proposal-token.ts`). The gate verifies it against the request —
 * the route pattern Express matched, the caller's org and user, the `:id` — and
 * refuses before the handler runs when it does not hold: 400 `PROPOSAL_EXPIRED`
 * for a genuine token past its lifetime (the card says "ask again"), 400
 * `PROPOSAL_UNVERIFIED` for everything else. Nothing is ever recorded as
 * "unverified": the write either carries a verified proposer or does not run.
 *
 * Belt and braces: {@link withProposalProvenance} reads a marker only this gate
 * sets, keyed by the request's own header bag, so a route that forgot the gate
 * records no proposer at all, whatever the headers say.
 */

import type { Request, Response, NextFunction } from 'express';
import { verifyAskProposalToken, type AskProvenanceRefusal } from '../services/ask-proposal-token.js';
import {
  ASK_AGENT_PROPOSER,
  ASK_PROPOSAL_TOKEN_HEADER,
  ASK_PROPOSED_BY_HEADER,
  PROPOSAL_ID_DETAIL_KEY,
  PROPOSED_BY_DETAIL_KEY,
  readProposerClaim,
} from '../types/ask-proposals.js';
import { ErrorCode } from '../types/error-codes.js';
import type { HttpRequest } from '../types/http.js';
import { getIdentity } from '../utils/identity.js';
import { createLogger } from '../utils/logger.js';
import { emitCounter } from '../utils/metric-emitter.js';
import { sendBadRequest, sendError } from '../utils/response.js';

const logger = createLogger('ask-provenance');

/** Counter incremented for every refused provenance claim, labelled `{ method, reason }`. */
export const ASK_PROVENANCE_REFUSED_COUNTER = 'ask_provenance_refused_total';

/** What `proposable` verified about a request: the draft it applies. */
interface VerifiedProposal {
  readonly proposalId: string;
}

/**
 * Verified proposals, keyed by the request's header bag — the object every
 * handler and service already passes to {@link withProposalProvenance}. On
 * `globalThis` under a registry symbol so a suite that loads api-core twice (ESM
 * plus a `requireActual` copy) still has one map. A WeakMap, so it holds nothing
 * past the request.
 */
const VERIFIED_KEY = Symbol.for('pipeline-builder.ask-proposal.verified');
function verifiedProposals(): WeakMap<object, VerifiedProposal> {
  const g = globalThis as unknown as Record<symbol, WeakMap<object, VerifiedProposal> | undefined>;
  return (g[VERIFIED_KEY] ??= new WeakMap());
}

/**
 * Record that `headers`' request carries a verified proposal. Called by
 * {@link proposable} only; exported (outside the package barrel) for the
 * testing helper that stands in for the gate in handler-level suites.
 */
export function markVerifiedProposal(headers: object, proposalId: string): void {
  verifiedProposals().set(headers, { proposalId });
}

/** The single value of a request header, or undefined when absent or empty. */
function headerValue(headers: Request['headers'], name: string): string | undefined {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The Express route pattern a route-level middleware is running for (`/pipelines/:id`).
 * `req.baseUrl` is the URL the router MOUNT matched, not its pattern, so a
 * proposable route's mount prefix must be static (every one is): under a
 * parameterised mount the pattern would never equal its table row, and the gate
 * would refuse every proposal there (closed, never open).
 */
function matchedRoutePattern(req: Pick<Request, 'baseUrl' | 'route'>): string {
  const routePath = typeof req.route?.path === 'string' ? req.route.path : '';
  const joined = `${(req.baseUrl ?? '').replace(/\/+$/, '')}/${routePath.replace(/^\/+/, '')}`;
  return joined.length > 1 ? joined.replace(/\/+$/, '') : '/';
}

/** Refuse a provenance claim before the handler runs, counted by reason. */
function refuse(req: Request, res: Response, reason: AskProvenanceRefusal): void {
  emitCounter(ASK_PROVENANCE_REFUSED_COUNTER, { method: req.method, reason });
  switch (reason) {
    case 'foreign_proposer':
      // The rejected value is never echoed back — it is attacker-controlled text,
      // and the rule is short enough to state outright.
      sendBadRequest(res, `Unrecognised ${ASK_PROPOSED_BY_HEADER} header: the only proposer this route accepts is the Ask agent.`);
      return;
    case 'expired':
      sendBadRequest(res, 'This draft expired; ask again.', ErrorCode.PROPOSAL_EXPIRED);
      return;
    case 'keys_unavailable':
      sendError(res, 503, 'The Ask draft could not be verified right now; nothing was applied. Try again shortly.', ErrorCode.SERVICE_UNAVAILABLE);
      return;
    default:
      sendBadRequest(res, 'This change could not be verified as the Ask draft it claims to be, so nothing was applied. Ask again.', ErrorCode.PROPOSAL_UNVERIFIED);
  }
}

/**
 * Express middleware for a route an Ask proposal may commit to. Must be
 * ROUTE-level (`router.put('/:id', …, proposable, …)`), after authentication, so
 * the matched pattern, the params and the verified user are known.
 *
 * - no proposer header and no token: an ordinary request, passed through;
 * - `X-PB-Proposed-By: ask-agent` with a token that verifies for THIS request:
 *   passed through, and {@link withProposalProvenance} then records
 *   `proposedBy` and `proposalId`;
 * - anything else: refused before the handler (see the module note).
 *
 * The route must also be a row of `ASK_PROPOSAL_COMMIT_ROUTES`; each service's
 * route-coverage test checks the mounts and the table against each other.
 */
export function proposable(req: Request, res: Response, next: NextFunction): void {
  const claim = readProposerClaim(req.headers);
  const token = headerValue(req.headers, ASK_PROPOSAL_TOKEN_HEADER);
  if (claim === 'foreign') return refuse(req, res, 'foreign_proposer');
  if (claim === 'none') {
    if (token === undefined) return next();
    return refuse(req, res, 'malformed');
  }
  if (token === undefined) return refuse(req, res, 'missing');

  const verdict = verifyAskProposalToken(token, {
    method: req.method,
    route: matchedRoutePattern(req),
    org: getIdentity(req as unknown as HttpRequest).orgId ?? '',
    uid: typeof req.user?.sub === 'string' ? req.user.sub : '',
    params: (req.params ?? {}) as Record<string, string | undefined>,
  });
  if (!verdict.ok) {
    if (verdict.reason !== 'expired') {
      logger.warn('Refused an Ask proposal token', { method: req.method, reason: verdict.reason, ...(verdict.mismatch ? { mismatch: verdict.mismatch } : {}) });
    }
    return refuse(req, res, verdict.reason);
  }
  markVerifiedProposal(req.headers, verdict.grant.draftId);
  next();
}

/** Marks `proposable` for the route-coverage parity check; see `findProposableRoutes`. */
export const PROPOSABLE_GATE = Symbol.for('pipeline-builder.proposable');
(proposable as unknown as Record<symbol, boolean>)[PROPOSABLE_GATE] = true;

/**
 * The audit `details` for a write, with provenance folded in when — and ONLY
 * when — {@link proposable} verified the request's proposal token.
 *
 * `headers` is the request's header bag (`req.headers`), passed through as the
 * request's identity: the verified marker is keyed by it, so the header VALUES
 * decide nothing here. `details` is what the HANDLER built and stays
 * authoritative; provenance adds `proposedBy: 'ask-agent'` and `proposalId` (the
 * draft id), applied LAST so neither can arrive from anywhere else. An ordinary
 * request — or one whose route forgot the gate — gets the handler's details
 * unchanged.
 */
export function withProposalProvenance(
  headers: unknown,
  details?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const verified = headers !== null && typeof headers === 'object' ? verifiedProposals().get(headers) : undefined;
  return verified
    ? { ...details, [PROPOSED_BY_DETAIL_KEY]: ASK_AGENT_PROPOSER, [PROPOSAL_ID_DETAIL_KEY]: verified.proposalId }
    : { ...details };
}
