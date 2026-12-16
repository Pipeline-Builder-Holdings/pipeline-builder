// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The sysadmin org-detail page (`pages/dashboard/admin/orgs/[orgId].tsx`). */
const ADMIN_ORGS_PATH = '/dashboard/admin/orgs';

/** A link to an org's detail page: the id is one path segment, so it is encoded. */
export function adminOrgHref(orgId: string, query?: Record<string, string>): string {
  const qs = query ? new URLSearchParams(query).toString() : '';
  return `${ADMIN_ORGS_PATH}/${encodeURIComponent(orgId)}${qs ? `?${qs}` : ''}`;
}
