// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether an OIDC role's `<issuer-host>:sub` trust condition actually scopes
 * the subject, as one dependency-free module. Three places hold the same rule:
 * the API's `RoleConfigSchema`, pipeline-core's synth-time trust builder
 * (`core/role.ts`) and the browser's role form
 * (`@pipeline-builder/api-core/oidc-subject`), so a pattern the form accepts is
 * one the server and the synth accept too.
 */

/** Why an unscoped subject is refused, worded for a person filling in the form. */
export const UNSCOPED_OIDC_SUBJECT_REASON =
  "a bare '*' wildcard, or a pattern that does not name the owner/repo (e.g. 'repo:*'), matches every repository the issuer serves";

/**
 * True when one OIDC subject pattern admits every subject: a bare wildcard
 * (`*`, `?*`), or a pattern whose only literal text is the claim-kind prefix
 * and separators (`repo:*`, `repo:*:*`, `project_path:*`) — for GitHub / GitLab
 * that is every repository the issuer serves. A GitHub `repo:<owner>/<repo>:…`
 * pattern must also name its owner literally: `repo:*:ref:refs/heads/main` is
 * the main branch of EVERY repository. A value with no wildcard is an exact
 * subject (only an empty one is unscoped).
 */
export function isUnscopedOidcSubject(value: string): boolean {
  const v = value.trim();
  if (!/[*?]/.test(v)) return v.length === 0;
  if (/^([A-Za-z_]+:)?[:/]*$/.test(v.replace(/[*?]/g, ''))) return true;
  if (v.startsWith('repo:')) {
    const owner = /^repo:([^/]*)\//.exec(v)?.[1];
    return !owner || /[*?]/.test(owner);
  }
  return false;
}

/**
 * True when a `:sub` condition matches any subject: no values, or ANY value is
 * unscoped — a multi-valued condition is any-of, so one unscoped value among
 * scoped ones still admits every subject.
 */
export function isUnscopedOidcSubjectCondition(value: string | string[]): boolean {
  const values = Array.isArray(value) ? value : [value];
  return values.length === 0 || values.some(isUnscopedOidcSubject);
}
