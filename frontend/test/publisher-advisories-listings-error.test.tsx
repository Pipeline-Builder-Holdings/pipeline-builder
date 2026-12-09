// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The publisher's "Submit advisory" form picks a listing from the publisher's
 * listings. When that read fails, the form says so with a Retry — not an empty
 * "No listings" picker that reads as "you have nothing to report on".
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const listPublisherAdvisories = jest.fn<AnyFn>();
const listPublisherListings = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPublisherAdvisories: (...a: unknown[]) => listPublisherAdvisories(...a),
    listPublisherListings: (...a: unknown[]) => listPublisherListings(...a),
  },
}));

import { PublisherAdvisoriesPanel } from '../src/components/publisher/PublisherAdvisoriesPanel';

beforeEach(() => {
  jest.clearAllMocks();
  listPublisherAdvisories.mockResolvedValue({ success: true, data: { advisories: [] } });
});

it('a failed listings read shows the error with Retry, and Retry loads the listings', async () => {
  listPublisherListings
    .mockRejectedValueOnce(new Error('listings service down'))
    .mockResolvedValue({ success: true, data: { listings: [{ id: 'l1', name: 'eslint' }] } });
  render(<PublisherAdvisoriesPanel canManage />);
  fireEvent.click(await screen.findByRole('button', { name: /submit advisory/i }));

  expect(await screen.findByText("Couldn't load the listings")).toBeInTheDocument();
  expect(screen.getByText(/listings service down/)).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'No listings' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /retry/i }));
  await waitFor(() => expect(screen.getByRole('option', { name: 'eslint' })).toBeInTheDocument());
  expect(screen.queryByText("Couldn't load the listings")).not.toBeInTheDocument();
});
