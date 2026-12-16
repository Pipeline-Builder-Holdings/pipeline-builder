// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { setGauge } from '@pipeline-builder/api-server';
import type { RequestHandler, Response } from 'express';

/**
 * What ask-agent has in flight, by kind: Ask questions (`ask`: the three
 * question routes, mostly long streams) and proxied Bedrock calls
 * (`bedrock-proxy`). Exported as `ask_inflight_requests{kind}`, the signal the
 * deployments scale ask-agent on: both are I/O-bound waits on a model that
 * never move the pod's CPU, so a CPU target alone would never add a replica.
 */
export type InflightKind = 'ask' | 'bedrock-proxy';

const counts: Record<InflightKind, number> = { 'ask': 0, 'bedrock-proxy': 0 };

function publish(kind: InflightKind): void {
  setGauge('ask_inflight_requests', { kind }, counts[kind]);
}
publish('ask');
publish('bedrock-proxy');

/**
 * Count one request of `kind` until its response closes (finished, failed or
 * abandoned by the client: `close` fires in every case, exactly once).
 */
export function holdInflight(kind: InflightKind, res: Response): void {
  counts[kind] += 1;
  publish(kind);
  res.once('close', () => {
    counts[kind] -= 1;
    publish(kind);
  });
}

/** The Ask question routes under `/ask-agent` (POST): the how-to answer, its stream, and the agent turn. */
const QUESTION_PATHS: ReadonlySet<string> = new Set(['/', '/stream', '/agent/stream']);

/** Middleware for the `/ask-agent` mount: counts the question routes as `ask`, passes everything else through. */
export const trackAskInflight: RequestHandler = (req, res, next) => {
  if (req.method === 'POST' && QUESTION_PATHS.has(req.path)) holdInflight('ask', res);
  next();
};
