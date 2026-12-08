// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// Mock dependencies
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: jest.fn<AnyFn>(),
}));

const { notFoundHandler, errorHandler } = await import('../src/middleware/error.js');

const { sendError } = await import('@pipeline-builder/api-core');

const mockSendError = sendError as jest.MockedFunction<typeof sendError>;

// Helpers
function mockReq(overrides: Partial<{ method: string; originalUrl: string }> = {}) {
  return {
    method: overrides.method || 'GET',
    originalUrl: overrides.originalUrl || '/unknown',
  } as any;
}

function mockRes() {
  return {} as any;
}

// Tests

describe('error middleware', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  describe('notFoundHandler', () => {
    it('should send 404 response', () => {
      const res = mockRes();
      notFoundHandler(mockReq(), res);

      expect(mockSendError).toHaveBeenCalledWith(
        res, 404,
        expect.stringContaining('not be found'),
        'NOT_FOUND',
      );
    });
  });

  describe('errorHandler', () => {
    it('should use error status when provided', () => {
      const err = Object.assign(new Error('Forbidden'), { status: 403 }) as Error & { status: number };
      const res = mockRes();

      errorHandler(err, mockReq(), res, jest.fn<AnyFn>());

      // 4xx now picks a status-specific ErrorCode via pickClientErrorCode
      // (403 → INSUFFICIENT_PERMISSIONS) rather than always INTERNAL_ERROR.
      expect(mockSendError).toHaveBeenCalledWith(res, 403, 'Forbidden', 'INSUFFICIENT_PERMISSIONS');
    });

    it('should default to 500 when no status', () => {
      const err = new Error('Unexpected') as Error & { status?: number };
      const res = mockRes();

      errorHandler(err, mockReq(), res, jest.fn<AnyFn>());

      // 5xx now substitutes a generic message to avoid leaking err.message
      // (could contain stack/secret fragments); status + INTERNAL_ERROR stay.
      expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    });

    it('answers a non-error status (2xx/3xx, out of range, non-numeric) as a generic 500 — never echoing the message', () => {
      // A thrown error carrying `status: 200` used to be sent as a 200 whose body
      // was the raw `err.message`: the 5xx scrub keyed on `status >= 500` only.
      for (const status of [200, 302, 99, 600, 'teapot', 404.5]) {
        jest.clearAllMocks();
        const err = Object.assign(new Error('internal detail /srv/secret'), { status }) as unknown as Error & { status?: number };
        const res = mockRes();
        errorHandler(err, mockReq(), res, jest.fn<AnyFn>());
        expect(mockSendError).toHaveBeenCalledWith(res, 500, 'Internal server error', 'INTERNAL_ERROR');
      }
    });

    it('honours `statusCode` (http-errors / body-parser) when `status` is absent', () => {
      const err = Object.assign(new Error('request entity too large'), { statusCode: 413 }) as Error & { status?: number };
      const res = mockRes();
      errorHandler(err, mockReq(), res, jest.fn<AnyFn>());
      expect(mockSendError).toHaveBeenCalledWith(res, 413, 'request entity too large', 'PAYLOAD_TOO_LARGE');
    });
  });
});
