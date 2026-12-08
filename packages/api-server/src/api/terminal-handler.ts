// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AppError, createLogger, ErrorCode, sendError, sendInternalError } from '@pipeline-builder/api-core';
import type { Express, Request, Response } from 'express';
import { safeErrorForLog } from './safe-error.js';

const logger = createLogger('unhandled-error');

/** Express's `app.handle`: the callback is the final handler when the app is not mounted. */
type AppHandle = (req: Request, res: Response, callback?: (err?: unknown) => void) => void;

/**
 * The status of a client error a body parser (any `http-errors` producer)
 * raised: a 4xx flagged `expose`. Anything else — a downstream HTTP client's
 * error that merely carries the UPSTREAM's status, say — is a server fault.
 */
function exposedClientStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { status?: unknown; statusCode?: unknown; expose?: unknown };
  if (e.expose !== true) return undefined;
  const status = typeof e.status === 'number' ? e.status : e.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

/** A fixed message per client error: the parser's own text can quote the body back. */
function clientErrorMessage(status: number): { message: string; code: ErrorCode } {
  if (status === 413) return { message: 'Request body too large', code: ErrorCode.PAYLOAD_TOO_LARGE };
  if (status === 415) return { message: 'Unsupported request body encoding', code: ErrorCode.VALIDATION_ERROR };
  return { message: 'Malformed request', code: ErrorCode.VALIDATION_ERROR };
}

/**
 * Answer what reached the end of the app's middleware stack: an error nothing
 * caught (an async handler outside `withRoute` that rejected, a body the parser
 * refused), or a path nothing matched.
 */
function answerUnhandled(err: unknown, req: Request, res: Response): void {
  if (res.headersSent) {
    if (err !== undefined && err !== null) {
      logger.error('Unhandled request error after response started', {
        requestId: req.requestId, method: req.method, path: req.originalUrl.split('?')[0], error: safeErrorForLog(err),
      });
    }
    // A response cut off mid-body can only be ended by dropping the connection.
    if (!res.writableEnded) req.socket?.destroy();
    return;
  }
  // Let any unread body drain so the answer is not lost to a connection reset.
  req.resume();

  if (err === undefined || err === null) {
    sendError(res, 404, 'Not found', ErrorCode.NOT_FOUND);
    return;
  }
  if (err instanceof AppError) {
    const status = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (err.details === undefined) sendError(res, status, err.message, err.code);
    else sendError(res, status, err.message, err.code, err.details);
    return;
  }
  const clientStatus = exposedClientStatus(err);
  if (clientStatus !== undefined) {
    const { message, code } = clientErrorMessage(clientStatus);
    sendError(res, clientStatus, message, code);
    return;
  }
  logger.error('Unhandled request error', {
    requestId: req.requestId, method: req.method, path: req.originalUrl.split('?')[0], error: safeErrorForLog(err),
  });
  sendInternalError(res, 'Internal server error', { requestId: req.requestId });
}

/**
 * Replace Express's final handler on a top-level app with {@link answerUnhandled}.
 *
 * Express's own renders an uncaught error as an HTML page, and under every
 * NODE_ENV but `production` that page is the error's stack trace and message —
 * a drizzle query error's SQL and bound parameters included. This answers the
 * standard JSON error envelope instead (a generic 500, a fixed-text 4xx for a
 * parser refusal, an `AppError`'s own status) and logs the sanitized error.
 *
 * Installed on the app itself rather than as a trailing `app.use(err, …)`
 * middleware, which would have to be registered after every route the service
 * mounts later. A mounted sub-app is unaffected: Express hands it the parent's
 * `next`, so its errors still reach the parent.
 */
export function installTerminalHandler(app: Express): void {
  const target = app as unknown as { handle: AppHandle };
  const handle = target.handle.bind(app);
  target.handle = (req, res, callback) => handle(req, res, callback ?? ((err) => answerUnhandled(err, req, res)));
}
