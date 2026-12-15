// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `handleAIError` — how an AI generation failure reaches the user.
 *
 * (Raw-message redaction for errors that are not ours is covered in
 * handle-ai-error-redaction.test.ts.)
 *
 * The configuration branch used to replace the thrown message with a fixed
 * string: "AI generation is not configured for the requested provider". That was
 * both unhelpful and, in the commonest case, wrong — when the Ask panel sends no
 * provider at all, nothing was "requested", so the text sent operators looking
 * for a provider bug instead of at the missing configuration the service had
 * already named precisely.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { Response } from 'express';
import {
  AIConfigurationError, AIDisabledError, AIOutputInvalidError, AIProviderRequiredError, AskDisabledError, AskScheduledOffError, PlatformModelScheduledOffError,
} from '../src/errors/app-errors.js';
import { aiErrorCode, handleAIError } from '../src/helpers/sse-helpers.js';
import { ErrorCode } from '../src/types/error-codes.js';

function mockRes(headersSent = false) {
  const r: Record<string, unknown> = { headersSent, statusCode: 0, body: undefined, written: [] as string[] };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.write = jest.fn((chunk: string) => { (r.written as string[]).push(chunk); return true; });
  r.end = jest.fn(() => r);
  r.headers = {} as Record<string, string>;
  r.setHeader = jest.fn((k: string, v: string) => { (r.headers as Record<string, string>)[k] = v; return r; });
  return r as unknown as Response & { statusCode: number; body: { message?: string; code?: string; details?: unknown }; written: string[]; headers: Record<string, string> };
}

describe('handleAIError — configuration failures', () => {
  it('surfaces WHICH configuration is missing when the registry names it (an AIConfigurationError is ours)', () => {
    const res = mockRes();
    handleAIError(
      res,
      new AIConfigurationError('The platform model is enabled but not configured (AWS_REGION and AI_BEDROCK_PROFILES). An operator must fix it.', 500, ErrorCode.INTERNAL_ERROR),
      'The assistant failed to respond',
      undefined,
    );

    // The env var names are the actionable part — and they are KEYS, never values.
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toContain('AI_BEDROCK_PROFILES');
    expect(res.body.message).not.toContain('for the requested provider');
  });

  it('answers a configuration-shaped message that is NOT ours with a fixed sentence, not its text', () => {
    const res = mockRes();
    handleAIError(res, 'AI provider "anthropic" is not configured. Set the corresponding API key environment variable.', 'fallback', undefined);
    expect(res.statusCode).toBe(500);
    expect(res.body.message).toMatch(/^AI is not configured correctly/);
    expect(res.body.message).not.toContain('anthropic');
  });

  it('still uses the caller fallback for an unrelated failure', () => {
    const res = mockRes();
    handleAIError(res, 'socket hang up', 'The assistant failed to respond', undefined);
    expect(res.body.message).toBe('The assistant failed to respond');
  });

  it('maps an unavailable model to a 400 rather than a 500', () => {
    const res = mockRes();
    handleAIError(res, 'model "x" is not available for provider "y"', 'fallback', undefined);
    expect(res.statusCode).toBe(400);
  });

  it('writes an SSE error event once the stream has started', () => {
    // Mid-stream there is no status code left to set — the turn has begun.
    const res = mockRes(true);
    handleAIError(res, 'AI is not configured: …', 'fallback', undefined);
    expect(res.written.join('')).toContain('"type":"error"');
    expect(res.end).toHaveBeenCalled();
  });
});

/** An ai-sdk `APICallError`, as far as the classifier reads it (duck-typed). */
function providerError(statusCode: number, body: string, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`Provider said: ${body}`), { statusCode, responseHeaders: headers, responseBody: body });
}

