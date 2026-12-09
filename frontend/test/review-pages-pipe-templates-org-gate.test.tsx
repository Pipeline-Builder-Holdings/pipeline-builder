// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Templates gallery edit/delete affordances follow the owning org as well as
 * the visibility rung: a template another org owns (the system catalog, a
 * parent org's) is read-only here — the PUT/DELETE routes scope to the
 * caller's org — even for a templates:publish holder. A super admin may.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/templates', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const listPipelineTemplates = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, {
    get: (_t, k: string) => (...a: unknown[]) => (k === 'listPipelineTemplates'
      ? listPipelineTemplates(...a)
      : Promise.resolve({ success: true, data: { organization: 'acme' } })),
  }),
}));

import TemplatesPage from '../pages/dashboard/templates';
import { clearQueryCache } from '@/lib/query-cache';

const tpl = (id: string, name: string, orgId: string, visibility: string) => ({
  id, name, orgId, visibility, createdBy: 'someone', category: 'service', inputs: [],
});

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  listPipelineTemplates.mockResolvedValue({
    success: true,
    data: {
      templates: [
        tpl('t-own', 'Own org template', 'org-1', 'org'),
        tpl('t-sys', 'System catalog template', 'org-system', 'public'),
      ],
      pagination: { total: 2 },
    },
  });
});

it('offers no edit/delete on another org\'s template, even to a publisher', async () => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  render(<TemplatesPage />);
  await screen.findByText('System catalog template');
  expect(screen.getByRole('button', { name: 'Edit template Own org template' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit template System catalog template' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete template System catalog template' })).not.toBeInTheDocument();
});

it('lets a super admin manage any org\'s template', async () => {
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'u1', organizationId: 'org-1', isSuperAdmin: true }, can: () => true });
  render(<TemplatesPage />);
  await screen.findByText('System catalog template');
  expect(screen.getByRole('button', { name: 'Edit template System catalog template' })).toBeInTheDocument();
});
