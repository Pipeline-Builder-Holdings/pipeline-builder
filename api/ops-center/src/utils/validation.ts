// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendError } from '@pipeline-builder/api-core';
import type { Response } from 'express';
import type { z } from 'zod';

/**
 * Validate data against a Zod schema. Returns the parsed value, or null after
 * answering 400 (`VALIDATION_ERROR`, naming the first issue) — every controller
 * uses it as `const body = validateBody(...); if (!body) return;`.
 */
export function validateBody<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const firstIssue = result.error.issues[0];
  const message = firstIssue
    ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
    : 'Validation failed';
  sendError(res, 400, message, 'VALIDATION_ERROR');
  return null;
}
