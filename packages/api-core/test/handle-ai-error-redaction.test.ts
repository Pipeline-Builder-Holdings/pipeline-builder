// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `handleAIError` never echoes a raw error message to the client. An error that
 * is not one of OUR AppErrors and carries no provider status (a provider SDK
 * that throws a plain Error, a stream failure) is matched only to pick its
 * CLASS — configuration, unavailable model, anything else — and is answered with
 * that class's fixed sentence. The raw text goes to the server log instead.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { Response } from 'express';

const warn = jest.fn();
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  createLogger: () => ({ info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() }),
}));

const { handleAIError } = await import('../src/helpers/sse-helpers.js');

function mockRes(headersSent = false) {
  const r: Record<string, unknown> = { headersSent, statusCode: 0, body: undefined, written: [] as string[] };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.write = jest.fn((chunk: string) => { (r.written as string[]).push(chunk); return true; });
  r.end = jest.fn(() => r);
  r.setHeader = jest.fn(() => r);
  return r as unknown as Response & { statusCode: number; body: { message?: string; code?: string }; written: string[] };
}

// Built at runtime so no secret scanner mistakes the fixture for a real key.
const KEY = 'sk-' + 'x'.repeat(20);
const KEY_LIKE = `Incorrect API key provided: ${KEY}. You can find your API key at https://example.invalid/keys.`;

beforeEach(() => { warn.mockClear(); });

describe('handleAIError — no raw message reaches the client', () => {
  it.each([
    ['an Error', () => new Error(KEY_LIKE)],
    ['a string', () => KEY_LIKE],
  ])('a key-like message with no provider status (%s): fixed configuration sentence, raw text only in the log', (_kind, make) => {
    const res = mockRes();
    handleAIError(res, make(), 'The assistant failed to respond');
    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(JSON.stringify(res.body)).not.toContain('Incorrect API key provided');
    expect(JSON.stringify(warn.mock.calls)).toContain(KEY);
  });

  it('the SSE error frame carries the same fixed sentence, never the key', () => {
    const res = mockRes(true);
    handleAIError(res, new Error(KEY_LIKE), 'fallback');
    const frame = res.written.join('');
    expect(frame).toContain('"type":"error"');
    expect(frame).toContain('"status":500');
    expect(frame).not.toContain(KEY);
    expect(res.end).toHaveBeenCalled();
  });

  it('an unavailable-model message keeps its 400 class but not its text', () => {
    const res = mockRes();
    handleAIError(res, new Error(`Model "m" is not available for provider "p" (key ${KEY})`), 'fallback');
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(JSON.stringify(warn.mock.calls)).toContain(KEY);
  });

  it('anything else gets the caller fallback, and the raw message is logged', () => {
    const res = mockRes();
    handleAIError(res, new Error(`upstream said ${KEY}`), 'The assistant failed to respond');
    expect(res.body.message).toBe('The assistant failed to respond');
    expect(JSON.stringify(warn.mock.calls)).toContain(KEY);
  });
});
