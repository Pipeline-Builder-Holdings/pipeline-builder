// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /ask-agent/draft-outcome` — what a user did with one AI-generated
 * draft (accepted / edited-then-accepted / discarded), forwarded to the quota
 * service's draft-outcome counter on ask-agent's OWN service identity.
 *
 * The privacy contract is what these tests pin: the forwarded body is exactly
 * `{ quotaType, draftOutcome: { feature, outcome } }` — no user id, no prompt,
 * no draft content — and both fields are closed catalogs.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AskProposalKind } from '@pipeline-builder/api-core';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const SERVICE_TOKEN = 'Bearer ask-agent-service-token';
const mockGetServiceAuthHeader = jest.fn<AnyFn>(() => SERVICE_TOKEN);
const mockPost = jest.fn<AnyFn>();
const constructed: unknown[] = [];

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getServiceAuthHeader: mockGetServiceAuthHeader,
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireFeature: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireOrgAIEnabled: Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { gate: 'org-ai-enabled' }),
  InternalHttpClient: class {
    constructor(cfg: unknown) { constructed.push(cfg); }
    post(...a: unknown[]) { return mockPost(...a); }
  },
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendError: jest.fn((res: any, code: number, msg: string, errCode?: string) => res.status(code).json({ message: msg, code: errCode })),
  sendSuccess: jest.fn((res: any, code: number, data?: any) => res.status(code).json({ success: true, data })),
}));

const mockIncCounter = jest.fn<AnyFn>();
/** Options each `rateLimitByOrg` limiter was built with. */
const limiterOptions: Array<Record<string, unknown>> = [];
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (fn: Function) => async (req: any, res: any) => {
    const ctx = req.context;
    await fn({ req, res, ctx, orgId: ctx.identity.orgId?.toLowerCase() || '', userId: ctx.identity.userId || '' });
  },
  incCounter: (...a: unknown[]) => mockIncCounter(...a),
  rateLimitByOrg: (opts: Record<string, unknown>) => {
    limiterOptions.push(opts);
    return (_req: unknown, _res: unknown, next: () => void) => next();
  },
  observe: jest.fn(),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { get: () => ({ services: { quotaHost: 'quota', quotaPort: 3000 } }) },
}));

delete process.env.REDIS_URL;
delete process.env.REDIS_SENTINELS;
const { createMemoryAiDraftStore, _setAiDraftStoreForTests, getAiDraftStore, ASK_PROPOSAL_PERMISSION } = await import('@pipeline-builder/api-core');
const { createDraftOutcomeRoutes } = await import('../src/routes/draft-outcome.js');
const router = createDraftOutcomeRoutes();

function handler() {
  const layer = (router as any).stack.find((l: any) => l.route?.path === '/draft-outcome' && l.route?.methods.post);
  if (!layer) throw new Error('no POST /draft-outcome');
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function mockReq(body: unknown, identity: { orgId: string; userId: string } = { orgId: 'ORG-1', userId: 'user-9' }): any {
  return {
    body,
    headers: { authorization: 'Bearer USER-BEARER-tok' },
    context: { identity, log: jest.fn(), requestId: 'req-1' },
  };
}

type DraftFeature = 'agent' | 'pipeline-generate' | 'plugin-generate';
/** A draft id as a generator would have issued it for user-9 in org-1. */
async function issued(
  feature: DraftFeature,
  ref: { orgId: string; userId: string } = { orgId: 'org-1', userId: 'user-9' },
  labels: { kind?: AskProposalKind; promptVersion?: string } = {},
): Promise<string> {
  return (await getAiDraftStore().issue({ ...ref, feature, ...labels }))!;
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  _setAiDraftStoreForTests(createMemoryAiDraftStore());
  mockPost.mockResolvedValue({ statusCode: 200, body: { success: true } });
});

