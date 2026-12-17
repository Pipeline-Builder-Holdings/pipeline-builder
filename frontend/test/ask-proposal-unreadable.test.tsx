// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An org-settings draft that left a key out because its current value could
 * not be read says WHY for each key (the tool's `unreadableReasons`): "needs
 * compliance:read" is something the user can act on, a bare key is not.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { ProposalCard } from '../src/components/ask/ProposalCard';
import type { Proposal } from '../src/components/ask/proposal';

const renderCard = (proposal: Proposal) => render(
  <ProposalCard
    proposal={proposal}
    status={undefined}
    error={undefined}
    commitAllowed={() => true}
    isReadOnly={false}
    onCommit={jest.fn()}
    onDismiss={jest.fn()}
    onClose={jest.fn()}
  />,
);

const draft = (extra: Partial<Proposal>): Proposal => ({
  kind: 'org-settings-edit',
  refusedFields: [],
  unreadableFields: ['complianceStrictMode', 'defaultToolchainRelease'],
  ...extra,
});

describe('ProposalCard — org-settings keys whose current value could not be read', () => {
  it('names each key with the reason it could not be read', () => {
    renderCard(draft({ unreadableReasons: { complianceStrictMode: 'needs compliance:read', defaultToolchainRelease: 'the service could not answer' } }));
    expect(screen.getByTestId('ask-tool-dropped').textContent)
      .toContain('Current value could not be read, so not proposed: complianceStrictMode (needs compliance:read), defaultToolchainRelease (the service could not answer).');
  });

  it('names the bare key when no reason came with it', () => {
    renderCard(draft({ unreadableReasons: { complianceStrictMode: 'needs compliance:read' } }));
    expect(screen.getByTestId('ask-tool-dropped').textContent)
      .toContain('complianceStrictMode (needs compliance:read), defaultToolchainRelease.');
  });
});
