// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Administrator access across an organization switch. The settings page stays
 * mounted when the org switcher swaps the active org, so this card gets a new
 * `orgId` in place. It kept the PREVIOUS org's policy in local state: while the
 * new org's read was in flight — and for good if that read failed — it showed
 * the old org's setting as this org's, and Save would write it to the new org.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { ImpersonationPolicySettings } from '../src/components/settings/ImpersonationPolicySettings';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => ({ success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() })));
jest.mock('@/components/admin/StepUpModal', () => ({ __esModule: true, StepUpModal: () => null }));

const getImpersonationPolicy = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getImpersonationPolicy: (...a: unknown[]) => getImpersonationPolicy(...a),
    updateImpersonationPolicy: jest.fn<AnyFn>(),
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  getImpersonationPolicy.mockImplementation(async (orgId: string) => {
    if (orgId === 'org-b') throw new Error('Org B policy unavailable');
    return { success: true, data: { policy: 'open', allowSelfApproval: false, own: { policy: 'open', allowSelfApproval: false }, resolved: true } };
  });
});

describe('ImpersonationPolicySettings — switching organization', () => {
  it('does not show (or offer to save) the previous org\'s policy for the new one', async () => {
    const { rerender } = render(<ImpersonationPolicySettings orgId="org-a" readOnly={false} />);
    expect(await screen.findByRole('radio', { name: /^open/i })).toBeChecked();

    rerender(<ImpersonationPolicySettings orgId="org-b" readOnly={false} />);
    expect(await screen.findByText(/Org B policy unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /^open/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
  });
});
