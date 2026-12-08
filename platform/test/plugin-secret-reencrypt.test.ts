// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `reencryptPluginSecrets` — platform's call to PLUGIN_INTERNAL.reencryptSecrets
 * (the plugin half of a SECRET_ENCRYPTION_KEY rotation). Every failure
 * (unreachable, non-2xx, a bad reply, values left unreadable) comes back as
 * `ok: false` with a reason; nothing is swallowed.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { mockConfig } from './helpers/config-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockPost = jest.fn<AnyFn>();
const mockClientOpts = jest.fn<AnyFn>();
const mockAuth = jest.fn<AnyFn>(() => 'Bearer svc');

jest.unstable_mockModule('@pipeline-builder/api-core', async () => {
  const real = await import('@pipeline-builder/api-core/lib/contracts/call.js');
  const { PLUGIN_INTERNAL } = await import('@pipeline-builder/api-core/lib/contracts/plugin.js');
  return apiCoreMock({
    PLUGIN_INTERNAL,
    callInternal: real.callInternal,
    SYSTEM_ORG_ID: 'system',
    createSafeClient: (opts: unknown) => { mockClientOpts(opts); return { post: mockPost }; },
    getServiceAuthHeader: (...a: unknown[]) => mockAuth(...a),
  });
});
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ plugin: { serviceHost: 'plugin', servicePort: 3000, secretReencryptTimeoutMs: 90_000 } }));

const { reencryptPluginSecrets } = await import('../src/services/plugin-secret-reencrypt.js');

const reply = (statusCode: number, data: unknown) => ({ statusCode, headers: {}, body: { success: statusCode < 300, data } });

beforeEach(() => {
  jest.clearAllMocks();
});

describe('reencryptPluginSecrets', () => {
  it('sends an empty body with a system-org platform token and returns the counts', async () => {
    mockPost.mockResolvedValue(reply(200, { scanned: 3, reencrypted: 3, failures: [] }));
    const result = await reencryptPluginSecrets();
    expect(result).toEqual({ ok: true, counts: { scanned: 3, reencrypted: 3, failures: [] } });
    expect(mockPost).toHaveBeenCalledWith('/internal/plugins/secrets/reencrypt', {}, expect.anything());
    expect(mockAuth).toHaveBeenCalledWith(expect.objectContaining({ serviceName: 'platform', orgId: 'system' }));
    expect(mockClientOpts).toHaveBeenCalledWith(expect.objectContaining({ host: 'plugin', port: 3000, timeout: 90_000 }));
  });

  it('reports values left unreadable as a failure, with the counts', async () => {
    const failures = [{ table: 'plugin_submissions', rowId: 'r-1', column: 'email_enc', error: 'decrypt failed' }];
    mockPost.mockResolvedValue(reply(200, { scanned: 2, reencrypted: 1, failures }));
    const result = await reencryptPluginSecrets();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/plugin_submissions\/r-1\/email_enc/);
    expect(result.counts?.failures).toEqual(failures);
  });

  it('reports an unreachable plugin service, a non-2xx and an unreadable reply', async () => {
    mockPost.mockResolvedValueOnce(null);
    expect(await reencryptPluginSecrets()).toEqual({ ok: false, error: expect.stringMatching(/unreachable/) });
    mockPost.mockResolvedValueOnce(reply(500, undefined));
    expect(await reencryptPluginSecrets()).toEqual({ ok: false, error: expect.stringMatching(/HTTP 500/) });
    mockPost.mockResolvedValueOnce(reply(200, { nope: true }));
    expect(await reencryptPluginSecrets()).toEqual({ ok: false, error: expect.stringMatching(/unreadable plugin response/) });
    mockPost.mockRejectedValueOnce(new Error('boom'));
    expect(await reencryptPluginSecrets()).toEqual({ ok: false, error: expect.stringMatching(/boom/) });
  });
});
