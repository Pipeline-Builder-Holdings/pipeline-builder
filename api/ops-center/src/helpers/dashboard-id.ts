// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendError } from '@pipeline-builder/api-core';
import type { NextFunction, Request, Response } from 'express';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `router.param('id', …)` for the dashboard routes: dashboard ids are UUIDs, so
 * anything else cannot name one and is answered 404 — the same answer as a
 * UUID that matches nothing, so a stale or mistyped link reads as "not found"
 * instead of reaching Postgres and failing its uuid cast as a 400.
 */
export function dashboardIdParam(_req: Request, res: Response, next: NextFunction, id: string): void {
  if (!UUID.test(id)) {
    sendError(res, 404, 'Dashboard not found');
    return;
  }
  next();
}
