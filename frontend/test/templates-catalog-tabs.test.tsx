// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Templates page: My templates / Catalog tabs.
 *
 * Each tab asks the list for its own server-side `scope` (`own` / `catalog`),
 * so paging and totals are per tab. Catalog cards are read-only (no edit or
 * delete) with a System / Parent org badge and a Duplicate action that copies
 * the template into this org as a private draft. An org with no templates of
 * its own opens on the Catalog when the URL names no tab. A caller in the
 * system org owns the catalog, so it gets no Catalog tab. Search and category
 * narrow the active tab.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/templates', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const api = {
  listPipelineTemplates: jest.fn<AnyFn>(),
  getPipelineTemplate: jest.fn<AnyFn>(),
  createPipelineTemplate: jest.fn<AnyFn>(),
  deletePipelineTemplate: jest.fn<AnyFn>(),
  getPipelineIdentity: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import TemplatesPage from '../pages/dashboard/templates';
import { clearQueryCache } from '@/lib/query-cache';

const SYSTEM = '000000000000000000000001';

const mine = { id: 'm1', orgId: 'org-1', name: 'Our service', category: 'backend', visibility: 'org', createdBy: 'u1', keywords: [], inputs: [], props: {} };
const sys = { id: 's1', orgId: SYSTEM, name: 'django-python', description: 'Django starter', category: 'backend', visibility: 'public', createdBy: 'sys', keywords: ['python'], inputs: [{ name: 'repo', type: 'string' }], props: { project: '{{ vars.repo }}' } };
const parent = { id: 'p1', orgId: 'parent-org', name: 'react-javascript', category: 'frontend', visibility: 'public', createdBy: 'x', keywords: [], inputs: [], props: {} };

/** The list answers per `scope`. */
function serve(own: unknown[], catalog: unknown[]) {
  api.listPipelineTemplates.mockImplementation(async (params: Record<string, string>) => {
    const rows = params.scope === 'catalog' ? catalog : own;
    return { success: true, data: { templates: rows, pagination: { total: rows.length } } };
  });
}

const scopes = () => api.listPipelineTemplates.mock.calls.map((c) => (c[0] as Record<string, string>).scope);

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.query = {};
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1', organizationName: 'acme' }, can: () => true });
  serve([mine], [sys, parent]);
  api.getPipelineTemplate.mockImplementation(async (id: string) => ({ success: true, data: { template: id === 's1' ? sys : parent } }));
  api.createPipelineTemplate.mockResolvedValue({ success: true, data: { template: { ...sys, id: 'copy', orgId: 'org-1', visibility: 'private' } } });
  api.getPipelineIdentity.mockResolvedValue({ success: true, data: { organization: 'acme' } });
  clearQueryCache();
});

describe('templates: My templates / Catalog', () => {
  it('opens on My templates (scope=own), with edit and delete on your own', async () => {
    render(<TemplatesPage />);
    await screen.findByText('Our service');
    expect(scopes()).toEqual(['own']);
    expect(screen.getByRole('button', { name: 'Edit template Our service' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Recently deleted' })).toBeInTheDocument();
  });

  it('Catalog asks for scope=catalog: read-only cards, source badges, no deleted view', async () => {
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    await screen.findByText('django-python');
    expect(scopes()).toEqual(['catalog']);
    expect(screen.getByText('System')).toBeInTheDocument();
    expect(screen.getByText('Parent org')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit template/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete template/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Recently deleted' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Use template/ })).toHaveLength(2);
  });

  it('Duplicate copies the full template into this org as a private draft, then shows My templates', async () => {
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate template django-python to my templates' }));
    await waitFor(() => expect(api.createPipelineTemplate).toHaveBeenCalledWith({
      name: 'django-python', description: 'Django starter', keywords: ['python'], category: 'backend',
      visibility: 'private', props: sys.props, inputs: sys.inputs,
    }));
    expect(api.getPipelineTemplate).toHaveBeenCalledWith('s1');
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith(expect.stringContaining('private draft')));
    await waitFor(() => expect(scopes()).toContain('own'));
  });

  it('says why a duplicate failed (a name already taken in this org)', async () => {
    mockRouter.query = { tab: 'catalog' };
    api.createPipelineTemplate.mockResolvedValue({ success: false, message: 'A template named "django-python" already exists' });
    render(<TemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate template django-python to my templates' }));
    await waitFor(() => expect(pageToast.error).toHaveBeenCalledWith(expect.stringContaining('already exists')));
  });

  it('an org with no templates of its own opens on the Catalog when the URL names no tab', async () => {
    serve([], [sys]);
    render(<TemplatesPage />);
    await screen.findByText('django-python');
    expect(scopes()).toEqual(['own', 'catalog']);
  });

  it('stays on an empty My templates the URL asks for, and offers the catalog', async () => {
    serve([], [sys]);
    mockRouter.query = { tab: 'mine' };
    render(<TemplatesPage />);
    await screen.findByText('No templates yet');
    expect(scopes()).toEqual(['own']);
    fireEvent.click(screen.getByRole('button', { name: 'Browse the catalog' }));
    await screen.findByText('django-python');
  });

  it('a system-org caller owns the catalog: no Catalog tab', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: SYSTEM, organizationName: 'system' }, can: () => true });
    serve([sys], []);
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    await screen.findByText('django-python');
    expect(screen.queryByRole('tab', { name: 'Catalog' })).not.toBeInTheDocument();
    expect(scopes()).toEqual(['own']);
  });

  it('search and category narrow the active tab, server-side', async () => {
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    await screen.findByText('django-python');
    fireEvent.change(screen.getByLabelText('Search templates'), { target: { value: 'django' } });
    await waitFor(() => expect(api.listPipelineTemplates).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'catalog', name: 'django', offset: '0' })));
    fireEvent.change(screen.getByLabelText('Filter by category'), { target: { value: 'frontend' } });
    await waitFor(() => expect(api.listPipelineTemplates).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'catalog', category: 'frontend' })));
  });

  it('an empty catalog says so, with the loader hint for a platform admin', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1', organizationName: 'acme' }, can: () => true, isSuperAdmin: true });
    serve([mine], []);
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    await screen.findByText('No shared templates yet');
    expect(screen.getByText(/load-templates\.sh/)).toBeInTheDocument();
  });
});
