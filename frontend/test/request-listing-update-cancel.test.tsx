// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The listing-update dialog's footer Cancel goes through the Modal's discard
 * guard, like Escape / the backdrop / the X: with a field edited it asks before
 * dropping the edits; untouched it closes straight away.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());

import { RequestListingUpdateDialog } from '@/components/publisher/RequestListingUpdateDialog';
import type { ListingView } from '@/types/ecosystem';

const LISTING: ListingView = {
  id: 'l-1', publisherId: 'pub-1', publisherHandle: 'acme', publisherTier: 'community' as ListingView['publisherTier'],
  name: 'terraform-plan', category: 'deploy', summary: 'Plans Terraform', description: 'Long text', license: 'MIT',
  homepageUrl: null, sourceUrl: null, icon: null, keywords: ['terraform'], state: 'published' as ListingView['state'],
  pausedAt: null, featured: false, latestVersion: '1.0.0', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
};

function renderDialog() {
  const onClose = jest.fn<AnyFn>();
  render(<RequestListingUpdateDialog listing={LISTING} onClose={onClose} onSubmitted={jest.fn<AnyFn>()} />);
  return { onClose };
}
const footerCancel = () => screen.getAllByRole('button', { name: 'Cancel' }).at(-1) as HTMLElement;

describe('RequestListingUpdateDialog — footer Cancel', () => {
  it('closes straight away when nothing was edited', () => {
    const { onClose } = renderDialog();
    fireEvent.click(footerCancel());
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before discarding an edited field', async () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Summary' }));
    fireEvent.change(screen.getByLabelText('New summary'), { target: { value: 'Plans and applies Terraform' } });
    fireEvent.click(within(screen.getByLabelText('New summary').closest('.space-y-2') as HTMLElement).getByRole('button', { name: 'Save' }));
    fireEvent.click(footerCancel());
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
