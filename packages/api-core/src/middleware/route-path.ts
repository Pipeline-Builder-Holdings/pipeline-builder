// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Express route-path joining shared by the route table and the Ask provenance
 * gate. Slashes are trimmed with linear scans, not `/\/+$/`-style regexes, so a
 * path made of many slashes costs linear time.
 */

const SLASH = 47;

function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === SLASH) end--;
  return s.slice(0, end);
}

function trimLeadingSlashes(s: string): string {
  let start = 0;
  while (start < s.length && s.charCodeAt(start) === SLASH) start++;
  return s.slice(start);
}

/** `prefix` + `path` with one slash between them and none trailing (a lone '/' stays '/'). */
export function joinRoutePath(prefix: string, path: string): string {
  const joined = `${trimTrailingSlashes(prefix)}/${trimLeadingSlashes(path)}`;
  return joined.length > 1 ? trimTrailingSlashes(joined) : '/';
}
