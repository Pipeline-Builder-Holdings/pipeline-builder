// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org half of every AI call: the AI switch, configured providers and the org key,
 * read from platform's internal routes.
 *
 * The properties that matter: an unreachable platform is a FAILURE (never "enabled,
 * no org keys", which would bill the platform's key and ignore the switch), a key is
 * held only briefly, and no error message ever carries key material.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const mockGet = jest.fn<(path: string, opts?: unknown) => Promise<unknown>>();
jest.unstable_mockModule('../src/services/http-client.js', () => ({
  createSafeClient: () => ({ get: (path: string, opts?: unknown) => mockGet(path, opts) }),
}));
jest.unstable_mockModule('../src/middleware/service-tokens.js', () => ({
  getServiceAuthHeader: (o: { orgId: string }) => `Bearer svc-for-${o.orgId}`,
}));

const {
  fetchOrgAIAccess, fetchOrgAIKey, fetchOrgAISwitch, assertOrgAIEnabled, assertOrgAISwitchOn, requireOrgAIEnabled, resetOrgAICache, _orgAICacheSizesForTests,
  _setOrgAIVersionRedisForTests, orgAIVersionKey, publishOrgAIChange,
} = await import('../src/services/org-ai-client.js');

const ok = (data: unknown) => ({ statusCode: 200, body: { success: true, data } });

beforeEach(() => {
  mockGet.mockReset();
  resetOrgAICache();
});

describe('fetchOrgAIAccess', () => {
  it('reads the switch + provider names with a token scoped to the org, and caches it', async () => {
    mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: ['anthropic', 7] }));
    expect(await fetchOrgAIAccess('org1')).toEqual({ aiEnabled: true, providers: ['anthropic'] });
    await fetchOrgAIAccess('org1');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/internal/ai/access/org1', { headers: { Authorization: 'Bearer svc-for-org1' } });
  });

  it('FAILS (503) when platform cannot answer — never assumes "enabled"', async () => {
    mockGet.mockResolvedValue(null);
    await expect(fetchOrgAIAccess('org1')).rejects.toMatchObject({ name: 'AIConfigurationError', statusCode: 503 });
    mockGet.mockResolvedValue({ statusCode: 500, body: {} });
    await expect(fetchOrgAIAccess('org2')).rejects.toMatchObject({ statusCode: 503 });
  });

  it('assertOrgAIEnabled refuses a switched-off org with AI_DISABLED', async () => {
    mockGet.mockResolvedValue(ok({ aiEnabled: false, providers: [] }));
    await expect(assertOrgAIEnabled('org1')).rejects.toMatchObject({ code: 'AI_DISABLED', statusCode: 403 });
  });
});

describe('fetchOrgAISwitch: the switch alone, for callers that never resolve an org key', () => {
  it('reads /internal/ai/switch with a token scoped to the org, answers the switch only, and caches it', async () => {
    mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: ['anthropic'] }));
    expect(await fetchOrgAISwitch('org1')).toBe(true);
    await fetchOrgAISwitch('org1');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalledWith('/internal/ai/switch/org1', { headers: { Authorization: 'Bearer svc-for-org1' } });
  });

  it('FAILS (503) when platform cannot answer — never assumes "enabled"', async () => {
    mockGet.mockResolvedValue({ statusCode: 403, body: {} });
    await expect(fetchOrgAISwitch('org1')).rejects.toMatchObject({ name: 'AIConfigurationError', statusCode: 503 });
  });

  it('assertOrgAISwitchOn refuses a switched-off org with AI_DISABLED, and passes an enabled one', async () => {
    mockGet.mockResolvedValue(ok({ aiEnabled: false }));
    await expect(assertOrgAISwitchOn('org1')).rejects.toMatchObject({ code: 'AI_DISABLED', statusCode: 403 });
    resetOrgAICache();
    mockGet.mockResolvedValue(ok({ aiEnabled: true }));
    await expect(assertOrgAISwitchOn('org1')).resolves.toBeUndefined();
  });
});

describe('fetchOrgAIKey', () => {
  it('returns and briefly caches the key; reset drops it', async () => {
    mockGet.mockResolvedValue(ok({ provider: 'anthropic', apiKey: 'sk-ant-org' }));
    expect(await fetchOrgAIKey('org1', 'anthropic')).toEqual({ apiKey: 'sk-ant-org' });
    await fetchOrgAIKey('org1', 'anthropic');
    expect(mockGet).toHaveBeenCalledTimes(1);
    resetOrgAICache('org1');
    await fetchOrgAIKey('org1', 'anthropic');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('returns the org\'s Bedrock region beside its key', async () => {
    const key = `ABSK${'QmVk'.repeat(20)}`;
    mockGet.mockResolvedValue(ok({ provider: 'amazon-bedrock', apiKey: key, region: 'eu-west-1' }));
    expect(await fetchOrgAIKey('org1', 'amazon-bedrock')).toEqual({ apiKey: key, region: 'eu-west-1' });
  });

  it('fails clearly, without echoing the response body, when the key cannot be loaded', async () => {
    mockGet.mockResolvedValue({ statusCode: 500, body: { message: 'decrypt failed for sk-ant-LEAK' } });
    const err = await fetchOrgAIKey('org1', 'anthropic').catch((e: Error) => e);
    expect(err).toMatchObject({ name: 'AIConfigurationError' });
    expect((err as Error).message).toContain('NOT retried on the platform');
    expect((err as Error).message).not.toContain('LEAK');
  });
});

describe('requireOrgAIEnabled', () => {
  const res = () => {
    const r: Record<string, unknown> = { headersSent: false };
    r.status = jest.fn(() => r);
    r.json = jest.fn(() => r);
    return r as never as { status: jest.Mock; json: jest.Mock };
  };

  it('passes an enabled org, refuses a disabled one (403) and an org-less request', async () => {
    mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: [] }));
    const next = jest.fn();
    await requireOrgAIEnabled({ user: { organizationId: 'org1' } } as never, res() as never, next);
    expect(next).toHaveBeenCalled();
    // The route guard reads the switch, never the org's provider list.
    expect(mockGet.mock.calls.map(([path]) => path)).toEqual(['/internal/ai/switch/org1']);

    resetOrgAICache();
    mockGet.mockResolvedValue(ok({ aiEnabled: false, providers: [] }));
    const off = res();
    await requireOrgAIEnabled({ user: { organizationId: 'org1' } } as never, off as never, jest.fn());
    expect(off.status).toHaveBeenCalledWith(403);

    const none = res();
    await requireOrgAIEnabled({ user: {} } as never, none as never, jest.fn());
    expect(none.status).toHaveBeenCalledWith(403);
  });

  it('answers an unexpected (non-AppError) failure with a generic 503 — never its internal message', async () => {
    // e.g. a ServiceKeyError naming the signing-key path, or a ContractRequestError
    // naming the internal endpoint: neither is something a caller should read.
    mockGet.mockRejectedValue(new Error('Could not read the service signing key at /var/run/keys/svc.key'));
    const r = res();
    const next = jest.fn();
    await requireOrgAIEnabled({ user: { organizationId: 'org1' } } as never, r as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(503);
    const body = r.json.mock.calls[0]?.[0] as { message: string; code?: string };
    expect(body.message).not.toContain('/var/run/keys');
    expect(body.code).toBe('SERVICE_UNAVAILABLE');
  });
});

