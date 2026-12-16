// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A declined Ask draft whose repository read was refused carries the peer's
 * `code` and allowlisted `details`; the card says how the repository could be
 * read instead — the org's stored GitHub token through Create pipeline → Git
 * URL when it is on offer, or why it is not, the way RepoReadPrompt does.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { ProposalCard } from '../src/components/ask/ProposalCard';
import type { Proposal } from '../src/components/ask/proposal';

const declinedRead = (extra: Partial<Proposal>): Proposal => ({
  kind: 'pipeline',
  error: 'The repository is private or doesn\'t exist, so it couldn\'t be read.',
  refusedFields: [],
  ...extra,
});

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

describe('ProposalCard — a refused repository read', () => {
  it('offers the stored GitHub token through Create pipeline → Git URL when it can read the repository', () => {
    renderCard(declinedRead({ code: 'REPOSITORY_NOT_ACCESSIBLE', details: { storedToken: { available: true } } }));
    const note = screen.getByTestId('ask-repository-read');
    expect(note.textContent).toMatch(/stored GitHub token can read it/);
    const link = screen.getByRole('link', { name: /Create pipeline → Git URL/ });
    expect(link.getAttribute('href')).toBe('/dashboard/pipelines?create=git');
  });

  it('offers it when several connectors could read it and one must be chosen', () => {
    renderCard(declinedRead({ code: 'REPOSITORY_NOT_ACCESSIBLE', details: { storedToken: { available: false, reason: 'runner_choice_required' } } }));
    expect(screen.getByTestId('ask-repository-read').textContent).toMatch(/stored GitHub token can read it/);
  });

  it('says why the stored token is not on offer, and still points at the Git URL tab', () => {
    renderCard(declinedRead({ code: 'REPOSITORY_RATE_LIMITED', details: { storedToken: { available: false, reason: 'token_missing' } } }));
    const note = screen.getByTestId('ask-repository-read');
    expect(note.textContent).toMatch(/No GitHub token is stored for your organization yet\./);
    expect(note.textContent).not.toMatch(/stored GitHub token can read it/);
    expect(screen.getByRole('link', { name: /Create pipeline → Git URL/ })).toBeTruthy();
  });

  it('adds nothing for a decline that is not a repository read', () => {
    renderCard(declinedRead({ error: 'The AI quota is used up.' }));
    expect(screen.queryByTestId('ask-repository-read')).toBeNull();
  });
});
