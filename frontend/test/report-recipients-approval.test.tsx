// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Approving an external report recipient.
 *
 * When the org requires approval, an external address is stored UNAPPROVED and is not
 * delivered to until an administrator approves it — even after the address confirms
 * itself by email (the server reports it as `pending_approval`). The approval is the
 * add route called by someone holding `org_settings:write`: re-adding an existing
 * address upserts it and stamps the approver. These tests pin that the list says so in
 * words, and that an administrator has a visible way to do it.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

const mockAdd = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    addReportRecipient: (...a: unknown[]) => mockAdd(...(a as [])),
    resendReportRecipientVerification: jest.fn(),
    removeReportRecipient: jest.fn(),
  },
}));

import { REPORT_RECIPIENT_BLOCK_LABELS } from '@pipeline-builder/api-core/report-catalog';
import { blockedLabel } from '@/components/reports/stakeholder/ReportDefinitionForm';
import { ReportRecipients } from '@/components/reports/stakeholder/ReportRecipients';

const pending = {
  id: 'rec-1',
  email: 'cfo@partner.test',
  displayName: 'Dana',
  verified: true,
  unsubscribed: false,
  bounceCount: 0,
  approvedBy: null,
  deliverable: false,
  blockedReason: 'pending_approval' as const,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const policy = { externalSharing: false, recipientDomains: ['partner.test'], requireApproval: true, defaultTimezone: null, defaultWeekStart: null };

beforeEach(() => {
  jest.clearAllMocks();
  mockAdd.mockResolvedValue({ success: true, data: { recipient: { ...pending, approvedBy: 'admin-1', deliverable: true }, pendingApproval: false, confirmationSent: false } });
});

describe('a recipient awaiting admin approval', () => {
  it('is labelled as awaiting approval, not as undeliverable or bouncing', () => {
    expect(blockedLabel('pending_approval')).toBe('awaiting admin approval');
    render(<ReportRecipients recipients={[pending]} policy={policy} canAuthor onChanged={() => {}} />);
    expect(screen.getByText(/awaiting admin approval/i)).toBeTruthy();
    expect(screen.queryByText('Bouncing')).toBeNull();
  });

  it('offers an administrator an Approve action that re-adds the address as them', async () => {
    const onChanged = jest.fn();
    render(<ReportRecipients recipients={[pending]} policy={policy} canAuthor canApprove onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: /approve cfo@partner\.test/i }));
    await waitFor(() => expect(mockAdd).toHaveBeenCalledWith({ email: 'cfo@partner.test', displayName: 'Dana' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('does not offer Approve to an author without org_settings:write', () => {
    render(<ReportRecipients recipients={[pending]} policy={policy} canAuthor onChanged={() => {}} />);
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
  });
});

describe('recipient block labels', () => {
  it('come from the report catalog, with an unknown reason read as "not deliverable"', () => {
    for (const [reason, label] of Object.entries(REPORT_RECIPIENT_BLOCK_LABELS)) expect(blockedLabel(reason)).toBe(label);
    expect(blockedLabel('pending_verification')).toBe('awaiting confirmation');
    expect(blockedLabel('something_new')).toBe('not deliverable');
    expect(blockedLabel('toString')).toBe('not deliverable');
    expect(blockedLabel(undefined)).toBe('not deliverable');
  });
});
