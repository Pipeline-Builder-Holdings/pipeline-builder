// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Signed provenance for an Ask commit (design rule 6), on the browser's side.
 *
 * ask-agent signs a proposal token beside each draft it emits (the `proposal`
 * event's `proposalToken`). Every write that commits the draft sends it back
 * with the `X-PB-Proposed-By` header, and the receiving route verifies it: this
 * user, in this org, applying a draft of this kind to this route (and entity),
 * within the draft's lifetime. The token is not a credential — the write still
 * runs on the user's own session — and the browser never reads it.
 *
 * Two refusals are the token's own, and neither is fixed by clicking Apply
 * again: an EXPIRED draft needs asking again, and an UNVERIFIED one (missing,
 * forged, or for another route) cannot be applied as a draft at all. Both are a
 * {@link ProposalProvenanceError}, which the card shows as its own state with
 * Apply disabled. A 503 while the server reads its keys is not one of them: it
 * is an ordinary error, and Apply stays retryable.
 */

import type { OrgSettingSurface } from '@pipeline-builder/api-core/ask-proposals';
import { ApiError } from '@/lib/api/errors';
import type { ProposedByOptions } from '@/lib/api/util';

/** What the card says when the server finds the draft's token past its lifetime. */
export const PROPOSAL_EXPIRED_MESSAGE = 'This draft expired; ask again.';

/** What the card says when the draft's token is missing or does not verify. */
export const PROPOSAL_UNVERIFIED_MESSAGE =
  'This change could not be verified as the Ask draft it claims to be, so nothing was applied. Ask again.';

/** The server's codes for the two refusals (plain strings: api-core's enum would pull the server barrel into the bundle). */
const REFUSAL_CODES = { PROPOSAL_EXPIRED: 'expired', PROPOSAL_UNVERIFIED: 'unverified' } as const;

/** Why a draft's provenance was refused. */
export type ProvenanceRefusal = (typeof REFUSAL_CODES)[keyof typeof REFUSAL_CODES];

/**
 * The draft cannot be committed AS an Ask draft: its token expired or did not
 * verify. `applied` names the org-settings surfaces an apply had already
 * written before the refusal (empty for every other kind).
 */
export class ProposalProvenanceError extends Error {
  constructor(
    public readonly reason: ProvenanceRefusal,
    public readonly applied: readonly OrgSettingSurface[] = [],
    prefix = '',
  ) {
    super(`${prefix}${reason === 'expired' ? PROPOSAL_EXPIRED_MESSAGE : PROPOSAL_UNVERIFIED_MESSAGE}`);
    this.name = 'ProposalProvenanceError';
  }
}

/** `err` as a provenance refusal, when it is one (the server's 400, or one raised here); otherwise null. */
export function provenanceRefusal(err: unknown): ProposalProvenanceError | null {
  if (err instanceof ProposalProvenanceError) return err;
  if (err instanceof ApiError && err.code && Object.hasOwn(REFUSAL_CODES, err.code)) {
    return new ProposalProvenanceError(REFUSAL_CODES[err.code as keyof typeof REFUSAL_CODES]);
  }
  return null;
}

/**
 * The provenance option for every write of a draft. A draft that arrived
 * without a token (ask-agent could not sign it) is refused HERE, before
 * anything is read or written: sending the proposer alone would be refused by
 * the server, and sending neither would record an Ask draft as the user's own
 * hand edit.
 */
export function proposalProvenance(proposalToken: string | undefined): ProposedByOptions {
  if (typeof proposalToken !== 'string' || proposalToken.length === 0) throw new ProposalProvenanceError('unverified');
  return { proposalToken };
}
