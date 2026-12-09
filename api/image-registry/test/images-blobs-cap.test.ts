// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The blob proxy's 413 names the CONFIGURED cap (`REGISTRY_MAX_BLOB_PROXY_BYTES`),
 * not a hard-coded 5MB that an operator override makes wrong.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { registryClientMock } from './helpers/registry-client-mock.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

process.env.REGISTRY_MAX_BLOB_PROXY_BYTES = String(2 * 1024 * 1024);

const sendError = jest.fn((res: any, status: number, message: string) => res.status(status).json({ message }));
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  requireSystemOrgPermission: () => [],
  sendError,
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (h: Function) => async (req: any, res: any) => { await h({ req, res, ctx: { log: jest.fn() } }); },
}));
const headBlob = jest.fn(async () => ({ contentLength: 3 * 1024 * 1024 }));
const getBlobStream = jest.fn<() => Promise<any>>();
jest.unstable_mockModule('../src/services/registry-client.js', () => registryClientMock({ headBlob, getBlobStream }));
jest.unstable_mockModule('../src/routes/images/repo-access.js', () => ({ canReadRepo: () => true }));

const { registerBlobRoutes } = await import('../src/routes/images/images-blobs.js');
const { sizeLabel } = await import('../src/services/size-label.js');

describe('blob proxy cap message', () => {
  it('names the configured cap', async () => {
    const routes: any[] = [];
    registerBlobRoutes({ get: (...a: any[]) => routes.push(a) } as any);
    const handler = routes[0].at(-1);
    const json = jest.fn();
    const res = { status: jest.fn((_s: number) => ({ json })) };
    await handler({ params: { name: 'org-acme/app', digest: `sha256:${'a'.repeat(64)}` }, user: {} }, res);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(json).toHaveBeenCalledWith({ message: expect.stringContaining('2 MiB') });
    expect(json).not.toHaveBeenCalledWith({ message: expect.stringContaining('5MB') });
  });
});

describe('blob proxy: a GET larger than its HEAD', () => {
  it('refuses (413) when the GET announces more than the cap, without streaming a byte', async () => {
    // HEAD said 1 MiB; the blob GET answers 3 MiB (it changed, or the HEAD lied).
    headBlob.mockResolvedValueOnce({ contentLength: 1024 * 1024 });
    const { PassThrough } = await import('stream');
    const stream = new PassThrough();
    getBlobStream.mockResolvedValueOnce({ stream, contentType: 'application/json', contentLength: 3 * 1024 * 1024 });
    const routes: any[] = [];
    registerBlobRoutes({ get: (...a: any[]) => routes.push(a) } as any);
    const handler = routes[0].at(-1);
    const json = jest.fn();
    const res = { status: jest.fn((_s: number) => ({ json })), setHeader: jest.fn(), headersSent: false };
    await handler({ params: { name: 'org-acme/app', digest: `sha256:${'a'.repeat(64)}` }, user: {}, on: jest.fn() }, res);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.setHeader).not.toHaveBeenCalledWith('Content-Length', String(3 * 1024 * 1024));
    expect(stream.destroyed).toBe(true);
  });
});

describe('sizeLabel', () => {
  it.each([
    [5 * 1024 * 1024, '5 MiB'],
    [1536 * 1024, '1.5 MiB'],
    [64 * 1024, '64 KiB'],
    [100, '100 bytes'],
  ])('%d → %s', (bytes, label) => {
    expect(sizeLabel(bytes)).toBe(label);
  });
});
