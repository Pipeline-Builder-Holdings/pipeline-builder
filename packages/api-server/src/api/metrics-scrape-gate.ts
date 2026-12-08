// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { safeEqual, sendError } from '@pipeline-builder/api-core';
import type { NextFunction, Request, Response } from 'express';
import { apiServerConfig } from '../config.js';

/**
 * The `METRICS_SCRAPE_TOKEN` gate on a service's `/metrics` — the ONE copy,
 * mounted by `createApp` and by platform (which builds its own Express app).
 *
 * Unset leaves the endpoint open, so enabling it is a deliberate, coordinated
 * change (Prometheus `bearer_token` / `bearer_token_file`) rather than a silent
 * monitoring outage. Set, the scraper must present it as a bearer token,
 * compared in constant time (a length-independent equality check would leak
 * the token a byte at a time); anything else is a 404 that confirms nothing.
 * Read per request, so a rotation needs no restart.
 */
export function requireMetricsScrapeToken(req: Request, res: Response, next: NextFunction): void {
  const token = apiServerConfig.metrics.scrapeToken;
  if (!token) {
    next();
    return;
  }
  const header = req.headers.authorization;
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
  if (!presented || !safeEqual(presented, token)) {
    sendError(res, 404, 'Not found');
    return;
  }
  next();
}
