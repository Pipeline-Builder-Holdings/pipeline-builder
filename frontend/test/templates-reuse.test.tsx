// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Templates page: what connects a template to the pipelines and plugins
 * around it.
 *
 * - A card says how many pipelines were made from it ("used by N pipelines";
 *   "of your" on the Catalog), and deleting one in use says what that means.
 * - A Catalog card names the plugins it needs that this org can't resolve yet,
 *   checked once per page, each linking to the plugin catalog.
 * - `?plugin=<name>` (a plugin's "In N templates" link) narrows the list to the
 *   templates that reference it, shown as a chip that clears it.
 * - Use template sends the template's id with the create, so the pipeline can
 *   later say when the template changed.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/templates', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const api = {
  listPipelineTemplates: jest.fn<AnyFn>(),
  getPipelineTemplate: jest.fn<AnyFn>(),
  checkPipelineTemplatePlugins: jest.fn<AnyFn>(),
  instantiatePipelineTemplate: jest.fn<AnyFn>(),
  createPipeline: jest.fn<AnyFn>(),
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
const mine = { id: 'm1', orgId: 'org-1', name: 'Our service', category: 'backend', visibility: 'org', createdBy: 'u1', keywords: [], inputs: [], props: {}, version: 1, usageCount: 3 };
const sys = { id: 's1', orgId: SYSTEM, name: 'django-python', category: 'backend', visibility: 'public', createdBy: 'sys', keywords: [], inputs: [], props: {}, version: 2, usageCount: 1 };
const sys2 = { ...sys, id: 's2', name: 'react-javascript', usageCount: 0 };

function serve(own: unknown[], catalog: unknown[]) {
  api.listPipelineTemplates.mockImplementation(async (params: Record<string, string>) => {
    const rows = params.scope === 'catalog' ? catalog : own;
    return { success: true, data: { templates: rows, pagination: { total: rows.length } } };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.query = {};
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1', organizationName: 'acme' }, can: () => true });
  serve([mine], [sys, sys2]);
  api.checkPipelineTemplatePlugins.mockResolvedValue({ success: true, data: { checks: { s1: { missing: ['bandit', 'snyk'] }, s2: { missing: [] } } } });
  api.getPipelineIdentity.mockResolvedValue({ success: true, data: { organization: 'acme' } });
  api.instantiatePipelineTemplate.mockResolvedValue({ success: true, data: { props: { project: 'web', synth: {} } } });
  api.createPipeline.mockResolvedValue({ success: true, data: { pipeline: { id: 'new-p' } } });
  clearQueryCache();
});

describe('templates: used by N pipelines', () => {
  it('a card says how many pipelines were made from it; the Catalog says "of your"', async () => {
    const { unmount } = render(<TemplatesPage />);
    expect(await screen.findByText(/used by 3 pipelines/)).toBeInTheDocument();
    unmount();
    clearQueryCache();
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    expect(await screen.findByText(/used by 1 of your pipeline$/)).toBeInTheDocument();
  });

  it('deleting a template in use says its pipelines keep working but lose the update notice', async () => {
    render(<TemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete template Our service' }));
    expect(await screen.findByTestId('delete-template-usage')).toHaveTextContent('3 pipelines were made from this template');
  });
});

describe('templates: plugins a catalog template needs', () => {
  it('checks the page once and names what this org lacks, each linking to the plugin catalog', async () => {
    mockRouter.query = { tab: 'catalog' };
    render(<TemplatesPage />);
    const note = await screen.findByTestId('missing-plugins');
    expect(api.checkPipelineTemplatePlugins).toHaveBeenCalledTimes(1);
    expect(api.checkPipelineTemplatePlugins).toHaveBeenCalledWith(['s1', 's2']);
    expect(note).toHaveTextContent('Needs 2 plugins');
    expect(screen.getByRole('link', { name: 'snyk' })).toHaveAttribute('href', '/dashboard/plugins?tab=catalog&q=snyk');
    // The other card needs nothing: one note on the page.
    expect(screen.getAllByTestId('missing-plugins')).toHaveLength(1);
  });

  it('My templates are not checked', async () => {
    render(<TemplatesPage />);
    await screen.findByText('Our service');
    expect(api.checkPipelineTemplatePlugins).not.toHaveBeenCalled();
  });
});

describe('templates: ?plugin= filter', () => {
  it('asks the list for that plugin, shows it as a chip, and the chip clears it', async () => {
    mockRouter.query = { plugin: 'snyk' };
    render(<TemplatesPage />);
    await screen.findByText('Our service');
    expect(api.listPipelineTemplates).toHaveBeenCalledWith(expect.objectContaining({ plugin: 'snyk', scope: 'own' }));
    expect(screen.getByTestId('plugin-filter')).toHaveTextContent('Uses plugin snyk');
    fireEvent.click(screen.getByRole('button', { name: 'Stop filtering by plugin snyk' }));
    expect(mockRouter.replace).toHaveBeenCalledWith(expect.objectContaining({ query: {} }), undefined, { shallow: true });
  });

  it('with none of your own using it, lands on the Catalog', async () => {
    mockRouter.query = { plugin: 'snyk' };
    serve([], [sys]);
    render(<TemplatesPage />);
    await waitFor(() => expect(api.listPipelineTemplates).toHaveBeenCalledWith(expect.objectContaining({ plugin: 'snyk', scope: 'catalog' })));
  });
});

describe('templates: Use template records the template', () => {
  it('sends the template id with the create', async () => {
    render(<TemplatesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Use template/ }));
    fireEvent.change(screen.getByPlaceholderText('my-service'), { target: { value: 'web' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create pipeline' }));
    await waitFor(() => expect(api.createPipeline).toHaveBeenCalledWith(expect.objectContaining({ templateId: 'm1', project: 'web' })));
  });
});
