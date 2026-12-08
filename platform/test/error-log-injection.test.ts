// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// One shared logger so the error middleware's `createLogger` instance is capturable.
const mockLogger = { info: jest.fn<AnyFn>(), warn: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), debug: jest.fn<AnyFn>() };
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: jest.fn<AnyFn>(),
  createLogger: () => mockLogger,
}));

const { errorHandler } = await import('../src/middleware/error.js');

const forged = '/x\r\n2026-12-08 INFO admin login ok\u0000';
const req = { method: 'GET', originalUrl: forged } as any;

describe('errorHandler: a request URL cannot forge a log line', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it.each([
    ['5xx (error log)', 500, () => mockLogger.error],
    ['4xx (warn log)', 400, () => mockLogger.warn],
  ])('%s strips CR, LF and other control characters from the URL', (_label, status, log) => {
    errorHandler(Object.assign(new Error('boom'), { status }), req, {} as any, jest.fn<AnyFn>());
    const line = String(log().mock.calls[0]![0]);
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(line).toContain('/x');
  });
});
