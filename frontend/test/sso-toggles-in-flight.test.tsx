// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The SSO "Enable" and "Require" switches. The step-up dialog closes the moment
 * it hands over its token, but the PATCH is still on the wire and the switch
 * keeps showing the OLD value until it lands — so it must be locked meanwhile,
 * or a second click opens another step-up and sends the write again (the same
 * double-submit the wizard's Domains step guards against).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { OrgIdpConfigDto } from '@/types';
import { SsoEnableToggle } from '../src/components/sso/SsoEnableToggle';
import { SsoRequiredToggle } from '../src/components/sso/SsoRequiredToggle';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

const patchOwnOrgIdpConfig = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { patchOwnOrgIdpConfig: (...a: unknown[]) => patchOwnOrgIdpConfig(...a) },
}));

jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose }: { onConfirmed: (t: string) => Promise<void> | void; onClose: () => void }) => (
    <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Verify</button>
  ),
}));

const CONFIG = {
  orgId: 'org-1',
  protocol: 'oidc',
  provider: 'generic-oidc',
  hasClientSecret: true,
  enabled: true,
  ssoRequired: false,
  allowedEmailDomains: [],
  lastTest: { at: '2026-12-01T00:00:00Z', ok: true, protocol: 'oidc' },
  updatedAt: '2026-12-01T00:00:00Z',
} as unknown as OrgIdpConfigDto;

let settle: (v: unknown) => void = () => {};
beforeEach(() => {
  jest.clearAllMocks();
  patchOwnOrgIdpConfig.mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
});

describe('SSO switches while their write is in flight', () => {
  it('Enable single sign-on is locked until the PATCH lands', async () => {
    const onSaved = jest.fn<AnyFn>();
    render(<SsoEnableToggle orgId="org-1" config={CONFIG} readOnly={false} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('switch', { name: /enable single sign-on/i }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });

    expect(patchOwnOrgIdpConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('switch', { name: /enable single sign-on/i })).toBeDisabled();

    await act(async () => { settle({ success: true, data: { config: { ...CONFIG, enabled: false } } }); });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(screen.getByRole('switch', { name: /enable single sign-on/i })).not.toBeDisabled();
  });

  it('Require single sign-on is locked until the PATCH lands', async () => {
    const onSaved = jest.fn<AnyFn>();
    render(<SsoRequiredToggle orgId="org-1" config={CONFIG} readOnly={false} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('switch', { name: /require single sign-on/i }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });

    expect(patchOwnOrgIdpConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('switch', { name: /require single sign-on/i })).toBeDisabled();

    await act(async () => { settle({ success: true, data: { config: { ...CONFIG, ssoRequired: true } } }); });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ ssoRequired: true }));
  });

  it('a refused write shows its error and frees the switch', async () => {
    patchOwnOrgIdpConfig.mockRejectedValue(new Error('Nope'));
    render(<SsoEnableToggle orgId="org-1" config={CONFIG} readOnly={false} onSaved={jest.fn<AnyFn>()} />);
    fireEvent.click(screen.getByRole('switch', { name: /enable single sign-on/i }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });
    expect(await screen.findByText('Nope')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /enable single sign-on/i })).not.toBeDisabled();
  });

  it.each([
    ['Enable', /enable single sign-on/i, (c: OrgIdpConfigDto) => <SsoEnableToggle orgId="org-1" config={c} readOnly={false} onSaved={jest.fn<AnyFn>()} />],
    ['Require', /require single sign-on/i, (c: OrgIdpConfigDto) => <SsoRequiredToggle orgId="org-1" config={c} readOnly={false} onSaved={jest.fn<AnyFn>()} />],
  ] as const)('%s toasts the save\'s non-blocking warnings, like every IdP save', async (_name, label, ui) => {
    render(ui(CONFIG));
    fireEvent.click(screen.getByRole('switch', { name: label }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });
    await act(async () => {
      settle({ success: true, data: { config: CONFIG, warnings: [{ code: 'IDP_GOOGLE_NO_VERIFIED_DOMAIN', message: 'Verify a domain' }] } });
    });
    expect(toast.warning).toHaveBeenCalledWith('Verify a domain');
  });
});
