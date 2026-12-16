// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { orgRoleColor } from '@/lib/org-roles';
import { Badge, type BadgeColor } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Checkbox';
import { RelativeTime } from '@/components/ui/RelativeTime';
import type { Column } from '@/components/ui/DataTable';
import type { Invitation, InvitationStatus } from '@/types';

/**
 * Each invitation status: the filter's label and the badge colour. `pending` is
 * YELLOW, as on every other status surface: it means "waiting on someone".
 */
export const INVITATION_STATUS_META = {
  pending: { label: 'Pending', color: 'yellow' },
  accepted: { label: 'Accepted', color: 'green' },
  expired: { label: 'Expired', color: 'gray' },
  revoked: { label: 'Revoked', color: 'red' },
} as const satisfies Record<InvitationStatus, { label: string; color: BadgeColor }>;

interface BuildInvitationColumnsOptions {
  /** Read-only-aware `can('invitations:manage')` — gates the selection
   *  checkboxes and the Resend / Revoke row actions, so a read-only
   *  impersonation session sees the roster without controls that would 403. */
  canManageInvitations: boolean;
  /** The invitation currently being resent, so its button shows progress. */
  resendLoadingId: string | null;
  selectedIds: Set<string>;
  allPendingSelected: boolean;
  toggleSelected: (id: string) => void;
  toggleSelectAllPending: () => void;
  onResend: (inv: Invitation) => void;
  onRevoke: (inv: Invitation) => void;
}

/** Builds the Invitations roster DataTable columns (the counterpart of `buildMemberColumns`). */
export function buildInvitationColumns({
  canManageInvitations,
  resendLoadingId,
  selectedIds,
  allPendingSelected,
  toggleSelected,
  toggleSelectAllPending,
  onResend,
  onRevoke,
}: BuildInvitationColumnsOptions): Column<Invitation>[] {
  return [
    ...(canManageInvitations ? [{
      id: 'select',
      // Header checkbox toggles all visible pending rows. Only pending invites
      // are revocable, so non-pending rows render no checkbox.
      header: (
        <Checkbox
          aria-label="Select all pending invitations"
          checked={allPendingSelected}
          onChange={toggleSelectAllPending}
          className="h-4 w-4 cursor-pointer"
        />
      ),
      headerClassName: 'w-10',
      cellClassName: 'w-10',
      render: (inv: Invitation) => inv.status === 'pending' ? (
        <Checkbox
          aria-label={`Select invitation for ${inv.email}`}
          checked={selectedIds.has(inv.id)}
          onChange={() => toggleSelected(inv.id)}
          className="h-4 w-4 cursor-pointer"
        />
      ) : null,
    } as Column<Invitation>] : []),
    // No `sortValue` on these columns: the list is server-paginated and the
    // endpoint has no sort param, so a client sort would only reorder one page.
    {
      id: 'email',
      header: 'Email',
      render: (inv) => <span className="text-sm font-medium text-fg">{inv.email}</span>,
    },
    {
      id: 'role',
      header: 'Grants',
      /** The coarse role AND the Roles the invitation assigns on acceptance: what accepting it grants. */
      render: (inv) => (
        <span className="inline-flex flex-wrap items-center gap-1">
          <Badge color={orgRoleColor(inv.role)}>{inv.role}</Badge>
          {(inv.roleNames ?? []).map((name) => (
            <Badge key={name} color="blue">{name}</Badge>
          ))}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      render: (inv) => <Badge color={INVITATION_STATUS_META[inv.status]?.color ?? 'gray'}>{inv.status}</Badge>,
    },
    {
      id: 'invitedBy',
      header: 'Invited by',
      cellClassName: 'text-sm text-fg-muted',
      render: (inv) => <>{inv.inviterName || inv.invitedBy || 'Unknown'}</>,
    },
    {
      id: 'createdAt',
      header: 'Created',
      cellClassName: 'text-sm text-fg-muted',
      render: (inv) => <RelativeTime value={inv.createdAt} />,
    },
    {
      id: 'expiresAt',
      header: 'Expires',
      cellClassName: 'text-sm text-fg-muted',
      render: (inv) => <RelativeTime value={inv.expiresAt} />,
    },
    {
      id: 'actions',
      header: 'Actions',
      headerClassName: 'text-right',
      cellClassName: 'text-right text-sm font-medium',
      render: (inv) => inv.status === 'pending' && canManageInvitations ? (
        <>
          <button type="button" onClick={() => onResend(inv)} disabled={resendLoadingId === inv.id} aria-label={`Resend invitation to ${inv.email}`} className="action-link mr-4">
            {resendLoadingId === inv.id ? 'Sending...' : 'Resend'}
          </button>
          <button type="button" onClick={() => onRevoke(inv)} aria-label={`Revoke invitation for ${inv.email}`} className="action-link-danger">Revoke</button>
        </>
      ) : null,
    },
  ];
}
