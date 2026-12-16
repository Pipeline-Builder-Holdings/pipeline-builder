// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The HTTP methods that only read (RFC 9110 "safe" methods, all idempotent): the
 * one list behind every read/write split — the route table's write flag, the
 * read-only impersonation block, the authz-denial audit and the HTTP client's
 * auto-retry.
 */
const SAFE_HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether `method` (any case) only reads. A missing method is not known to read. */
export function isSafeHttpMethod(method: string | undefined): boolean {
  return method !== undefined && SAFE_HTTP_METHODS.has(method.toUpperCase());
}