describe('handleAIError — provider failures map on STATUS, with a sanitized message', () => {
  const LEAK = 'org_id=acct-123456 request_id=req_abc prompt="the user secret text"';

  it('429 → 429 with the provider\'s Retry-After, never the provider text', () => {
    const res = mockRes();
    handleAIError(res, providerError(429, LEAK, { 'retry-after': '17' }), 'fallback', undefined);
    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('17');
    expect(res.body.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(JSON.stringify(res.body)).not.toContain('acct-123456');
    expect(res.body.details).toBeUndefined();
  });

  it('529 (overloaded) and 5xx → 503', () => {
    for (const status of [529, 500, 502, 503]) {
      const res = mockRes();
      handleAIError(res, providerError(status, LEAK), 'fallback', undefined);
      expect(res.statusCode).toBe(503);
      expect(JSON.stringify(res.body)).not.toContain('req_abc');
    }
  });

  it('a provider 401 is NOT mistaken for a configuration message, though its text says "API key"', () => {
    const res = mockRes();
    handleAIError(res, providerError(401, 'invalid x-api-key: sk-ant-REDACTME'), 'fallback', undefined);
    expect(res.statusCode).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain('sk-ant');
  });

  it('a 401/403 on the PLATFORM model names the operator\'s grant, never the tenant\'s key', () => {
    for (const status of [401, 403]) {
      const res = mockRes();
      handleAIError(res, providerError(status, LEAK), 'fallback', 'platform');
      expect(res.statusCode).toBe(502);
      expect(res.body.message).toBe('The platform model\'s access is not configured; an operator must check its Bedrock grant.');
    }
  });

  it('a 401/403 on an org or request key keeps "check your key"', () => {
    for (const keySource of ['org', 'request', undefined] as const) {
      const res = mockRes();
      handleAIError(res, providerError(403, LEAK), 'fallback', keySource);
      expect(res.body.message).toMatch(/rejected the API key/);
    }
  });

  it('a timeout signal → 504', () => {
    const res = mockRes();
    handleAIError(res, Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'fallback', undefined);
    expect(res.statusCode).toBe(504);
  });

  it('the SSE error frame carries the sanitized message, never the raw provider text', () => {
    const res = mockRes(true);
    handleAIError(res, providerError(529, LEAK, { 'retry-after': '3' }), 'fallback', undefined);
    const frame = res.written.join('');
    expect(frame).toContain('"type":"error"');
    expect(frame).toContain('"status":503');
    expect(frame).toContain('"retryAfterSeconds":3');
    expect(frame).not.toContain('acct-123456');
    expect(res.end).toHaveBeenCalled();
  });

  it('a provider 4xx names the STATUS but never the body (a tools-rejection must be diagnosable)', () => {
    // A provider that refuses the `tools` the Ask agent always sends answers
    // 400. The status is the only safe part of that refusal: the body carries
    // org ids, request ids and the prompt.
    const res = mockRes();
    handleAIError(res, providerError(400, LEAK), 'The assistant failed to respond', undefined);
    expect(res.statusCode).toBe(502);
    expect(res.body.message).toContain('HTTP 400');
    expect(res.body.message).toContain('The assistant failed to respond');
    expect(res.body.message).not.toContain('acct-123456');
    expect(res.body.message).not.toContain('the user secret text');
  });

  it('an unrelated Error gets the fallback with NO details (the raw message stays in the log)', () => {
    const res = mockRes();
    handleAIError(res, new Error('stack-ish internal text'), 'The assistant failed to respond', undefined);
    expect(res.body.message).toBe('The assistant failed to respond');
    expect(res.body.details).toBeUndefined();
  });

  it('AppErrors keep their own status and message (AI switched off, org key unloadable)', () => {
    const off = mockRes();
    handleAIError(off, new AIDisabledError(), 'fallback', undefined);
    expect(off.statusCode).toBe(403);
    expect(off.body.code).toBe('AI_DISABLED');
    const key = mockRes();
    handleAIError(key, new AIConfigurationError('The organization\'s anthropic API key could not be loaded'), 'fallback', undefined);
    expect(key.statusCode).toBe(503);
    expect(key.body.message).toContain('could not be loaded');
  });
});

describe('handleAIError — an answer that is not a usable structured result', () => {
  const error = () => new AIOutputInvalidError(
    'schema-mismatch',
    "The answer from the AI model (us.anthropic.claude-haiku-5-5) didn't match the pipeline format. Choose a larger or more capable model and try again.",
    { model: 'us.anthropic.claude-haiku-5-5', issues: [{ path: 'synth.source', code: 'invalid_union' }] },
  );

  it('answers 502 AI_OUTPUT_INVALID with its own message, never the caller fallback', () => {
    const res = mockRes();
    handleAIError(res, error(), 'Failed to generate pipeline from URL', undefined);
    expect(res.statusCode).toBe(502);
    expect(res.body.code).toBe('AI_OUTPUT_INVALID');
    expect(res.body.message).toMatch(/didn't match the pipeline format/);
    // Log-only diagnostics never reach the client.
    expect(JSON.stringify(res.body)).not.toContain('synth.source');
  });

  it('carries the same code and message on the SSE error event', () => {
    const res = mockRes(true);
    handleAIError(res, error(), 'Failed to stream pipeline configuration', undefined);
    const frame = res.written.join('');
    expect(frame).toContain('"code":"AI_OUTPUT_INVALID"');
    expect(frame).toContain('"status":502');
    expect(frame).toContain("didn't match the pipeline format");
    expect(frame).not.toContain('synth.source');
  });
});

describe('handleAIError — the Platform model\'s availability', () => {
  it('AI_PROVIDER_REQUIRED (409) carries resumesAt in its details, over HTTP and SSE', () => {
    const err = new AIProviderRequiredError('The platform model is off right now (back at 07:45 EST) — choose an AI provider and key.', { resumesAt: '2026-12-15T12:45:00.000Z' });
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe(ErrorCode.AI_PROVIDER_REQUIRED);
    const res = mockRes();
    handleAIError(res, err, 'fallback', undefined);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('AI_PROVIDER_REQUIRED');
    expect(res.body.details).toEqual({ resumesAt: '2026-12-15T12:45:00.000Z' });

    const sse = mockRes(true);
    handleAIError(sse, err, 'fallback', undefined);
    expect(sse.written.join('')).toContain('"details":{"resumesAt":"2026-12-15T12:45:00.000Z"}');
  });

  it('PLATFORM_MODEL_SCHEDULED_OFF is a 503 with its own code and resumesAt', () => {
    const err = new PlatformModelScheduledOffError('The platform model runs 07:45-17:00 EST and is off right now; back at 07:45', '2026-12-15T12:45:00.000Z');
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe(ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF);
    expect(err.details).toEqual({ resumesAt: '2026-12-15T12:45:00.000Z' });
    const res = mockRes();
    handleAIError(res, err, 'fallback', 'platform');
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('PLATFORM_MODEL_SCHEDULED_OFF');
  });

  it('ASK_SCHEDULED_OFF is a 503 with its own code and resumesAt, whoever\'s key it is', () => {
    const err = new AskScheduledOffError('Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00', '2026-12-16T13:00:00.000Z');
    expect(err.name).toBe('AskScheduledOffError');
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe(ErrorCode.ASK_SCHEDULED_OFF);
    expect(err.details).toEqual({ resumesAt: '2026-12-16T13:00:00.000Z' });
    for (const keySource of ['platform', 'org', 'request', undefined] as const) {
      const res = mockRes();
      handleAIError(res, err, 'fallback', keySource);
      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('ASK_SCHEDULED_OFF');
      expect(res.body.message).toBe(err.message);
      expect(res.body.details).toEqual({ resumesAt: '2026-12-16T13:00:00.000Z' });
    }
  });
});

describe('ASK_DISABLED — the deployment turned Ask off', () => {
  it('is a 503 with its own code and a sentence naming the help topics, whoever\'s key it is', () => {
    const err = new AskDisabledError();
    expect(err.name).toBe('AskDisabledError');
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe(ErrorCode.ASK_DISABLED);
    const res = mockRes();
    handleAIError(res, err, 'fallback', undefined);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ASK_DISABLED');
    expect(res.body.message).toMatch(/help topics/);
  });
});

describe('aiErrorCode — the bounded code a failed AI call is metered and audited under', () => {
  it('is the code handleAIError would answer with (ours, a provider status, or the fallback), and TIMEOUT for a timeout', () => {
    expect(aiErrorCode(new AIOutputInvalidError('truncated', 'bad'))).toBe('AI_OUTPUT_INVALID');
    expect(aiErrorCode(Object.assign(new Error('slow down'), { statusCode: 429 }))).toBe('RATE_LIMIT_EXCEEDED');
    expect(aiErrorCode(Object.assign(new Error('boom'), { statusCode: 500 }))).toBe('SERVICE_UNAVAILABLE');
    // A timeout shares the wire code of a provider 5xx; its label tells them apart.
    expect(aiErrorCode(Object.assign(new Error('t'), { name: 'TimeoutError' }))).toBe('TIMEOUT');
    expect(aiErrorCode(new AskDisabledError())).toBe('ASK_DISABLED');
    expect(aiErrorCode(new Error('anything else'))).toBe('INTERNAL_ERROR');
  });

  it('unwraps the SDK\'s RetryError to the provider\'s last answer', () => {
    const last = Object.assign(new Error('throttled'), { statusCode: 429 });
    expect(aiErrorCode(Object.assign(new Error('retries'), { name: 'AI_RetryError', lastError: last }))).toBe('RATE_LIMIT_EXCEEDED');
  });
});
