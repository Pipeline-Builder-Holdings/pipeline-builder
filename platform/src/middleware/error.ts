// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, sendError, ErrorCode } from '@pipeline-builder/api-core';
import type { Request, Response, NextFunction } from 'express';

/**
 * A request value made safe for a log line: CR/LF and other control characters
 * are replaced, so a crafted URL (`%0d%0a` decoded by a proxy, or a raw byte)
 * can't forge a second log entry.
 */
function logSafe(value: string): string {
  // Newlines first, in the form log-injection scanners recognise; then every
  // other control character.
  // eslint-disable-next-line no-control-regex
  return value.replace(/\n|\r/g, '?').replace(/[\u0000-\u001f\u007f]/g, '?');
}

const logger = createLogger('platform-api');

/**
 * Handle requests to non-existent routes.
 *
 * @param _req - Express request object (unused)
 * @param res - Express response object
 */
export function notFoundHandler(_req: Request, res: Response): void {
  sendError(res, 404, 'The requested resource could not be found', ErrorCode.NOT_FOUND);
}

/** The `ErrorCode` a 4xx status answers with, so clients see a consistent
 *  machine-readable code alongside the human message. Any other 4xx reads as a
 *  validation error. */
const CLIENT_ERROR_CODES: Readonly<Record<number, ErrorCode>> = {
  400: ErrorCode.VALIDATION_ERROR,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.INSUFFICIENT_PERMISSIONS,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  429: ErrorCode.RATE_LIMIT_EXCEEDED,
};

function pickClientErrorCode(status: number): ErrorCode {
  return CLIENT_ERROR_CODES[status] ?? ErrorCode.VALIDATION_ERROR;
}

/**
 * The HTTP status an error answers with: its `status` (or, as `http-errors` and
 * body-parser also set it, `statusCode`) when that is an integer error status
 * (400–599), else 500. Anything else — a 2xx/3xx, an out-of-range number, a
 * string — is a thrown value that never meant to describe the response, and
 * passing it through would send `err.message` to the client under a status the
 * 5xx scrub below does not cover.
 */
function errorStatus(err: { status?: unknown; statusCode?: unknown }): number {
  const status = err.status ?? err.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

/**
 * Global error handler for uncaught errors in route handlers.
 * Logs error details and returns a standardized error response.
 *
 * @param err - Error object with optional status code
 * @param req - Express request object
 * @param res - Express response object
 * @param _next - Express next function (unused, required for error handler signature)
 */
export function errorHandler(
  err: Error & { status?: number; statusCode?: number },
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const status = errorStatus(err);

  // 5xx errors must NEVER leak `err.message` to clients — the message can
  // contain internal-state info (file paths, query fragments, secrets in
  // bad-config messages). Log the real details (stack included); respond generically.
  if (status >= 500) {
    logger.error(`${req.method} ${logSafe(req.originalUrl)} - ${status}`, {
      message: err.message,
      stack: err.stack,
    });
    return sendError(res, status, 'Internal server error', ErrorCode.INTERNAL_ERROR);
  }

  // 4xx: the caller's mistake (malformed JSON, an oversized body), not ours — a
  // warning without a stack trace, so a client's bad requests don't read as
  // server faults in the error log.
  logger.warn(`${req.method} ${logSafe(req.originalUrl)} - ${status}`, { message: err.message });
  // Client-visible. Pick a code keyed on the status so clients can branch on it
  // instead of parsing the human message.
  sendError(res, status, err.message, pickClientErrorCode(status));
}
