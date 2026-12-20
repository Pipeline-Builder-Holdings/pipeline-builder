// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendError, type AppError } from '@pipeline-builder/api-core';
import type { Response } from 'express';

/** Answer a typed {@link AppError} with its own status (500 when that is not an error status), code and details. */
export function sendAppError(res: Response, error: AppError): void {
  const status = error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (error.details === undefined) sendError(res, status, error.message, error.code);
  else sendError(res, status, error.message, error.code, error.details);
}
