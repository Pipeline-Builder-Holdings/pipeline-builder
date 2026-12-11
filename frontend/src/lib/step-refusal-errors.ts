// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ApiError } from '@/lib/api/errors';

/**
 * The step field each run-policy refusal belongs on: `warn` / `ignore` on a
 * security step, and a scan threshold env value below its plugin's floor.
 */
const REFUSAL_FIELD: Readonly<Record<string, string>> = {
  FAILURE_BEHAVIOR_NOT_ALLOWED: 'failureBehavior',
  SCAN_THRESHOLD_BELOW_FLOOR: 'env',
};

const STEP_PATH = /^stages\[(\d+)\]\.steps\[(\d+)\]$/;

/**
 * A pipeline or template save's 400 (`details.steps[]`, each with its props
 * `path` and `refusal`) as builder field errors keyed like
 * `stages.N.steps.M.failureBehavior`, so the refusal shows on the step. Null
 * when the error carries none.
 */
export function stepRefusalFieldErrors(err: unknown): Record<string, string> | null {
  if (!(err instanceof ApiError) || err.statusCode !== 400) return null;
  const steps = err.details?.steps;
  if (!Array.isArray(steps)) return null;
  const out: Record<string, string> = {};
  for (const s of steps as Array<{ path?: unknown; refusal?: { code?: unknown; message?: unknown } }>) {
    const field = typeof s?.refusal?.code === 'string' ? REFUSAL_FIELD[s.refusal.code] : undefined;
    const at = typeof s?.path === 'string' ? STEP_PATH.exec(s.path) : null;
    if (!field || !at || typeof s.refusal?.message !== 'string') continue;
    const key = `stages.${at[1]}.steps.${at[2]}.${field}`;
    out[key] = out[key] ? `${out[key]} ${s.refusal.message}` : s.refusal.message;
  }
  return Object.keys(out).length > 0 ? out : null;
}
