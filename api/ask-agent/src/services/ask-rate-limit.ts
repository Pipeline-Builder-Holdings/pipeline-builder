// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { rateLimitByOrg } from '@pipeline-builder/api-server';
import type { RequestHandler } from 'express';

import { config } from '../config.js';

let limiter: RequestHandler | undefined;

/**
 * The per-org Ask limit (`ASK_RATE_LIMIT_PER_MIN`, default 30 a minute), which
 * caps LLM spend per tenant: mounted on the three QUESTION routes only
 * (`POST /ask-agent`, `/stream`, `/agent/stream`), one bucket shared by all
 * three. The panel's configuration probes (`/providers`, `/availability`) and
 * `/feedback` call no model, so they never draw from it: a team opening the
 * drawer must not use up the org's questions. Keyed on the verified org
 * (service principals exempt), so it runs after authentication. Built once, on
 * first use.
 */
export function askQuestionRateLimit(): RequestHandler {
  limiter ??= rateLimitByOrg({
    name: 'ask',
    max: config.rateLimits.askPerMin,
    windowMs: 60_000,
    message: 'Too many Ask requests',
  });
  return limiter;
}