describe('cache expiry', () => {
  it('drops an expired key instead of holding the plaintext for the life of the process', async () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      mockGet.mockResolvedValue(ok({ provider: 'anthropic', apiKey: 'sk-secret' }));
      await fetchOrgAIKey('org1', 'anthropic');
      mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: ['anthropic'] }));
      await fetchOrgAIAccess('org1');
      expect(_orgAICacheSizesForTests()).toEqual({ access: 1, switches: 0, keys: 1 });

      // Past both TTLs, a failed re-read must not leave the old key in memory.
      now += 10 * 60_000;
      mockGet.mockResolvedValue({ statusCode: 500, body: {} });
      await expect(fetchOrgAIKey('org1', 'anthropic')).rejects.toMatchObject({ statusCode: 503 });
      expect(_orgAICacheSizesForTests().keys).toBe(0);

      // A write for another org sweeps every expired entry, not just its own.
      mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: [] }));
      await fetchOrgAIAccess('org2');
      expect(_orgAICacheSizesForTests()).toEqual({ access: 1, switches: 0, keys: 0 });
    } finally {
      Date.now = realNow;
    }
  });
});

describe('cross-replica invalidation (orgai:v:<orgId>)', () => {
  /** A Redis fake: GET/SET plus the INCR+EXPIRE script the publisher runs. */
  function fakeRedis() {
    const store = new Map<string, string>();
    return {
      store,
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => { store.set(k, v); return 'OK'; }),
      del: jest.fn(async () => 0),
      eval: jest.fn(async (_script: string, _n: number, key: string | number) => {
        const next = Number(store.get(String(key)) ?? 0) + 1;
        store.set(String(key), String(next));
        return next;
      }),
    };
  }

  it('drops a cached key and switch as soon as platform publishes a newer version', async () => {
    const redis = fakeRedis();
    _setOrgAIVersionRedisForTests(redis);
    try {
      mockGet.mockResolvedValue(ok({ provider: 'anthropic', apiKey: 'sk-old' }));
      expect(await fetchOrgAIKey('org1', 'anthropic')).toEqual({ apiKey: 'sk-old' });
      mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: ['anthropic'] }));
      await fetchOrgAIAccess('org1');
      // Unchanged version: both still served from memory.
      await fetchOrgAIKey('org1', 'anthropic');
      await fetchOrgAIAccess('org1');
      expect(mockGet).toHaveBeenCalledTimes(2);

      // An admin clears the key / turns AI off: platform bumps the version.
      expect(await publishOrgAIChange(redis, ['org1'], 3600)).toBe(true);
      expect(redis.store.get(orgAIVersionKey('org1'))).toBe('1');

      mockGet.mockResolvedValue(ok({ aiEnabled: false, providers: [] }));
      expect(await fetchOrgAIAccess('org1')).toEqual({ aiEnabled: false, providers: [] });
      mockGet.mockResolvedValue({ statusCode: 404, body: {} });
      await expect(fetchOrgAIKey('org1', 'anthropic')).rejects.toMatchObject({ name: 'AIConfigurationError' });
    } finally {
      _setOrgAIVersionRedisForTests(undefined);
    }
  });

  it('keeps the TTL behaviour when the version read fails', async () => {
    const redis = fakeRedis();
    redis.get.mockRejectedValue(new Error('down'));
    _setOrgAIVersionRedisForTests(redis);
    try {
      mockGet.mockResolvedValue(ok({ aiEnabled: true, providers: [] }));
      await fetchOrgAIAccess('org1');
      await fetchOrgAIAccess('org1');
      expect(mockGet).toHaveBeenCalledTimes(1);
    } finally {
      _setOrgAIVersionRedisForTests(undefined);
    }
  });

  it('publishes nothing, and says so, when the client cannot run scripts', async () => {
    const redis = fakeRedis();
    const noEval = { get: redis.get, set: redis.set, del: redis.del };
    expect(await publishOrgAIChange(noEval, ['org1'], 60)).toBe(false);
  });
});
