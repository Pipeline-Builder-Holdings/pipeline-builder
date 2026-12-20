// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Withdrawing an advisory request that the server answers with a step-up: once
 * the person confirms and the request is replayed, the dialog closes and the
 * list is read again — it used to stay open over a request already withdrawn.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiFn, resetApiMock } from './helpers/apiMock';
import { StepUpRequiredError } from '../src/lib/api/errors';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

import { PublisherAdvisoriesPanel } from '../src/components/publisher/PublisherAdvisoriesPanel';

beforeEach(() => resetApiMock());

it('closes and refreshes after the step-up replay withdrew it', async () => {
  const advisory = {
    id: 'a1', listingName: 'lint', publisherHandle: 'acme', severity: 'high', state: 'draft', source: 'publisher', requestId: 'req-1',
    summary: 'RCE', affectedRange: '>=1.0.0', cveIds: [], affectedVersions: [], fixedVersion: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
  apiFn('listPublisherAdvisories').mockResolvedValueOnce({ success: true, data: { advisories: [advisory] } }).mockResolvedValue({ success: true, data: { advisories: [] } });
  const refusal = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
  refusal.attachResume(Promise.resolve({ success: true }));
  apiFn('withdrawPublishRequest').mockRejectedValue(refusal);
  render(<PublisherAdvisoriesPanel canManage />);
  fireEvent.click(await screen.findByRole('button', { name: /Withdraw the advisory request for lint/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
  await waitFor(() => expect(screen.queryByText('Withdraw this advisory request?')).not.toBeInTheDocument());
  expect(apiFn('listPublisherAdvisories')).toHaveBeenCalledTimes(2);
});
