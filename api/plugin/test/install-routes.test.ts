// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The install / consumption-policy / catalog route handlers (routes/installs.ts):
 * each hands the acting caller, its params and body to the install service and
 * answers with the result; an `EcosystemError` becomes its code AND its
 * structured details (the refusal `reason`). The gates themselves — the new
 * `plugins:install` / `plugin_installs:manage` permissions and the policy
 * step-up — are checked against the real route table in route-coverage.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { INSTALL_CHANGE_NOTE_MAX } from '@pipeline-builder/api-core/wire-vocabulary';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  requireStepUp: (_req: unknown, _res: unknown, next: () => void) => next(),
  sendError: (res: any, statusCode: number, message: string, code?: string, details?: unknown) =>
    res.status(statusCode).json({ success: false, message, code, ...(details ? { details } : {}) }),
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (fn: (a: unknown) => Promise<void>) => async (rq: any, rs: any) => {
    try {
      await fn({ req: rq, res: rs, ctx: { log: jest.fn<AnyFn>() }, orgId: 'org-b', userId: 'u-b' });
    } catch (err: any) {
      // The real wrapper's AppError mapping: status, code and structured details.
      if (typeof err.statusCode === 'number' && err.code) {
        rs.status(err.statusCode).json({ success: false, message: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) });
        return;
      }
      rs.status(500).json({ success: false, message: err.message });
    }
  },
}));

const names = [
  'approveInstall', 'approveInstallChange', 'catalog', 'createInstall', 'denyInstall', 'getPolicy', 'installState', 'listInstallChangeRequests', 'listInstalls',
  'putPolicy', 'rejectInstallChange', 'removeInstall', 'requestInstallChange', 'shadowing', 'updateInstall',
] as const;
const svc = Object.fromEntries(names.map((n) => [n, jest.fn(async () => ({ ok: n }))])) as Record<typeof names[number], ReturnType<typeof jest.fn>>;
jest.unstable_mockModule('../src/services/ecosystem/installs.js', () => svc);

const { createInstallRoutes } = await import('../src/routes/installs.js');
/** The api-core copy the mocked barrel spreads: its `proposable` verifies what its signer minted. */
const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
type AskProposalGrant = import('@pipeline-builder/api-core').AskProposalGrant;
const { EcosystemError } = await import('../src/services/ecosystem/context.js');

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...a: any[]) => any }> } };
const router = createInstallRoutes();

async function call(method: string, path: string, req: Record<string, unknown> = {}) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`no ${method} ${path}`);
  const handlers = layer.route!.stack.map((s) => s.handle);
  const res: any = { statusCode: 0, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  const request = {
    params: {},
    query: {},
    body: {},
    headers: {},
    user: { sub: 'u-b', organizationId: 'ORG-B', parentOrganizationId: 'ROOT', principalType: 'user', username: 'bob', permissions: ['plugins:read', 'plugins:install'], features: [] },
    ...req,
  };
  await handlers[handlers.length - 1]!(request, res, () => undefined);
  return res;
}

/** Run a route's WHOLE chain (gates included), stopping where a gate answers. */
async function callChain(method: string, path: string, req: Record<string, unknown> = {}) {
  const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`no ${method} ${path}`);
  const res: any = { statusCode: 0, body: undefined, headersSent: false };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; res.headersSent = true; return res; };
  const request = {
    method: method.toUpperCase(),
    params: {},
    query: {},
    body: {},
    headers: {},
    user: { sub: 'u-b', organizationId: 'ORG-B', parentOrganizationId: 'ROOT', principalType: 'user', username: 'bob', permissions: ['plugins:read', 'plugins:install'], features: [] },
    ...req,
  };
  for (const handle of layer.route!.stack.map((s) => s.handle)) {
    let advanced = false;
    await handle(request, res, () => { advanced = true; });
    if (!advanced) break;
  }
  return res;
}

beforeEach(() => { jest.clearAllMocks(); });

