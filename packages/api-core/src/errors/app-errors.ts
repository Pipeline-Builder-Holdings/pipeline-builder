// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { DENIALS } from '../types/denials.js';
import { ErrorCode, getStatusForErrorCode } from '../types/error-codes.js';
import type { Permission } from '../types/permissions.js';

/**
 * Base application error with HTTP status code and error code.
 * Extend this for domain-specific error types.
 */
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    message: string,
    /** Structured context sent with the error response (e.g. the failing gates). */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** 404 — Resource not found. */
export class NotFoundError extends AppError {
  constructor(message: string) {
    super(getStatusForErrorCode(ErrorCode.NOT_FOUND), ErrorCode.NOT_FOUND, message);
    this.name = 'NotFoundError';
  }
}

/** 403 — Insufficient permissions. */
export class ForbiddenError extends AppError {
  constructor(message: string) {
    super(getStatusForErrorCode(ErrorCode.INSUFFICIENT_PERMISSIONS), ErrorCode.INSUFFICIENT_PERMISSIONS, message);
    this.name = 'ForbiddenError';
  }
}

/**
 * 403 — the caller lacks a PERMISSION, named in api-core's DENIALS shape: the
 * message ends in the standard sentence (`why` first, when given) so a pasted
 * copy still names it, and `details` name it structurally. Use for every
 * refusal some permission would grant; a refusal no permission grants gets its
 * own code instead.
 */
export class PermissionDeniedError extends AppError {
  constructor(missing: readonly Permission[], why?: string, mode: 'or' | 'and' = 'or') {
    super(
      getStatusForErrorCode(ErrorCode.INSUFFICIENT_PERMISSIONS),
      ErrorCode.INSUFFICIENT_PERMISSIONS,
      why ? DENIALS.permission.because(why, missing, mode) : DENIALS.permission.message(missing, mode),
      DENIALS.permission.details(missing),
    );
    this.name = 'PermissionDeniedError';
  }
}

/** 400 — Validation / bad request. */
export class ValidationError extends AppError {
  constructor(message: string) {
    super(getStatusForErrorCode(ErrorCode.VALIDATION_ERROR), ErrorCode.VALIDATION_ERROR, message);
    this.name = 'ValidationError';
  }
}

/** 409 — Conflict / duplicate. `code` narrows the conflict for clients
 *  (e.g. `PLUGIN_VERSION_FROZEN`); it must be a 409-mapped code. `details`
 *  carries what the client needs to resolve it — for a taken pipeline slot,
 *  the NORMALIZED names that collided and the id to PUT instead. */
export class ConflictError extends AppError {
  constructor(message: string, code: ErrorCode = ErrorCode.CONFLICT, details?: Record<string, unknown>) {
    super(getStatusForErrorCode(ErrorCode.CONFLICT), code, message, details);
    this.name = 'ConflictError';
  }
}

/**
 * 412 — optimistic-concurrency conflict: the row exists but changed since the
 * caller read it. `details` carries the expected and current `updatedAt` so a
 * client can re-read and retry (or show a "modified by someone else" prompt).
 */
export class ConcurrencyConflictError extends AppError {
  constructor(
    message = 'The record was modified by someone else. Reload it and try again.',
    details?: { expectedUpdatedAt?: string; currentUpdatedAt?: string; [key: string]: unknown },
  ) {
    super(getStatusForErrorCode(ErrorCode.PRECONDITION_FAILED), ErrorCode.PRECONDITION_FAILED, message, details);
    this.name = 'ConcurrencyConflictError';
  }
}

/** 403 — the organization's administrators switched AI features off. */
export class AIDisabledError extends AppError {
  constructor(message = 'AI features are turned off for this organization. An organization administrator can turn them back on in Settings.') {
    super(getStatusForErrorCode(ErrorCode.AI_DISABLED), ErrorCode.AI_DISABLED, message);
    this.name = 'AIDisabledError';
  }
}

