// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect } from '@jest/globals';

// Mock sendSuccess and sendError from response utilities. Registered with
// jest.unstable_mockModule BEFORE the module under test is dynamically imported.
jest.unstable_mockModule('../src/utils/response.js', () => ({
  sendSuccess: jest.fn((res: any, statusCode: number, data?: any) => {
    res.status(statusCode).json({ success: true, statusCode, ...data });
  }),
  sendError: jest.fn((res: any, statusCode: number, msg: string, _code?: string, data?: any) => {
    res.status(statusCode).json({ success: false, statusCode, message: msg, ...data });
  }),
}));

const { createHealthCheck, createHealthRouter, createReadinessCheck } = await import('../src/routes/health.js');

function mockReq(): any {
  return {};
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

describe('createHealthCheck', () => {
  it('returns 200 with healthy status', async () => {
    const handler = createHealthCheck({ serviceName: 'test-service' });
    const res = mockRes();

    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        status: 'healthy',
        service: 'test-service',
      }),
    );
  });

  it('includes version when provided', async () => {
    const handler = createHealthCheck({ serviceName: 'test-service', version: '1.2.3' });
    const res = mockRes();

    await handler(mockReq(), res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ version: '1.2.3' }),
    );
  });

  it('still returns 200 when a dependency is disconnected (liveness probe)', async () => {
    // /health is the liveness probe — it should NOT 503 on dependency blips,
    // only when the process is genuinely stuck. /ready handles dependency
    // status (see createReadinessCheck tests below).
    const handler = createHealthCheck({
      serviceName: 'test-service',
      checkDependencies: async () => ({
        database: 'connected',
        cache: 'disconnected',
      }),
    });
    const res = mockRes();

    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        status: 'healthy',
        dependencies: { database: 'connected', cache: 'disconnected' },
      }),
    );
  });

  it('returns 200 when all dependencies are connected', async () => {
    const handler = createHealthCheck({
      serviceName: 'test-service',
      checkDependencies: async () => ({
        database: 'connected',
        cache: 'connected',
      }),
    });
    const res = mockRes();

    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('still returns 200 when checkDependencies throws (liveness probe)', async () => {
    // Liveness shouldn't fail just because the dependency probe blew up —
    // /ready handles that. See createReadinessCheck tests below.
    const handler = createHealthCheck({
      serviceName: 'test-service',
      checkDependencies: async () => {
        throw new Error('Cannot reach dependency');
      },
    });
    const res = mockRes();

    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'healthy',
        dependencies: { check: 'disconnected' },
      }),
    );
  });

  describe('createReadinessCheck', () => {
    it('returns 200 when all dependencies connected', async () => {
      const handler = createReadinessCheck({
        serviceName: 'test-service',
        checkDependencies: async () => ({ database: 'connected' }),
      });
      const res = mockRes();
      await handler(mockReq(), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 503 when any dependency disconnected', async () => {
      const handler = createReadinessCheck({
        serviceName: 'test-service',
        checkDependencies: async () => ({ database: 'connected', cache: 'disconnected' }),
      });
      const res = mockRes();
      await handler(mockReq(), res);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, status: 'unhealthy' }),
      );
    });

    it('returns 503 when checkDependencies throws', async () => {
      const handler = createReadinessCheck({
        serviceName: 'test-service',
        checkDependencies: async () => { throw new Error('boom'); },
      });
      const res = mockRes();
      await handler(mockReq(), res);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'unhealthy', dependencies: { check: 'disconnected' } }),
      );
    });
  });

  it('includes uptime and timestamp', async () => {
    const handler = createHealthCheck({ serviceName: 'test-service' });
    const res = mockRes();

    await handler(mockReq(), res);

    const response = res.json.mock.calls[0][0];
    expect(response.timestamp).toBeDefined();
    expect(typeof response.uptime).toBe('number');
    expect(response.uptime).toBeGreaterThanOrEqual(0);
  });
});

describe('createHealthRouter', () => {
  it('returns a Router instance', () => {
    const router = createHealthRouter({ serviceName: 'test-service' });
    expect(router).toBeDefined();
    expect(typeof router).toBe('function'); // Express Router is a function
  });
});

describe('a dependency check that never answers', () => {
  // A hung datastore ping (an exhausted pool, a half-open socket) used to hang
  // /health too, so the LIVENESS probe timed out and the orchestrator
  // restarted a process that was fine — the restart /health exists to avoid.
  const hung = { serviceName: 'test-service', checkDependencies: () => new Promise<never>(() => undefined) };

  it('/health still answers 200, reporting the dependency state as unknown', async () => {
    const res = mockRes();
    await createHealthCheck(hung)(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'healthy', dependencies: { check: 'unknown' } }));
  });

  it('/ready answers 503 promptly instead of hanging until the probe times out', async () => {
    const res = mockRes();
    await createReadinessCheck(hung)(mockReq(), res);
    expect(res.status).toHaveBeenCalledWith(503);
  });
});

describe('a slow dependency check that answers within its own budget', () => {
  // The built-in postgres probe waits up to HEALTH_POSTGRES_TIMEOUT_MS (3 s by
  // default) before it calls the database disconnected. A bound below that on
  // /ready turned a database answering in 2.5 s into a 503 on every pod at
  // once — the readiness probes themselves allow 5 s or more.
  const slow = {
    serviceName: 'test-service',
    checkDependencies: () => new Promise<Record<string, 'connected'>>((resolve) => {
      setTimeout(() => resolve({ postgres: 'connected', redis: 'connected' }), 2_500);
    }),
  };

  it('/ready reports it ready, with every dependency\'s status', async () => {
    jest.useFakeTimers();
    try {
      const res = mockRes();
      const pending = createReadinessCheck(slow)(mockReq(), res);
      await jest.advanceTimersByTimeAsync(2_500);
      await pending;
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ dependencies: { postgres: 'connected', redis: 'connected' } }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('/health still answers within the startup probe (3 s): unknown past 2 s', async () => {
    jest.useFakeTimers();
    try {
      const res = mockRes();
      const pending = createHealthCheck(slow)(mockReq(), res);
      await jest.advanceTimersByTimeAsync(2_000);
      await pending;
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ dependencies: { check: 'unknown' } }));
    } finally {
      jest.useRealTimers();
    }
  });
});