describe('install routes', () => {
  const caller = expect.objectContaining({ userId: 'u-b', orgId: 'org-b', parentOrgId: 'root', permissions: ['plugins:read', 'plugins:install'] });

  it.each([
    ['get', '/catalog', { query: { q: 'lint' } }, svc.catalog, 200, [caller, { q: 'lint' }]],
    ['get', '/listings/:publisher/:name/install-state', { params: { publisher: 'acme', name: 'lint' } }, svc.installState, 200, [caller, 'acme', 'lint']],
    ['get', '/installs', { query: { status: 'active' } }, svc.listInstalls, 200, [caller, { status: 'active' }]],
    ['post', '/installs', { body: { publisher: 'acme', name: 'lint' } }, svc.createInstall, 201, [caller, { publisher: 'acme', name: 'lint' }]],
    // The PATCH threads `req.headers` too: an Ask draft that needs no approver
    // is applied here, and its audit row carries the proposer the same way.
    ['patch', '/installs/:id', { params: { id: 'i-1' }, body: { version: '2.0.0' } }, svc.updateInstall, 200, [caller, 'i-1', { version: '2.0.0' }, {}]],
    ['delete', '/installs/:id', { params: { id: 'i-1' } }, svc.removeInstall, 200, [caller, 'i-1']],
    ['post', '/installs/:id/approve', { params: { id: 'i-1' } }, svc.approveInstall, 200, [caller, 'i-1']],
    ['post', '/installs/:id/deny', { params: { id: 'i-1' }, body: { reason: 'no' } }, svc.denyInstall, 200, [caller, 'i-1', 'no']],
    ['get', '/installs/change-requests', {}, svc.listInstallChangeRequests, 200, [caller]],
    // The 4th argument is `req.headers`, threaded in so the SERVICE's audit row
    // can carry the Ask-proposer claim — the approver who decides this request
    // is the one reader who cannot otherwise tell an assistant drafted it.
    ['post', '/installs/:id/change-requests', { params: { id: 'i-1' }, body: { version: '2.0.0' } }, svc.requestInstallChange, 201, [caller, 'i-1', { version: '2.0.0' }, {}]],
    ['post', '/installs/:id/change-requests/approve', { params: { id: 'i-1' } }, svc.approveInstallChange, 200, [caller, 'i-1']],
    ['post', '/installs/:id/change-requests/reject', { params: { id: 'i-1' }, body: { reason: 'no' } }, svc.rejectInstallChange, 200, [caller, 'i-1', 'no']],
    ['get', '/install-policy', {}, svc.getPolicy, 200, [caller]],
    ['put', '/install-policy', { body: { blockOnAdvisory: 'high' } }, svc.putPolicy, 200, [caller, { blockOnAdvisory: 'high' }]],
    ['get', '/shadowing', {}, svc.shadowing, 200, [caller]],
  ])('%s %s hands the caller to the service', async (method, path, req, fn, status, args) => {
    const res = await call(method as string, path as string, req as Record<string, unknown>);
    expect(res.statusCode).toBe(status);
    expect(res.body.data).toEqual({ ok: expect.any(String) });
    expect(fn).toHaveBeenCalledWith(...(args as unknown[]));
  });

  // Both routes an install draft commits to: the gated change files a request,
  // the ungated one applies directly.
  it.each([
    ['patch', '/installs/:id'],
    ['post', '/installs/:id/change-requests'],
  ])('%s %s is gated by `proposable`, ahead of the handler', (method, path) => {
    const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method]);
    const chain = layer!.route!.stack.map((s) => s.handle.name);
    expect(chain).toContain('proposable');
    expect(chain.indexOf('proposable')).toBeLessThan(chain.length - 1);
  });

  it.each([
    ['patch', '/installs/:id', svc.updateInstall],
    ['post', '/installs/:id/change-requests', svc.requestInstallChange],
  ])('%s %s hands a VERIFIED Ask proposal to the service, and refuses an unverified one or another proposer', async (method, path, fn) => {
    const route = `${method.toUpperCase()} /plugins${path}`;
    const token = (grant: Partial<AskProposalGrant> = {}) => actualApiCore.signAskProposalToken({
      kind: 'install-change-request', org: 'org-b', uid: 'u-b', routes: [route], entityId: 'i-1', draftId: 'd-1', ...grant,
    });
    const send = (headers: Record<string, string>) => callChain(method, path, {
      params: { id: 'i-1' }, body: { version: '2.0.0' }, headers, baseUrl: '/plugins', route: { path },
    });

    const marked = { 'x-pb-proposed-by': 'ask-agent', 'x-pb-proposal-token': token() };
    const ok = await send(marked);
    expect(ok.statusCode).toBe(method === 'patch' ? 200 : 201);
    expect(fn).toHaveBeenCalledWith(caller, 'i-1', { version: '2.0.0' }, marked);
    expect(actualApiCore.withProposalProvenance(marked)).toEqual({ proposedBy: 'ask-agent', proposalId: 'd-1' });

    for (const refused of [
      { 'x-pb-proposed-by': 'someone-else' },
      { 'x-pb-proposed-by': 'ask-agent' },
      { 'x-pb-proposed-by': 'ask-agent', 'x-pb-proposal-token': token({ entityId: 'i-2' }) },
      { 'x-pb-proposed-by': 'ask-agent', 'x-pb-proposal-token': token({ uid: 'u-c' }) },
      { 'x-pb-proposed-by': 'ask-agent', 'x-pb-proposal-token': token({ org: 'org-c' }) },
      { 'x-pb-proposed-by': 'ask-agent', 'x-pb-proposal-token': token({ kind: 'plugin-edit', routes: ['PUT /plugins/:id'] }) },
    ] as Array<Record<string, string>>) {
      fn.mockClear();
      expect((await send(refused)).statusCode).toBe(400);
      expect(fn).not.toHaveBeenCalled();
    }
  });

  // The note an Ask install draft carries is held to the same bound (api-core).
  it('a change request\'s note is refused past INSTALL_CHANGE_NOTE_MAX characters, and accepted at it', async () => {
    const at = 'n'.repeat(INSTALL_CHANGE_NOTE_MAX);
    const ok = await call('post', '/installs/:id/change-requests', { params: { id: 'i-1' }, body: { version: '2.0.0', note: at } });
    expect(ok.statusCode).toBe(201);
    expect(svc.requestInstallChange).toHaveBeenCalledWith(caller, 'i-1', { version: '2.0.0', note: at }, {});

    svc.requestInstallChange.mockClear();
    const over = await call('post', '/installs/:id/change-requests', { params: { id: 'i-1' }, body: { version: '2.0.0', note: `${at}n` } });
    expect(over.statusCode).toBe(400);
    expect(svc.requestInstallChange).not.toHaveBeenCalled();
  });

  it('tolerates a missing query object', async () => {
    await call('get', '/catalog', { query: undefined });
    expect(svc.catalog).toHaveBeenCalledWith(expect.anything(), {});
  });

  it('answers a refusal with its code and reason', async () => {
    svc.createInstall.mockRejectedValueOnce(new EcosystemError('PLUGIN_BLOCKED_BY_POLICY' as never, 'blocked', { reason: 'tier' }));
    const res = await call('post', '/installs', { body: { publisher: 'acme', name: 'lint' } });
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'PLUGIN_BLOCKED_BY_POLICY', details: { reason: 'tier' } });
  });
});
