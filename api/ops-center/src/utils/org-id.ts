// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE shape an organization id must have before ops-center quotes it into a
 * PromQL `org_id` matcher, a catalog `$ORG` substitution or a Loki tenant
 * header. One definition, so an id one feature accepts is never refused (or
 * scoped to nothing) by another. No quote, backslash, brace or `|` can appear,
 * so it cannot break out of a quoted matcher or split a tenant list.
 */
const ORG_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

export function isValidOrgId(orgId: string | undefined): orgId is string {
  return orgId !== undefined && ORG_ID_RE.test(orgId);
}
