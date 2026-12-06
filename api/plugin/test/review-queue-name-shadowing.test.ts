// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The name-shadowing gate fails OPEN when the policy can't be evaluated (an
 * infrastructure failure must not refuse an upload) — but not SILENTLY: a
 * 'deny' policy bypassed by an outage has to leave a trace.
 */

import { jest, describe, it, expect } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const warn = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  createLogger: () => ({ warn, info: jest.fn(), debug: jest.fn(), error: jest.fn() }),
  recordAudit: jest.fn(),
  sendError: jest.fn(),
}));
jest.unstable_mockModule('../src/services/ecosystem/context.js', () => ({ callerFromRequest: () => ({ orgId: 'org-1' }) }));
jest.unstable_mockModule('../src/services/ecosystem/installs.js', () => ({
  shadowingDecision: jest.fn<AnyFn>().mockRejectedValue(new Error('listing store down')),
}));

const { enforceNameShadowingPolicy } = await import('../src/helpers/name-shadowing-gate.js');

describe('enforceNameShadowingPolicy when the policy is unreadable', () => {
  it('proceeds (shadows undefined) and logs why', async () => {
    const out = await enforceNameShadowingPolicy({} as any, {} as any, { orgId: 'org-1', name: 'p', version: '1.0.0' });
    expect(out).toEqual({ refused: false, shadows: undefined });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/shadowing/i), expect.objectContaining({ error: 'listing store down' }));
  });
});
