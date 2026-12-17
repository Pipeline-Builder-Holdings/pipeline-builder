// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The signed proposal token ask-agent attaches to each draft it emits.
 *
 * Minted at the SSE emit site, beside the draft id, and carried on the EVENT
 * (`proposalToken`) — never in the tool output — so the model never sees or
 * echoes it, it never reaches the turn's audit row or a log, and the tools and
 * their conformance harness are untouched. The browser sends it back as
 * `X-PB-Proposal-Token` on each commit of the draft, and the route's `proposable`
 * gate verifies it (api-core `verifyAskProposalToken`).
 *
 * What it binds, per kind, all read off the draft the tool built:
 *  - the routes: the draft's own `commit` target (edits, the install change — filed
 *    or applied — the exemption request, the reports), each surface request of an
 *    org-settings draft, or — for a draft with no `commit` — the kind's route when
 *    its table has exactly one (the pipeline, plugin and template creates);
 *  - the entity: the draft's `id`, for a route with an `:id`;
 *  - who and where: the caller's user and org, as this turn verified them;
 *  - the draft id, which the write's audit row records as `proposalId`.
 *
 * A target outside api-core's commit table, no target at all, or an `:id` route
 * with no id, gets NO token (and a warning): the route would refuse the token anyway, and signing a
 * route the verifier does not know would hide the bug.
 */

import {
  ASK_PROPOSAL_COMMIT_ROUTES,
  askProposalCommitRoute,
  askProposalRouteKey,
  createLogger,
  errorMessage,
  isAskProposalKind,
  signAskProposalToken,
  type AskProposalCommitRoute,
} from '@pipeline-builder/api-core';

const logger = createLogger('ask-proposal-token');

/** The caller and draft a token is minted for. */
export interface ProposalTokenSubject {
  orgId: string;
  userId: string;
  draftId: string;
}

/** `{ method, path }` of a commit target or an org-settings request, when well formed. */
function targetOf(value: unknown): { method: string; path: string } | undefined {
  const t = value as { method?: unknown; path?: unknown } | null | undefined;
  return t && typeof t.method === 'string' && typeof t.path === 'string' ? { method: t.method, path: t.path } : undefined;
}

/**
 * The signed token for a draft (`output` is the propose tool's result), or
 * undefined when the draft names no route the commit table knows. Never throws:
 * a draft without a token is still shown, and its Apply is refused with
 * PROPOSAL_UNVERIFIED rather than the turn failing.
 */
export function proposalTokenFor(output: unknown, who: ProposalTokenSubject): string | undefined {
  const draft = output as { kind?: unknown; id?: unknown; commit?: unknown; requests?: unknown } | null | undefined;
  const kind = draft?.kind;
  if (!isAskProposalKind(kind)) return undefined;

  // With no `commit`, only a kind with ONE route falls back to it: a kind with
  // several (an install change's queue POST and direct PATCH) must name the one
  // it means, or a draft for the queue could be applied directly.
  const table = ASK_PROPOSAL_COMMIT_ROUTES[kind];
  const targets = draft?.commit !== undefined
    ? [targetOf(draft.commit)]
    : kind === 'org-settings-edit'
      ? (Array.isArray(draft?.requests) ? draft.requests : []).map(targetOf)
      : table.length === 1 ? [{ method: table[0]!.method, path: table[0]!.route }] : [];
  const rows = targets.map((t) => (t ? askProposalCommitRoute(kind, t.method, t.path) : undefined));
  if (rows.length === 0 || rows.some((r) => r === undefined)) {
    logger.warn('Ask draft names no commit route the proposal table knows; no proposal token issued', { kind });
    return undefined;
  }
  const routes = [...new Set((rows as AskProposalCommitRoute[]).map((r) => askProposalRouteKey(r.method, r.route)))];

  const needsEntity = (rows as AskProposalCommitRoute[]).some((r) => r.entityParam !== undefined);
  const entityId = needsEntity && typeof draft?.id === 'string' && draft.id.length > 0 ? draft.id : undefined;
  if (needsEntity && entityId === undefined) {
    logger.warn('Ask draft for an entity route carries no id; no proposal token issued', { kind });
    return undefined;
  }

  try {
    return signAskProposalToken({
      kind, org: who.orgId, uid: who.userId, routes, ...(entityId !== undefined ? { entityId } : {}), draftId: who.draftId,
    });
  } catch (error) {
    logger.error('Could not sign an Ask proposal token', { kind, error: errorMessage(error) });
    return undefined;
  }
}
