// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Organization → Pipelines shows the org's account connectors in
 * ONE line linking to Account connectors (the only place a connector is
 * managed), only for holders of `org_settings:write` (never even reading them
 * otherwise). The old card's fragment (`#pipeline-runners`) redirects to
 * Account connectors. No feature flag gates it; it renders nothing only while
 * connectors are unavailable on the deployment.
 */

import { describe, it, expect, jest, beforeEach, afterEach, beforeAll } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import { PIPELINE_RUNNERS_ANCHOR } from '../src/lib/pipeline-runners';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/settings/ImpersonationPolicySettings', () => ({ ImpersonationPolicySettings: () => null }));
jest.mock('@/components/settings/MfaPolicySettings', () => ({ MfaPolicySettings: () => null }));
jest.mock('@/components/settings/PasswordPolicySettings', () => ({ PasswordPolicySettings: () => null }));
jest.mock('@/components/settings/AuthenticatorPolicySettings', () => ({ AuthenticatorPolicySettings: () => null }));
jest.mock('@/components/settings/SessionPolicySettings', () => ({ SessionPolicySettings: () => null }));
jest.mock('@/components/settings/DomainJoinSettings', () => ({ DomainJoinSettings: () => null }));
jest.mock('@/components/settings/SupportContactSettings', () => ({ SupportContactSettings: () => null }));
jest.mock('@/components/settings/PluginSecurityNotificationSettings', () => ({ PluginSecurityNotificationSettings: () => null }));
jest.mock('@/components/settings/OrgDataExport', () => ({ OrgDataExport: () => null }));
jest.mock('@/components/settings/AIProviderConfig', () => ({ AIProviderConfig: () => null }));
jest.mock('@/components/settings/PipelineToolchainSettings', () => ({ PipelineToolchainSettings: () => <div>card:toolchain</div> }));
jest.mock('@/components/admin/StepUpModal', () => ({ StepUpModal: () => null }));
// No org features at all: the summary must not depend on any.
let mockFeatures = new Set<string>();
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({
    isEnabled: (f: string) => mockFeatures.has(f), features: [...mockFeatures], isLoaded: true, isSuperAdmin: false, canReachBilling: false,
    supportAlias: '', supportAliases: [], deployTarget: 'aws-ec2', adminConsolesEnabled: true, tierPresets: undefined,
    askUiMode: 'ask-agent', cliNpmPackage: 'pb-cli', cliNpmUrl: 'https://npm.example/pb-cli',
  }),
}));

const getPipelineRunners = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAccessToken: () => null,
    getMyOrganization: async () => ({ success: true, data: { organization: { id: 'org-1', name: 'Acme', slug: 'acme' } } }),
    getPipelineRunners: (...a: unknown[]) => getPipelineRunners(...a),
  },
}));

let query: Record<string, string> = {};
const replace = jest.fn<AnyFn>(async () => true);
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query, pathname: '/dashboard/settings', replace, push: jest.fn<AnyFn>() })));

import SettingsPage from '../pages/dashboard/settings';

beforeAll(() => { (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = jest.fn(); });

const admin = () => mockAuthGuard({
  user: { id: 'u1', organizationId: 'org-1', username: 'admin', email: 'a@acme.com', isEmailVerified: true, permissions: ['org_settings:write', 'pipelines:read'] },
  can: (p: string) => p === 'org_settings:write' || p === 'pipelines:read',
});
const connector = (over: Record<string, unknown> = {}) => ({
  id: 'r1', label: 'QA', status: 'active', health: 'healthy', isDefault: false, accountMismatchId: null, homeRegionMismatch: null, reporting: null, enableDeploy: null, ...over,
});
const list = (own: unknown[], inherited: unknown[] = []) => ({
  success: true, data: { available: true, unavailableReason: null, platformEgressIps: null, own, inherited, signingKey: null, defaultRunnerId: null, defaultExplicit: false, latestRunnerVersion: null },
});

beforeEach(() => {
  jest.clearAllMocks();
  query = { tab: 'organization', section: 'pipelines' };
  mockFeatures = new Set();
  window.location.hash = '';
  getPipelineRunners.mockResolvedValue(list([connector({ isDefault: true })]));
});
afterEach(() => { window.location.hash = ''; });

describe('Settings → Organization → Pipelines: the connectors summary', () => {
  it('is one line — count, default, and a link to Account connectors — beside the toolchain card', async () => {
    admin();
    render(<SettingsPage />);
    const line = await screen.findByTestId('connectors-summary');
    expect(line).toHaveTextContent('1 connector · default QA · Manage connectors →');
    expect(within(line).getByRole('link', { name: 'Manage connectors →' })).toHaveAttribute('href', '/dashboard/runners');
    expect(screen.getByText('card:toolchain')).toBeInTheDocument();
    // None of the old card's controls are here any more.
    expect(screen.queryByRole('button', { name: /Rename|Revoke|Test|Install/ })).not.toBeInTheDocument();
  });

  it('counts own and shared live connectors, and the ones needing attention; revoked ones do not count', async () => {
    admin();
    getPipelineRunners.mockResolvedValue(list(
      [connector(), connector({ id: 'r2', label: 'Down', health: 'unreachable' }), connector({ id: 'r3', status: 'revoked' })],
      [connector({ id: 'p1', label: 'Parent prod', isDefault: true, fromOrgId: 'o', fromOrgName: 'Acme' })],
    ));
    render(<SettingsPage />);
    expect(await screen.findByTestId('connectors-summary')).toHaveTextContent('3 connectors · default Parent prod · 1 needs attention · Manage connectors →');
  });

  it('is hidden — and never read — without org_settings:write', async () => {
    mockAuthGuard({
      user: { id: 'u2', organizationId: 'org-1', username: 'dev', email: 'd@acme.com', isEmailVerified: true, permissions: ['pipelines:read'] },
      can: (p: string) => p === 'pipelines:read',
    });
    render(<SettingsPage />);
    await screen.findByText('card:toolchain');
    expect(screen.queryByTestId('connectors-summary')).not.toBeInTheDocument();
    expect(getPipelineRunners).not.toHaveBeenCalled();
  });

  it('is shown to an admin whose org has no features at all', async () => {
    admin();
    mockFeatures = new Set();
    render(<SettingsPage />);
    expect(await screen.findByTestId('connectors-summary')).toBeInTheDocument();
  });

  it('renders nothing while connectors are unavailable (paused)', async () => {
    admin();
    getPipelineRunners.mockResolvedValue({ success: true, data: { available: false, unavailableReason: 'paused', platformEgressIps: null, own: [], inherited: [], signingKey: null } });
    render(<SettingsPage />);
    await waitFor(() => expect(getPipelineRunners).toHaveBeenCalled());
    expect(screen.queryByTestId('connectors-summary')).not.toBeInTheDocument();
  });
});

describe('the old Pipeline runners link', () => {
  it.each([
    ['the fragment alone', {}],
    ['the full old href', { tab: 'organization', section: 'pipelines' }],
  ])('%s redirects to Account connectors', async (_name, q) => {
    admin();
    query = q;
    window.location.hash = `#${PIPELINE_RUNNERS_ANCHOR}`;
    render(<SettingsPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard/runners'));
  });

  it('no other fragment redirects', async () => {
    admin();
    window.location.hash = '#plugin-security';
    render(<SettingsPage />);
    await screen.findByText('card:toolchain');
    expect(replace).not.toHaveBeenCalledWith('/dashboard/runners');
  });
});
