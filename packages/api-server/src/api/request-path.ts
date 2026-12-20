// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Request } from 'express';

/**
 * The service-local request path, without the query string (a stray `?token=` /
 * `?ticket=` must never be logged). From `originalUrl`, not `req.path`: a router
 * that answered never restored its mount prefix, so `req.path` can be the
 * mount-relative remainder (`/abc` for `/pipelines/abc`).
 */
export function requestPath(req: Request): string {
  return (req.originalUrl ?? req.url ?? '').split('?')[0] ?? '';
}
