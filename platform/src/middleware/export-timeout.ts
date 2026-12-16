// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { NextFunction, Request, Response } from 'express';
import { EXPORT_REQUEST_TIMEOUT_MS } from '../constants/request-timeouts.js';

/**
 * Move a data export's deadline from the server-wide `REQUEST_TIMEOUT_MS`
 * (api-server's `requestTimeout()`, mounted in index.ts) to
 * {@link EXPORT_REQUEST_TIMEOUT_MS}. The 503 answer stays; only its deadline
 * moves. Platform has no idempotency store, so unlike api-server's
 * `extendRequestTimeout` there is no reservation to extend.
 */
export function extendExportTimeout(req: Request, res: Response, next: NextFunction): void {
  res.setTimeout?.(EXPORT_REQUEST_TIMEOUT_MS);
  req.setTimeout?.(EXPORT_REQUEST_TIMEOUT_MS);
  next();
}
