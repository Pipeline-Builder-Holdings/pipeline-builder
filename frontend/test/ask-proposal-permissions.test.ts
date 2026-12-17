// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The browser's proposal kinds are exactly api-core's `AskProposalKind`, and each
 * card's own permission is the shared table's. A kind ask-agent can stream but
 * the panel does not know renders nothing, so a new kind must land here too.
 */

import { describe, expect, it } from '@jest/globals';
import { ASK_PROPOSAL_PERMISSION, type AskProposalKind } from '@pipeline-builder/api-core/ask-proposals';
import { PROPOSAL_META, type ProposalKind } from '../src/components/ask/proposal';

// Both directions, at compile time.
const toShared = (k: ProposalKind): AskProposalKind => k;
const toBrowser = (k: AskProposalKind): ProposalKind => k;

describe('proposal kinds', () => {
  it('the panel has a card for every kind ask-agent can propose, and no other', () => {
    expect(Object.keys(PROPOSAL_META).sort()).toEqual(Object.keys(ASK_PROPOSAL_PERMISSION).sort());
    expect(toShared('report-edit')).toBe(toBrowser('report-edit'));
  });

  it('each card\'s permission is the shared table\'s', () => {
    for (const kind of Object.keys(ASK_PROPOSAL_PERMISSION) as AskProposalKind[]) {
      expect([kind, PROPOSAL_META[kind].permission ?? null]).toEqual([kind, ASK_PROPOSAL_PERMISSION[kind]]);
    }
  });
});
