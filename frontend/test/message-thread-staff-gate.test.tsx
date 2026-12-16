// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The thread's STAFF-side gates, against what the message service enforces.
 *
 * - Replying to a support thread from the system org needs
 *   `support_cases:write` (create-message.ts `isSupportStaff`): a system-org
 *   member without it — billing, finance — is refused ("Only support staff may
 *   reply to a support case") even with `messages:write`.
 * - The canned-reply library is `requireSystemOrgPermission('support_content:write')`
 *   on READ as well as write, so the picker must not ask for it without that grant.
 * - An upload that comes back without an attachment is a failure the person
 *   has to see, not a silently dropped file.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThreadView } from '../src/components/message/ThreadView';
import { SYSTEM_ORG_ID } from '../src/lib/constants';
import type { Message } from '../src/types';

const getThread = jest.fn<AnyFn>();
const getCannedResponses = jest.fn<AnyFn>();
const uploadAttachment = jest.fn<AnyFn>();

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getThread: (...a: unknown[]) => getThread(...a),
    getCannedResponses: (...a: unknown[]) => getCannedResponses(...a),
    uploadAttachment: (...a: unknown[]) => uploadAttachment(...a),
    uploadSupportAttachment: jest.fn(),
    replyToMessage: jest.fn(),
    replyToSupportCase: jest.fn(),
  },
}));

let mockUser: { id: string; organizationId: string; permissions: string[] } | null = null;
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: mockUser, organizations: [] })));

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}

/** A tenant's support message, as the system org sees it. */
const SUPPORT_ROOT = {
  id: 'm1', subject: 'Help', content: 'our builds are stuck',
  orgId: 'org-2', recipientOrgId: SYSTEM_ORG_ID, createdBy: 'tenant-user', messageType: 'conversation',
  channel: 'support', priority: 'normal', createdAt: '2026-09-01T00:00:00Z', attachments: [],
} as unknown as Message;

const CASE = {
  threadId: 'm1', displayNumber: 7, status: 'open', severity: 'normal', level: 'support_standard',
  openedWithIncident: false, tenantContact: 'tenant-user', firstResponseAt: null, createdAt: '2026-09-01T00:00:00Z', closedAt: null,
};

function renderAsSystemOrg(permissions: string[], extra: Partial<React.ComponentProps<typeof ThreadView>> = {}) {
  mockUser = { id: 'staff-1', organizationId: SYSTEM_ORG_ID, permissions };
  return render(
    <ThreadView
      rootMessage={SUPPORT_ROOT}
      currentOrgId={SYSTEM_ORG_ID}
      currentUserId="staff-1"
      onBack={jest.fn<AnyFn>()}
      onThreadRead={jest.fn<AnyFn>()}
      canWrite
      {...extra}
    />,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  getThread.mockResolvedValue({ data: { messages: [SUPPORT_ROOT] } });
  getCannedResponses.mockResolvedValue({ success: true, data: { responses: [{ id: 'c1', title: 'Rotate a key', body: 'Go to settings' }] } });
});

describe('replying to a support thread from the system org', () => {
  it('is refused to a system-org member who is not support staff, even with messages:write', async () => {
    renderAsSystemOrg(['messages:write'], { supportCase: CASE });
    await screen.findByText('our builds are stuck');
    const box = screen.getByRole('textbox', { name: 'Reply to conversation' });
    expect(box).toBeDisabled();
    expect(box).toHaveAttribute('title', expect.stringMatching(/support staff/i));
  });

  it('is refused on a case-less support thread too (the server checks the channel)', async () => {
    renderAsSystemOrg(['messages:write']);
    await screen.findByText('our builds are stuck');
    expect(screen.getByRole('textbox', { name: 'Reply to conversation' })).toBeDisabled();
  });

  // The inline note names messages:write. For a system-org member refused by
  // the staff gate that is the wrong permission: granting it would not let
  // them reply, so the note must not appear next to the real reason.
  it('does not blame messages:write when the refusal is the staff gate', async () => {
    renderAsSystemOrg([], { supportCase: CASE, canWrite: false });
    await screen.findByText('our builds are stuck');
    expect(screen.getByRole('textbox', { name: 'Reply to conversation' })).toHaveAttribute('title', expect.stringMatching(/support staff/i));
    expect(screen.queryByText(/replying and attaching files need/i)).not.toBeInTheDocument();
  });

  it('is offered to support staff', async () => {
    renderAsSystemOrg(['messages:write', 'support_cases:write'], { supportCase: CASE });
    await screen.findByText('our builds are stuck');
    expect(screen.getByRole('textbox', { name: 'Reply to conversation' })).toBeEnabled();
  });
});

describe('the canned-reply picker', () => {
  it('does not read the library without support_content:write', async () => {
    renderAsSystemOrg(['messages:write', 'support_cases:write'], { supportCase: CASE });
    await screen.findByText('our builds are stuck');
    expect(getCannedResponses).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox', { name: 'Insert a canned reply' })).not.toBeInTheDocument();
  });

  // `GET /messages/support/cases` lists the CALLER's org's cases, so in the
  // system org's inbox a tenant's support thread never carries a case: the
  // staff signal is the support channel, or the picker is unreachable.
  it('is offered on a support-channel thread that carries no case — the staff inbox never has one', async () => {
    renderAsSystemOrg(['messages:write', 'support_cases:write', 'support_content:write']);
    expect(await screen.findByRole('combobox', { name: 'Insert a canned reply' })).toBeInTheDocument();
  });

  it('offers the library to staff who hold support_content:write', async () => {
    renderAsSystemOrg(['messages:write', 'support_cases:write', 'support_content:write'], { supportCase: CASE });
    expect(await screen.findByRole('combobox', { name: 'Insert a canned reply' })).toBeInTheDocument();
  });
});

describe('a reply upload that returns no attachment', () => {
  it('says the upload failed instead of dropping the file silently', async () => {
    uploadAttachment.mockResolvedValue({ success: true, data: {} });
    const nonSupport = { ...SUPPORT_ROOT, channel: undefined, orgId: 'org-1', recipientOrgId: 'org-2' } as unknown as Message;
    mockUser = { id: 'u1', organizationId: 'org-1', permissions: ['messages:write'] };
    render(
      <ThreadView rootMessage={nonSupport} currentOrgId="org-1" currentUserId="u1" onBack={jest.fn<AnyFn>()} onThreadRead={jest.fn<AnyFn>()} canWrite />,
    );
    await screen.findByText('our builds are stuck');
    fireEvent.change(screen.getByLabelText('Attach files to reply'), { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/upload failed/i)).toBeInTheDocument();
  });
});
