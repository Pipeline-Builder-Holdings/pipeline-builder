// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** My services under a lifecycle filter with no match does not say the caller owns nothing. */

import { expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { apiFn } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {}, pathname: '/dashboard/my-services', isReady: true, replace: async () => true, push: async () => true };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

import MyServicesPage from '../pages/dashboard/my-services';

it('distinguishes "owns nothing" from "nothing in this lifecycle"', async () => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' } });
  apiFn('listPipelines').mockResolvedValue({ success: true, data: { pipelines: [], pagination: { total: 0 } } });
  apiFn('listPlugins').mockResolvedValue({ success: true, data: { plugins: [], pagination: { total: 0 } } });
  render(<MyServicesPage />);
  expect(await screen.findByText('No pipelines owned by you')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Filter by lifecycle'), { target: { value: 'deprecated' } });
  await waitFor(() => expect(apiFn('listPipelines')).toHaveBeenLastCalledWith(expect.objectContaining({ lifecycle: 'deprecated' }), expect.anything()));
  await waitFor(() => expect(screen.getByText('No matching pipelines')).toBeInTheDocument());
  expect(screen.queryByText('No pipelines owned by you')).not.toBeInTheDocument();
});
