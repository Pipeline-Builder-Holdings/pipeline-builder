// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `requireInteractiveSession` — only a person's own session may mint or destroy
 * sign-in credential material (passkeys, TOTP, recovery codes) or approve a
 * device sign-in.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  isServicePrincipal: (req: any) => req.user?.principalType === 'service',
  isServiceAccountPrincipal: (req: any) => req.user?.principalType === 'service_account',
  sendError: (res: any, status: number, msg: string, code?: string) =>
    res.status(status).json({ success: false, message: msg, code }),
  ErrorCode: { SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE' },
}));

/* eslint-disable @typescript-eslint/no-explicit-any */
const findSlot = jest.fn<(userId: string, sessionId: string) => Promise<any>>();
jest.unstable_mockModule('../src/services/session/session-store.js', () => ({ findSlot }));

const { requireInteractiveSession } = await import('../src/middleware/require-interactive-session.js');

async function run(user: Record<string, unknown> | undefined) {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  const next = jest.fn();
  await requireInteractiveSession({ user } as any, res, next);
  return { res, next };
}

const SESSION = { sub: 'u1', sid: 's1', principalType: 'user', token_use: 'access' };

describe('requireInteractiveSession', () => {
  beforeEach(() => {
    findSlot.mockReset();
    findSlot.mockResolvedValue({ id: 's1', kind: 'interactive' });
  });

  it('admits a person\'s own session', async () => {
    expect((await run(SESSION)).next).toHaveBeenCalled();
    expect(findSlot).toHaveBeenCalledWith('u1', 's1');
  });

  it.each([
    ['no session slot', { ...SESSION, sid: undefined }],
    ['a scoped machine credential', { ...SESSION, scope: 'reporting:ingest' }],
    ['a permission-restricted credential', { ...SESSION, permissionsRestricted: true, permissions: ['pipelines:read'] }],
    ['an impersonation session', { ...SESSION, impersonatorId: 'op-1' }],
    ['an exchanged access key', { ...SESSION, token_use: 'api_key' }],
    ['a service principal', { ...SESSION, principalType: 'service' }],
  ])('refuses %s', async (_label, user) => {
    const { res, next } = await run(user);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INTERACTIVE_SESSION_REQUIRED' }));
    expect(next).not.toHaveBeenCalled();
  });

  // An UNSCOPED machine credential (generate-token) carries a `sid` and no
  // scope or subset, so its claims read exactly like a device's. Only its slot
  // says what it is — and a stored, fixed-lifetime credential must not be able
  // to enrol a passkey, rotate recovery codes or switch TOTP off.
  it('refuses an unscoped machine credential (its slot is a machine slot)', async () => {
    findSlot.mockResolvedValue({ id: 's1', kind: 'machine' });
    const { res, next } = await run(SESSION);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INTERACTIVE_SESSION_REQUIRED' }));
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses a session whose slot no longer exists', async () => {
    findSlot.mockResolvedValue(undefined);
    const { res, next } = await run(SESSION);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('answers 503 (not a pass) when the slot cannot be read', async () => {
    findSlot.mockRejectedValue(new Error('mongo down'));
    const { res, next } = await run(SESSION);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated request', async () => {
    expect((await run(undefined)).next).not.toHaveBeenCalled();
  });
});
