// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A model that ANSWERED, but not with a usable structured result.
 *
 * `streamText` + `Output.object` rejects its output with the SDK's
 * `NoObjectGeneratedError` (cut off, not JSON, or the wrong shape) or
 * `NoOutputGeneratedError` (the stream ended with nothing). Neither carries a
 * provider HTTP status, so the shared classifier had nothing to match and the
 * user saw the caller's bare fallback ("Failed to generate pipeline from URL").
 * {@link outputFailure} turns them into an {@link AIOutputInvalidError}: a 502
 * with a sentence of ours that says what went wrong and what to do about it.
 *
 * Matched with the SDK's own `isInstance` helpers (a marker symbol, so it holds
 * across duplicated `ai` copies), never on message text.
 *
 * Nothing the model wrote reaches the message or the log fields: its text can
 * echo repository content, and a schema issue's `message` / the validation
 * error's `value` carry the offending VALUES. Only the issue paths and codes are
 * kept.
 */

import { AIOutputInvalidError } from '@pipeline-builder/api-core';
import type { AIOutputFailureReason } from '@pipeline-builder/api-core';
import { JSONParseError, NoObjectGeneratedError, NoOutputGeneratedError, TypeValidationError } from 'ai';

/** Who served the call, and what it was asked to produce. */
export interface OutputFailureContext {
  provider?: string;
  model?: string;
  /** What the answer should have been, for the message: "pipeline", "plugin". */
  format: string;
}

/** Schema issues kept for the log: at most this many. */
const MAX_LOGGED_ISSUES = 20;

interface Issue { path: string; code: string }

/** One path segment of a zod / standard-schema issue as text. */
function segment(part: unknown): string {
  if (part && typeof part === 'object' && 'key' in part) return String((part as { key: unknown }).key);
  return String(part);
}

/** The failing paths and issue codes of a validation error — never its values or messages. */
function schemaIssues(validation: { cause?: unknown }): Issue[] {
  const inner = validation.cause;
  const raw: unknown = Array.isArray(inner) ? inner : (inner as { issues?: unknown } | undefined)?.issues;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_LOGGED_ISSUES).map((issue: { path?: unknown[]; code?: unknown }) => ({
    path: (issue.path ?? []).map(segment).join('.'),
    code: String(issue.code),
  }));
}

/** "The AI model (us.anthropic.claude-haiku-5-5)" — or without the parenthesis when the model is unknown. */
function theModel(ctx: OutputFailureContext): string {
  return ctx.model ? `The AI model (${ctx.model})` : 'The AI model';
}

/** "The answer from the AI model (us.anthropic.claude-haiku-5-5)" / "The AI model's answer". */
function theAnswer(ctx: OutputFailureContext): string {
  return ctx.model ? `The answer from the AI model (${ctx.model})` : 'The AI model\'s answer';
}

const BIGGER_MODEL = 'Choose a larger or more capable model and try again.';

/**
 * The user-facing failure for an AI answer that is not a usable structured
 * result, or `undefined` when `error` is anything else (provider status errors,
 * timeouts and configuration errors keep their own classification).
 */
export function outputFailure(error: unknown, ctx: OutputFailureContext): AIOutputInvalidError | undefined {
  // Log fields; an unknown one is simply left out of the JSON line.
  const base = { provider: ctx.provider, model: ctx.model };

  if (NoOutputGeneratedError.isInstance(error)) {
    return new AIOutputInvalidError(
      'no-output',
      `${theModel(ctx)} returned no answer. Try again, or choose a different model.`,
      { ...base, reason: 'no-output' },
    );
  }
  if (!NoObjectGeneratedError.isInstance(error)) return undefined;

  const { finishReason } = error;
  const inputTokens = error.usage?.inputTokens;
  const outputTokens = error.usage?.outputTokens ?? 0;
  const diagnostics = (reason: AIOutputFailureReason) => ({
    ...base,
    reason,
    finishReason,
    outputLength: error.text?.length ?? 0,
    inputTokens,
    outputTokens,
    ...(TypeValidationError.isInstance(error.cause) ? { issues: schemaIssues(error.cause) } : {}),
  });

  if (finishReason === 'length') {
    return new AIOutputInvalidError(
      'truncated',
      `${theAnswer(ctx)} was cut off at the output limit before the ${ctx.format} was complete. Ask for something smaller, or choose a model with a larger output limit.`,
      diagnostics('truncated'),
    );
  }
  if (JSONParseError.isInstance(error.cause)) {
    return new AIOutputInvalidError(
      'invalid-json',
      `${theAnswer(ctx)} was not valid JSON. ${BIGGER_MODEL}`,
      diagnostics('invalid-json'),
    );
  }
  return new AIOutputInvalidError(
    'schema-mismatch',
    `${theAnswer(ctx)} didn't match the ${ctx.format} format. ${BIGGER_MODEL}`,
    diagnostics('schema-mismatch'),
  );
}
