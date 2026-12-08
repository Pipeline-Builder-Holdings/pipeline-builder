// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /auth/password/reset-request` must answer the same way, in the same
 * time, whether or not the address names an account: the reset email goes out
 * AFTER the response, so a slow (or hung) mail provider can't turn response
 * time into an account-existence oracle.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockRequest = jest.fn<AnyFn>();
const mockSend = jest.fn<AnyFn>();
const mockCreateEvent = jest.fn<AnyFn>(async () => undefined);
const mockIncCounter = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: (res: any, status: number, msg: string, code?: string) => res.status(status).json({ success: false, message: msg, code }),
  sendSuccess: (res: any, status: number, data: unknown, message?: string) => res.status(status).json({ success: true, data, message }),
}));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ app: { frontendUrl: 'https://app.example' } }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => mockIncCounter(...a) }));
jest.unstable_mockModule('../src/services/index.js', () => ({ auditService: { createEvent: (...a: unknown[]) => mockCreateEvent(...a) } }));
jest.unstable_mockModule('../src/services/password-reset-service.js', () => ({
  PASSWORD_RESET_SSO_REQUIRED: 'PASSWORD_RESET_SSO_REQUIRED',
  PASSWORD_RESET_TOKEN_INVALID: 'PASSWORD_RESET_TOKEN_INVALID',
  PASSWORD_RESET_UNCHANGED: 'PASSWORD_RESET_UNCHANGED',
  requestPasswordReset: (...a: unknown[]) => mockRequest(...a),
  resetPassword: jest.fn(),
}));
jest.unstable_mockModule('../src/utils/email.js', () => ({ emailService: { send: (...a: unknown[]) => mockSend(...a) } }));
jest.unstable_mockModule('../src/utils/email-templates.js', () => ({
  passwordResetTemplate: (url: string) => ({ subject: 'Reset', html: url, text: url }),
}));
jest.unstable_mockModule('../src/utils/validation.js', () => ({
  validateBody: (_s: unknown, b: unknown) => b,
  passwordResetRequestSchema: {},
  passwordResetSchema: {},
}));

const { requestReset, RESET_REQUEST_MESSAGE } = await import('../src/controllers/password-reset.js');

function makeRes() {
  const res: any = {};
  res.status = jest.fn<AnyFn>().mockReturnValue(res);
  res.json = jest.fn<AnyFn>().mockReturnValue(res);
  return res;
}
const req = { body: { email: 'a@example.com' }, headers: {}, ip: '10.0.0.1' } as any;
const tick = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('POST /auth/password/reset-request', () => {
  it('answers BEFORE the reset email is sent (a hung provider adds no latency)', async () => {
    mockRequest.mockResolvedValue({ dispatched: true, userId: 'u1', email: 'a@example.com', rawToken: 'tok', ttlMinutes: 60 });
    let finishSend!: (ok: boolean) => void;
    mockSend.mockReturnValue(new Promise<boolean>((r) => { finishSend = r; }));
    const res = makeRes();

    await Promise.race([requestReset(req, res), tick()]);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: RESET_REQUEST_MESSAGE });
    await tick();
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@example.com', html: 'https://app.example/auth/reset-password?token=tok' }));
    expect(mockIncCounter).not.toHaveBeenCalled();

    // The send completes later and is still audited + counted.
    finishSend(true);
    await tick();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_password_reset_requests_total', { result: 'sent' });
    expect(mockCreateEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.password.reset.request', outcome: 'success' }));
  });

  it('a failed send is audited as a failure, never surfaced to the caller', async () => {
    mockRequest.mockResolvedValue({ dispatched: true, userId: 'u1', email: 'a@example.com', rawToken: 'tok', ttlMinutes: 60 });
    mockSend.mockRejectedValue(new Error('smtp down'));
    const res = makeRes();

    await requestReset(req, res);
    await tick();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_password_reset_requests_total', { result: 'email_failed' });
    expect(mockCreateEvent).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failure', details: { reason: 'email-failed' } }));
  });

  it('answers BEFORE the account lookup finishes (its work differs per outcome)', async () => {
    // Unknown address = one read; a real one = SSO lookup + token upsert. Doing
    // that work before answering made response time an account-existence oracle.
    let finishLookup!: (v: unknown) => void;
    mockRequest.mockReturnValue(new Promise((r) => { finishLookup = r; }));
    const res = makeRes();

    await Promise.race([requestReset(req, res), tick()]);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: RESET_REQUEST_MESSAGE });

    finishLookup({ dispatched: false, reason: 'unknown-email' });
    await tick();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_password_reset_requests_total', { result: 'unknown_email' });
  });

  it('a failed lookup after the answer is logged, never surfaced', async () => {
    mockRequest.mockRejectedValue(new Error('mongo down'));
    const res = makeRes();
    await requestReset(req, res);
    await tick();
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockIncCounter).toHaveBeenCalledWith('platform_password_reset_requests_total', { result: 'error' });
  });

  it('answers identically when nothing is dispatched', async () => {
    mockRequest.mockResolvedValue({ dispatched: false, reason: 'unknown-email' });
    const res = makeRes();

    await requestReset(req, res);
    await tick();

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: RESET_REQUEST_MESSAGE });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('platform_password_reset_requests_total', { result: 'unknown_email' });
  });
});
