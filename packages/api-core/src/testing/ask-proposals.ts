// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Test helpers for routes that accept a verified Ask proposal.
 *
 * A suite that drives a route's whole chain sends a REAL token (sign it with
 * `signAskProposalToken` from the same api-core copy its `proposable` runs from).
 * A suite that calls a handler or service directly — past the gate — uses
 * {@link verifiedProposalHeaders}, which stands in for what `proposable` records
 * on success, so `withProposalProvenance` sees a verified proposal.
 */

import { markVerifiedProposal } from '../middleware/ask-provenance.js';
import { ASK_AGENT_PROPOSER, ASK_PROPOSED_BY_HEADER } from '../types/ask-proposals.js';

/** A header bag as `proposable` leaves it after verifying a token for draft `proposalId`. */
export function verifiedProposalHeaders(proposalId = 'draft-1'): Record<string, string> {
  const headers = { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER };
  markVerifiedProposal(headers, proposalId);
  return headers;
}