describe('POST /ask-agent/draft-outcome', () => {
  it('caps outcomes per USER, ahead of the handler, so one member cannot flood the acceptance rate', () => {
    expect(limiterOptions).toContainEqual(expect.objectContaining({ name: 'ask-draft-outcome', keyBy: 'user', windowMs: 60_000 }));
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/draft-outcome');
    // requireAskAccess, requireFeature, requireOrgAIEnabled, the limiter, then the handler.
    expect(layer.route.stack).toHaveLength(5);
  });

  it('is refused while the org has AI turned off — the same gate /agent/stream applies', () => {
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/draft-outcome');
    expect(layer.route.stack.some((l: any) => l.handle.gate === 'org-ai-enabled')).toBe(true);
  });

  it('forwards org, feature and outcome ONLY, on ask-agent\'s own identity — never the user\'s token or id', async () => {
    const res = mockRes();
    await handler()(mockReq({ feature: 'pipeline-generate', outcome: 'edited_accepted', draftId: await issued('pipeline-generate') }), res);

    expect(mockGetServiceAuthHeader).toHaveBeenCalledWith({ serviceName: 'ask-agent', orgId: 'org-1', role: 'member' });
    const [path, body, opts] = mockPost.mock.calls[0] as [string, unknown, { headers: Record<string, string> }];
    expect(path).toBe('/quotas/org-1/increment');
    // outcomeId: a one-way hash of the single-use draft id (quota's dedup key), never the id itself.
    expect(body).toEqual({ quotaType: 'aiCalls', draftOutcome: { feature: 'pipeline-generate', outcome: 'edited_accepted', outcomeId: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(opts.headers).toMatchObject({ 'Authorization': SERVICE_TOKEN, 'x-org-id': 'org-1' });
    const sent = JSON.stringify(mockPost.mock.calls);
    expect(sent).not.toContain('user-9');
    expect(sent).not.toContain('USER-BEARER');
    expect(mockIncCounter).toHaveBeenCalledWith('ai_draft_outcomes_total', { feature: 'pipeline-generate', outcome: 'edited_accepted', kind: 'none', prompt_version: 'none' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { recorded: true } });
  });

  it('strips anything but the two catalog fields (a prompt or draft in the body never leaves)', async () => {
    const res = mockRes();
    await handler()(mockReq({ feature: 'agent', outcome: 'accepted', draftId: await issued('agent'), prompt: 'secret prompt', draft: { name: 'x' }, userId: 'u-1' }), res);
    const sent = JSON.stringify(mockPost.mock.calls);
    expect(sent).not.toContain('secret prompt');
    expect(sent).not.toContain('u-1');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses a feature or outcome outside the bounded catalogs', async () => {
    const draftId = await issued('agent');
    for (const body of [{ feature: 'ask', outcome: 'accepted', draftId }, { feature: 'agent', outcome: 'meh', draftId }, { feature: 'agent', outcome: 'accepted' }, {}]) {
      const res = mockRes();
      await handler()(mockReq(body), res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('a quota write that fails gives the draft id back and answers 503, so the same outcome can be sent again', async () => {
    const draftId = await issued('plugin-generate');
    mockPost.mockResolvedValueOnce({ statusCode: 500, body: {} });
    const res1 = mockRes();
    await handler()(mockReq({ feature: 'plugin-generate', outcome: 'discarded', draftId }), res1);
    expect(res1.status).toHaveBeenCalledWith(503);
    expect(res1.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }));
    expect(mockIncCounter).toHaveBeenCalledWith('ai_draft_outcome_forward_failures_total', { reason: 'non-ok' });

    mockPost.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const res2 = mockRes();
    await handler()(mockReq({ feature: 'plugin-generate', outcome: 'discarded', draftId }), res2);
    expect(res2.status).toHaveBeenCalledWith(503);
    expect(mockIncCounter).toHaveBeenCalledWith('ai_draft_outcome_forward_failures_total', { reason: 'exception' });

    // Quota is back: the same id is still redeemable, and counted once.
    const res3 = mockRes();
    await handler()(mockReq({ feature: 'plugin-generate', outcome: 'discarded', draftId }), res3);
    expect(res3.json).toHaveBeenCalledWith({ success: true, data: { recorded: true } });
    expect(mockIncCounter.mock.calls.filter(([name]) => name === 'ai_draft_outcomes_total')).toHaveLength(1);
    // Every attempt names the same outcome id, so quota counts a late-landing earlier attempt once.
    const ids = mockPost.mock.calls.map((c) => (c[1] as { draftOutcome: { outcomeId: string } }).draftOutcome.outcomeId);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(ids[0]).not.toContain(draftId);
    // And then it is spent.
    const res4 = mockRes();
    await handler()(mockReq({ feature: 'plugin-generate', outcome: 'discarded', draftId }), res4);
    expect(res4.status).toHaveBeenCalledWith(409);
  });

  describe('labels: the draft\'s kind and prompt version, bound when it was issued', () => {
    const post = async (body: unknown) => {
      const res = mockRes();
      await handler()(mockReq(body), res);
      return res;
    };
    const outcomes = () => mockIncCounter.mock.calls.filter(([name]) => name === 'ai_draft_outcomes_total');

    it('counts the outcome under the kind and prompt version the draft was issued with, once; a reuse is 409', async () => {
      const draftId = await issued('agent', undefined, { kind: 'pipeline-edit', promptVersion: 'ask-agent@8' });
      expect((await post({ feature: 'agent', outcome: 'accepted', draftId })).status).toHaveBeenCalledWith(200);
      expect((await post({ feature: 'agent', outcome: 'discarded', draftId })).status).toHaveBeenCalledWith(409);
      expect(outcomes()).toEqual([['ai_draft_outcomes_total', { feature: 'agent', outcome: 'accepted', kind: 'pipeline-edit', prompt_version: 'ask-agent@8' }]]);
    });

    it('the labels survive a failed quota write and the retry', async () => {
      const draftId = await issued('agent', undefined, { kind: 'report', promptVersion: 'ask-agent@8' });
      mockPost.mockResolvedValueOnce({ statusCode: 500, body: {} });
      expect((await post({ feature: 'agent', outcome: 'discarded', draftId })).status).toHaveBeenCalledWith(503);
      expect((await post({ feature: 'agent', outcome: 'discarded', draftId })).status).toHaveBeenCalledWith(200);
      expect(outcomes()).toEqual([['ai_draft_outcomes_total', { feature: 'agent', outcome: 'discarded', kind: 'report', prompt_version: 'ask-agent@8' }]]);
    });

    it('a body claiming a kind or prompt version changes nothing: the labels come from the redeemed record, and never leave for quota', async () => {
      const draftId = await issued('plugin-generate', undefined, { promptVersion: 'plugin-generate@3' });
      await post({ feature: 'plugin-generate', outcome: 'accepted', draftId, kind: 'report', promptVersion: 'plugin-generate@1', prompt_version: 'forged' });
      expect(outcomes()).toEqual([['ai_draft_outcomes_total', { feature: 'plugin-generate', outcome: 'accepted', kind: 'none', prompt_version: 'plugin-generate@3' }]]);
      expect(mockPost.mock.calls[0]?.[1]).toEqual({ quotaType: 'aiCalls', draftOutcome: { feature: 'plugin-generate', outcome: 'accepted', outcomeId: expect.any(String) } });
    });

    it('keeps both label sets bounded: kind is an Ask proposal kind or none; prompt_version is its feature\'s family or none', async () => {
      const kinds = new Set<string>([...Object.keys(ASK_PROPOSAL_PERMISSION), 'none']);
      const cases: Array<[DraftFeature, { kind?: AskProposalKind; promptVersion?: string }]> = [
        ['agent', { kind: 'template-edit', promptVersion: 'ask-agent@8' }],
        ['agent', { kind: 'nope' as AskProposalKind, promptVersion: 'pipeline-generate@7' }],
        ['agent', {}],
        ['pipeline-generate', { kind: 'pipeline', promptVersion: 'pipeline-generate@7' }],
        ['plugin-generate', { promptVersion: 'ask-agent@8' }],
      ];
      for (const [feature, labels] of cases) {
        await post({ feature, outcome: 'accepted', draftId: await issued(feature, undefined, labels) });
      }
      const family: Record<DraftFeature, RegExp> = { 'agent': /^ask-agent@\d+$/, 'pipeline-generate': /^pipeline-generate@\d+$/, 'plugin-generate': /^plugin-generate@\d+$/ };
      expect(outcomes()).toHaveLength(cases.length);
      for (const [, l] of outcomes()) {
        const labels = l as { feature: DraftFeature; kind: string; prompt_version: string };
        expect(kinds.has(labels.kind)).toBe(true);
        if (labels.feature !== 'agent') expect(labels.kind).toBe('none');
        expect(labels.prompt_version === 'none' || family[labels.feature].test(labels.prompt_version)).toBe(true);
      }
      expect(outcomes().map(([, l]) => [(l as Record<string, string>).kind, (l as Record<string, string>).prompt_version])).toEqual([
        ['template-edit', 'ask-agent@8'], ['none', 'none'], ['none', 'none'], ['none', 'pipeline-generate@7'], ['none', 'none'],
      ]);
    });
  });

  describe('draft ids', () => {
    const post = async (body: unknown, identity?: { orgId: string; userId: string }) => {
      const res = mockRes();
      await handler()(mockReq(body, identity), res);
      return res;
    };

    it('counts an outcome for a valid draft id exactly once; a reuse is 409 and counts nothing', async () => {
      const draftId = await issued('pipeline-generate');
      const first = await post({ feature: 'pipeline-generate', outcome: 'accepted', draftId });
      expect(first.status).toHaveBeenCalledWith(200);
      const again = await post({ feature: 'pipeline-generate', outcome: 'discarded', draftId });
      expect(again.status).toHaveBeenCalledWith(409);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('refuses another user\'s draft id (400), and it stays redeemable by its owner', async () => {
      const draftId = await issued('agent');
      const res = await post({ feature: 'agent', outcome: 'accepted', draftId }, { orgId: 'ORG-1', userId: 'user-other' });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockPost).not.toHaveBeenCalled();
      expect((await post({ feature: 'agent', outcome: 'accepted', draftId })).status).toHaveBeenCalledWith(200);
    });

    it('refuses a draft id from another org, or for another feature (400)', async () => {
      const draftId = await issued('agent');
      expect((await post({ feature: 'agent', outcome: 'accepted', draftId }, { orgId: 'ORG-2', userId: 'user-9' })).status).toHaveBeenCalledWith(400);
      expect((await post({ feature: 'plugin-generate', outcome: 'accepted', draftId })).status).toHaveBeenCalledWith(400);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('refuses a forged draft id (400)', async () => {
      const res = await post({ feature: 'agent', outcome: 'accepted', draftId: 'Z'.repeat(32) });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('refuses an expired draft id (400)', async () => {
      _setAiDraftStoreForTests(createMemoryAiDraftStore({ ttlMs: 20 }));
      const draftId = await issued('agent');
      await new Promise((r) => setTimeout(r, 40));
      const res = await post({ feature: 'agent', outcome: 'accepted', draftId });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('answers 503 when the draft store cannot verify the id (fail-closed: nothing counted)', async () => {
      _setAiDraftStoreForTests({ crossService: true, issue: async () => null, redeem: async () => ({ verdict: 'unavailable' as const }), release: async () => undefined, stop: () => undefined });
      const res = await post({ feature: 'agent', outcome: 'accepted', draftId: 'Z'.repeat(32) });
      expect(res.status).toHaveBeenCalledWith(503);
      expect(mockPost).not.toHaveBeenCalled();
    });
  });
});