/**
 * An AI request could not be served AS ASKED — the org's own provider key could not
 * be loaded, a bring-your-own key named a Platform model provider, nothing is configured.
 * The message is written by us and names configuration, never a secret, so it is
 * safe to show; `handleAIError` surfaces it verbatim with this status. Thrown
 * INSTEAD of silently serving the request on the platform's key.
 */
export class AIConfigurationError extends AppError {
  constructor(message: string, statusCode = 503, code: ErrorCode = ErrorCode.SERVICE_UNAVAILABLE) {
    super(statusCode, code, message);
    this.name = 'AIConfigurationError';
  }
}

/**
 * 409 `AI_PROVIDER_REQUIRED` — a request named no provider while the Platform model
 * is unavailable (disabled, or outside its window). Nothing was reserved; the
 * caller must choose a provider and key. `details.resumesAt` (ISO) when the model
 * is merely scheduled off.
 */
export class AIProviderRequiredError extends AppError {
  constructor(message: string, details?: { resumesAt: string }) {
    super(getStatusForErrorCode(ErrorCode.AI_PROVIDER_REQUIRED), ErrorCode.AI_PROVIDER_REQUIRED, message, details);
    this.name = 'AIProviderRequiredError';
  }
}

/**
 * 503 `PLATFORM_MODEL_SCHEDULED_OFF` — a request named the Platform model outside
 * its schedule window. Thrown during model resolution, before any quota is
 * reserved. `details.resumesAt` (ISO) is when it is back.
 */
export class PlatformModelScheduledOffError extends AppError {
  constructor(message: string, resumesAt: string | null) {
    super(getStatusForErrorCode(ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF), ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF, message, resumesAt ? { resumesAt } : undefined);
    this.name = 'PlatformModelScheduledOffError';
  }
}

/**
 * 503 `ASK_SCHEDULED_OFF` — a question reached Ask outside its own schedule window
 * (`ASK_AGENT_SCHEDULE_*`) or the Platform model's, the only model Ask answers
 * with. Thrown before any quota is reserved. `details.resumesAt` (ISO) is when
 * Ask can answer again.
 */
export class AskScheduledOffError extends AppError {
  constructor(message: string, resumesAt: string | null) {
    super(getStatusForErrorCode(ErrorCode.ASK_SCHEDULED_OFF), ErrorCode.ASK_SCHEDULED_OFF, message, resumesAt ? { resumesAt } : undefined);
    this.name = 'AskScheduledOffError';
  }
}

/**
 * 503 `ASK_DISABLED` — Ask takes no question on this deployment: it was turned
 * off (`ASK_AGENT_ENABLED=false` on ask-agent), or there is no Platform model,
 * the only model Ask answers with. Nothing comes back by itself. Thrown before
 * any quota is reserved.
 */
export class AskDisabledError extends AppError {
  constructor(message = 'The assistant is turned off on this deployment. The help topics cover the same material.') {
    super(getStatusForErrorCode(ErrorCode.ASK_DISABLED), ErrorCode.ASK_DISABLED, message);
    this.name = 'AskDisabledError';
  }
}

/** Why an AI model's answer could not be used as a structured result. */
export type AIOutputFailureReason = 'truncated' | 'invalid-json' | 'schema-mismatch' | 'no-output';

/**
 * 502 — the AI model answered, but not with a usable structured result (cut off at
 * the output limit, not JSON, not the requested shape, nothing at all). The message
 * is ours and safe to show. `diagnostics` is for the service LOG only — provider, model, finish
 * reason, output length and, for a schema mismatch, the failing paths and issue
 * codes; it never holds the model's text, the prompt or any value (they can carry
 * repository content), and it is never sent to the client.
 */
export class AIOutputInvalidError extends AppError {
  readonly reason: AIOutputFailureReason;
  readonly diagnostics: Record<string, unknown>;

  constructor(reason: AIOutputFailureReason, message: string, diagnostics: Record<string, unknown> = {}) {
    super(getStatusForErrorCode(ErrorCode.AI_OUTPUT_INVALID), ErrorCode.AI_OUTPUT_INVALID, message, { reason });
    this.name = 'AIOutputInvalidError';
    this.reason = reason;
    this.diagnostics = diagnostics;
  }
}
