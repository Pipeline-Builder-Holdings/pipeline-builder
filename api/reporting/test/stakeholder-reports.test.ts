// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The stakeholder-report authoring API.
 *
 * The store's own suite covers persistence invariants; what is tested here is the
 * decisions the ROUTES make, each of which is a way the feature could leak or lie:
 *
 *  - the CREATOR owns a definition — an `ownerId` in the body is never honoured,
 *    because a scheduled run is authorized as the owner;
 *  - a rollup scope needs `reports:rollup`, refused at SAVE time so a definition
 *    cannot be stored whose every run would be silently narrowed;
 *  - a share link needs BOTH the lead's permission and the admin's org policy;
 *  - a transfer target is verified against platform and FAILS CLOSED;
 *  - a recipient outside the allowed domains is refused, and a member skips
 *    verification;
 *  - a republish is audited as a republish, and a double publish audits once;
 *  - a real publish DELIVERS (detached), and a retried one delivers nothing;
 *  - a recipient's confirmation token is mailed to the address, never returned
 *    to the lead who typed it;
 *  - a rollup run whose team list cannot be read is refused, not narrowed;
 *  - the publish response says a delivered copy cannot be recalled.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { ASK_AGENT_PROPOSER, ASK_PROPOSAL_TOKEN_HEADER, ASK_PROPOSED_BY_HEADER } from '@pipeline-builder/api-core/ask-proposals';
import { REPORT_TEMPLATES } from '@pipeline-builder/api-core/report-catalog';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule, verifiedProposalHeaders } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const mockRecordAudit = jest.fn<(event: any) => void>();
const mockSendSuccess = jest.fn((_res: any, code: number, data: any) => ({ code, data }));
const mockSendBadRequest = jest.fn((_res: any, msg: string, code?: string) => ({ msg, code }));

/** The store, stubbed method by method so each test states only what it needs. */
const store = {
  listDefinitions: jest.fn<AnyFn>(),
  createDefinition: jest.fn<AnyFn>(),
  getDefinition: jest.fn<AnyFn>(),
  requireDefinition: jest.fn<AnyFn>(),
  updateDefinition: jest.fn<AnyFn>(),
  deleteDefinition: jest.fn<AnyFn>(),
  transferOwner: jest.fn<AnyFn>(),
  listRuns: jest.fn<AnyFn>(),
  createRun: jest.fn<AnyFn>(),
  nextVersion: jest.fn<AnyFn>(),
  completeRun: jest.fn<AnyFn>(),
  failRun: jest.fn<AnyFn>(),
  supersedeEarlierVersions: jest.fn<AnyFn>(),
  getRun: jest.fn<AnyFn>(),
  requireRun: jest.fn<AnyFn>(),
  setRunNotes: jest.fn<AnyFn>(),
  publishRun: jest.fn<AnyFn>(),
  createShareLink: jest.fn<AnyFn>(),
  listShareLinks: jest.fn<AnyFn>(),
  revokeShareLink: jest.fn<AnyFn>(),
  revokeAllShareLinks: jest.fn<AnyFn>(),
  listRecipients: jest.fn<AnyFn>(),
  getRecipients: jest.fn<AnyFn>(),
  upsertRecipient: jest.fn<AnyFn>(),
  resendVerification: jest.fn<AnyFn>(),
  deleteRecipient: jest.fn<AnyFn>(),
  getReportPolicy: jest.fn<AnyFn>(),
  setReportPolicy: jest.fn<AnyFn>(),
  deliverability: jest.fn<AnyFn>(),
  admitRecipient: jest.fn<AnyFn>(),
  recordDelivery: jest.fn<AnyFn>(),
  storageUsage: jest.fn<AnyFn>(),
};

const mockComposeSnapshot = jest.fn<AnyFn>();
const mockAuthority = jest.fn<AnyFn>();
const mockRecipientCheck = jest.fn<AnyFn>();
const mockRetentionWindow = jest.fn<AnyFn>();
const mockDeliver = jest.fn<AnyFn>();
const mockStartDelivery = jest.fn<AnyFn>();
const mockSendConfirmation = jest.fn<AnyFn>();
const mockDescendants = jest.fn<AnyFn>();
/** The org's AI switch and saved-key providers, as platform reports them. */
const mockAccess = jest.fn<AnyFn>();
const mockAttachSummary = jest.fn<AnyFn>();

const NOW = new Date('2026-09-21T12:00:00.000Z');
const PERIOD = {
  start: new Date('2026-09-07T05:00:00.000Z'),
  end: new Date('2026-09-14T05:00:00.000Z'),
  prevStart: new Date('2026-08-31T05:00:00.000Z'),
  prevEnd: new Date('2026-09-07T05:00:00.000Z'),
  label: '2026-W37',
};

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: any) => async (req: any, res: any) => {
    const ctx = { log: jest.fn(), identity: { orgId: 'acme', userId: 'user-lead' }, requestId: 'req-1' };
    await handler({ req, res, ctx, orgId: 'acme', userId: req.userId ?? 'user-lead' });
  },
  // The limiter is a pass-through here; its configuration is asserted separately
  // by reading the mounted chain.
  rateLimitByOrg: (opts: any) => Object.assign((_req: any, _res: any, next: any) => next(), { limiterOpts: opts }),
  observe: () => undefined,
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendSuccess: mockSendSuccess,
  sendBadRequest: mockSendBadRequest,
  recordAudit: (event: any) => mockRecordAudit(event),
  // The platform subtree read behind a rollup run (report-helpers' strict resolver).
  fetchOrgDescendants: (...a: unknown[]) => mockDescendants(...a),
  fetchOrgAIAccess: (...a: unknown[]) => mockAccess(...a),
}));

// The draft itself is report-ai-summary's suite; here only what the route hands it.
const actualSummary = await import('../src/services/report-ai-summary.js');
jest.unstable_mockModule('../src/services/report-ai-summary.js', () => ({
  ...actualSummary,
  attachExecutiveSummary: (...a: unknown[]) => mockAttachSummary(...a),
}));

const actualHtml = jest.requireActual('@pipeline-builder/pipeline-data') as {
  renderReportHtml: (i: any) => string;
  reportFileName: (t: string, p: string, v: number) => string;
};
const mockRenderPdf = jest.fn<AnyFn>();
const mockPdfAvailable = jest.fn<AnyFn>();
/** Every `renderReportHtml` input the routes built, so a test can inspect it. */
const renderedWith: any[] = [];

jest.unstable_mockModule('../src/services/report-pdf.js', () => ({
  __esModule: true,
  renderPdf: (...a: unknown[]) => mockRenderPdf(...a),
  pdfAvailable: (...a: unknown[]) => mockPdfAvailable(...a),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  reportingService: {},
  stakeholderReportStore: store,
  // REAL, so the PDF tests assert the document's content rather than a stub's return.
  renderReportHtml: (input: any) => { renderedWith.push(input); return actualHtml.renderReportHtml(input); },
  reportFileName: actualHtml.reportFileName,
  composeSnapshot: (...a: unknown[]) => mockComposeSnapshot(...a),
  resolvePeriod: () => PERIOD,
  resolvePeriodByLabel: (label: string) => (label === '2026-W37' ? PERIOD : null),
  rejectUnreportablePeriod: () => null,
  // The SCHEDULE, not the period a report covers: the create and update routes derive
  // `next_run_at` from it, and a definition with none never becomes due.
  nextPeriodBoundary: () => new Date('2026-09-28T05:00:00.000Z'),
}));

jest.unstable_mockModule('../src/helpers/retention-cap.js', () => ({
  resolveOrgRetentionWindow: (...a: unknown[]) => mockRetentionWindow(...a),
  retentionOrgIdFor: () => 'acme',
}));

// Delivery itself is report-delivery's suite; here only WHETHER the routes hand a run
// to it (publish) and where a confirmation token goes (recipients) are asserted.
jest.unstable_mockModule('../src/services/report-delivery.js', () => ({
  emailAvailable: () => Promise.resolve(true),
  deliverAndRecord: (...a: unknown[]) => mockDeliver(...a),
  startDelivery: (...a: unknown[]) => mockStartDelivery(...a),
  // The two record readers are pure; the suite drives them through stored records.
  recordedDelivery: (r: { delivery?: { state?: unknown; delivered?: unknown } | null }) =>
    (r.delivery && typeof r.delivery.state === 'string' && r.delivery.delivered ? r.delivery : null),
  deliveryIncomplete: (o: { state: string; inApp: number; relayFailed: boolean; email: { failed: number }; destinations: { failed: number } }) =>
    o.state === 'failed' || o.inApp === 0 || o.relayFailed || o.email.failed > 0 || o.destinations.failed > 0,
  sendRecipientConfirmation: (...a: unknown[]) => mockSendConfirmation(...a),
}));

jest.unstable_mockModule('../src/services/report-identity.js', () => ({
  reportIdentity: () => ({
    authority: (...a: unknown[]) => mockAuthority(...a),
    recipientCheck: (...a: unknown[]) => mockRecipientCheck(...a),
  }),
}));

const { createStakeholderReportRoutes } = await import('../src/routes/stakeholder-reports.js');
const { nextRunFor } = await import('../src/services/report-schedule.js');
/** The api-core copy the mocked barrel spreads: its `proposable` verifies what its signer minted. */
const { signAskProposalToken } = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
type AskProposalGrant = import('@pipeline-builder/api-core').AskProposalGrant;

const definition = (over: Record<string, unknown> = {}) => ({
  id: 'def-1',
  // The run executor takes the org from the DEFINITION ROW, not from the request: the
  // definition was already read under the caller's tenant, so the row is the authority and
  // the scheduler — which has no request — uses the same field.
  orgId: 'acme',
  name: 'Weekly delivery',
  template: 'weekly_delivery',
  sections: ['success_rate'],
  cadence: 'weekly',
  timezone: 'America/Chicago',
  weekStart: 'monday',
  scope: { kind: 'org' },
  recipients: [],
  autoSend: false,
  aiProvider: null,
  isActive: true,
  pausedReason: null,
  ownerId: 'user-lead',
  nextRunAt: null,
  lastRunAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const run = (over: Record<string, unknown> = {}) => ({
  id: 'run-1',
  definitionId: 'def-1',
  periodStart: PERIOD.start,
  periodEnd: PERIOD.end,
  periodLabel: '2026-W37',
  version: 1,
  status: 'ready_for_review',
  snapshot: { sections: [] },
  aiDraft: null,
  aiDraftRefusal: null,
  leadNotes: null,
  failureReason: null,
  publishedBy: null,
  publishedAt: null,
  supersededBy: null,
  createdAt: NOW,
  ...over,
});

const shareLink = (over: Record<string, unknown> = {}) => ({
  id: 'link-1',
  runId: 'run-1',
  expiresAt: new Date('2026-10-21T12:00:00.000Z'),
  revokedAt: null,
  redactNames: false,
  viewCount: 0,
  lastViewedAt: null,
  createdAt: NOW,
  ...over,
});

const recipient = (over: Record<string, unknown> = {}) => ({
  id: 'rec-1',
  email: 'manager@acme.test',
  displayName: null,
  verifiedAt: NOW,
  unsubscribedAt: null,
  bounceCount: 0,
  approvedBy: null,
  createdAt: NOW,
  ...over,
});

describe('stakeholder report routes', () => {
  let router: any;
  const headers = new Map<string, string>();
  /**
   * The most recent fake response. `call` builds one per invocation and returns the
   * HANDLER's promise, which is what the JSON tests want (they read `payload()`); the PDF
   * route writes bytes instead, so its tests need the response object itself.
   */
  let lastRes: any;
  const res = () => {
    lastRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      end: jest.fn(),
      on: jest.fn(),
      setHeader: jest.fn((k: string, v: string) => { headers.set(k, v); }),
    };
    return lastRes;
  };

  /** The LAST layer of a route is its handler; the ones before it are the gates. */
  const layers = (path: string, method: string) =>
    router.stack.find((l: any) => l.route?.path === path && l.route?.methods[method])?.route?.stack ?? [];
  const handler = (path: string, method: string) => {
    const stack = layers(path, method);
    if (stack.length === 0) throw new Error(`No ${method.toUpperCase()} ${path}`);
    return stack[stack.length - 1].handle;
  };
  const call = (path: string, method: string, req: any = {}) =>
    handler(path, method)({ params: {}, query: {}, body: {}, headers: {}, user: { permissions: [] }, ...req }, res());
  const payload = () => mockSendSuccess.mock.calls[0]?.[2] as any;
  const audit = () => mockRecordAudit.mock.calls[0]?.[0] as any;

  beforeEach(() => {
    jest.clearAllMocks();
    headers.clear();
    renderedWith.length = 0;
    mockPdfAvailable.mockResolvedValue(true);
    mockRenderPdf.mockResolvedValue({ ok: true, pdf: Buffer.from('%PDF-1.4'), ms: 90 });
    store.getReportPolicy.mockResolvedValue({ externalSharing: true, recipientDomains: null, requireApproval: true });
    store.deliverability.mockReturnValue({ deliverable: true });
    store.getRecipients.mockResolvedValue([]);
    mockRetentionWindow.mockResolvedValue({ minFromMs: 0, maxRangeMs: 0 });
    mockStartDelivery.mockResolvedValue({ finished: Promise.resolve({ state: 'delivered' }) });
    mockAccess.mockResolvedValue({ aiEnabled: true, providers: ['anthropic', 'openai'] });
    mockAttachSummary.mockResolvedValue({ ok: true, draft: 'd' });
    router = createStakeholderReportRoutes();
  });

  // ── Definitions ───────────────────────────────────────────────────────────

  describe('definitions', () => {
    const body = {
      name: 'Weekly delivery',
      template: 'weekly_delivery',
      cadence: 'weekly',
      scope: { kind: 'org' },
    };

    it('lists definitions', async () => {
      store.listDefinitions.mockResolvedValue([definition()]);
      await call('/definitions', 'get');
      expect(payload().definitions).toHaveLength(1);
      expect(payload().definitions[0]).toMatchObject({ id: 'def-1', cadence: 'weekly' });
    });

    it('stores the aiProvider a report drafts on, and shows it', async () => {
      store.createDefinition.mockResolvedValue(definition({ aiProvider: 'openai' }));
      await call('/definitions', 'post', { body: { ...body, aiProvider: 'openai' } });
      expect(store.createDefinition).toHaveBeenCalledWith(expect.objectContaining({ aiProvider: 'openai' }));
      expect(payload().definition.aiProvider).toBe('openai');
    });

    it('stores no aiProvider when none is named', async () => {
      store.createDefinition.mockResolvedValue(definition());
      await call('/definitions', 'post', { body });
      expect(store.createDefinition).toHaveBeenCalledWith(expect.objectContaining({ aiProvider: null }));
    });

    it.each([
      ['a provider with no saved org key', 'google'],
      ['a Platform model id', 'platform-bedrock'],
    ])('refuses %s as aiProvider on create', async (_label, aiProvider) => {
      await call('/definitions', 'post', { body: { ...body, aiProvider } });
      expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/saved key/), 'VALIDATION_ERROR');
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    it('validates aiProvider on update too, and clears it with null', async () => {
      store.requireDefinition.mockResolvedValue(definition({ aiProvider: 'openai' }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { aiProvider: 'google' } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.updateDefinition).not.toHaveBeenCalled();
      store.updateDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { aiProvider: null } });
      expect(store.updateDefinition).toHaveBeenCalledWith('acme', 'def-1', expect.objectContaining({ aiProvider: null }), 'user-lead', { expectedUpdatedAt: NOW });
    });

    it('falls back to the template’s own section list, from the report catalog', async () => {
      store.createDefinition.mockResolvedValue(definition());
      await call('/definitions', 'post', { body });
      expect(store.createDefinition.mock.calls[0][0].sections).toEqual([...REPORT_TEMPLATES.weekly_delivery.sections]);
    });

    /**
     * Ask drafts a report and the user's own session commits it through THIS route,
     * so the audit event must say an AI drafted it — and only the exact marker counts.
     */
    describe('ask-agent provenance', () => {
      const created = () => mockRecordAudit.mock.calls.find((c) => c[0].action === 'reporting.report.definition.create')?.[0].details;

      it('gates the create route with `proposable`, ahead of the handler', () => {
        const names = layers('/definitions', 'post').map((l: any) => l.handle.name);
        expect(names).toContain('proposable');
        expect(names.indexOf('proposable')).toBeLessThan(names.length - 1);
      });

      it('refuses a forged or unverified proposer with a 400 before the handler runs, and admits a verified draft', () => {
        const gate = layers('/definitions', 'post').find((l: any) => l.handle.name === 'proposable').handle;
        const next = jest.fn();
        const at = (bag: Record<string, string>) => ({
          method: 'POST',
          headers: bag,
          baseUrl: '/reports/stakeholder',
          route: { path: '/definitions' },
          params: {},
          user: { sub: 'u-1', organizationId: 'Org-1', principalType: 'user' },
        });
        const token = (grant: Record<string, unknown> = {}) => signAskProposalToken({
          kind: 'report', org: 'org-1', uid: 'u-1', routes: ['POST /reports/stakeholder/definitions'], draftId: 'd-1', ...grant,
        } as AskProposalGrant);
        for (const refused of [
          { [ASK_PROPOSED_BY_HEADER]: 'the-lead' },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ uid: 'u-2' }) },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ org: 'org-2' }) },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ kind: 'pipeline', routes: ['POST /pipelines'] }) },
        ] as Array<Record<string, string>>) {
          const response = res();
          gate(at(refused), response, next);
          expect(next).not.toHaveBeenCalled();
          expect(response.status).toHaveBeenCalledWith(400);
        }
        gate(at({ [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token() }), res(), next);
        expect(next).toHaveBeenCalledTimes(1);
      });

      it('records proposedBy and the proposal id when the gate verified the draft', async () => {
        store.createDefinition.mockResolvedValue(definition());
        await call('/definitions', 'post', { body, headers: verifiedProposalHeaders('d-2') });
        expect(created()).toMatchObject({ name: 'Weekly delivery', template: 'weekly_delivery', proposedBy: ASK_AGENT_PROPOSER, proposalId: 'd-2' });
      });

      it('records no proposer for an ordinary create, nor for a forged one', async () => {
        store.createDefinition.mockResolvedValue(definition());
        await call('/definitions', 'post', { body });
        expect(created()).not.toHaveProperty('proposedBy');
        mockRecordAudit.mockClear();
        await call('/definitions', 'post', { body, headers: { [ASK_PROPOSED_BY_HEADER]: 'the-lead' } });
        expect(created()).not.toHaveProperty('proposedBy');
      });
    });

    /**
     * A scheduled run is authorized AS THE OWNER, so accepting an ownerId here
     * would let anyone with `reports:write` schedule a report that runs with
     * someone else's access. The body schema is `.strict()`, so it is refused
     * outright rather than quietly dropped.
     */
    it('refuses an ownerId in the body — the creator owns it', async () => {
      await call('/definitions', 'post', { body: { ...body, ownerId: 'someone-else' } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    it('owns the definition as the caller', async () => {
      store.createDefinition.mockResolvedValue(definition());
      await call('/definitions', 'post', { body, userId: 'user-lead' });
      expect(store.createDefinition.mock.calls[0][0]).toMatchObject({ ownerId: 'user-lead', createdBy: 'user-lead' });
    });

    it('records the definition create with counts, not the recipient addresses', async () => {
      store.createDefinition.mockResolvedValue(definition({ recipients: ['rec-1', 'rec-2'] }));
      store.getRecipients.mockResolvedValue([recipient(), recipient({ id: 'rec-2' })]);
      await call('/definitions', 'post', { body: { ...body, recipients: ['rec-1', 'rec-2'] } });
      expect(audit().action).toBe('reporting.report.definition.create');
      expect(audit().details.recipients).toBe(2);
      expect(JSON.stringify(audit().details)).not.toContain('@');
    });

    it('rejects an unknown section id', async () => {
      await call('/definitions', 'post', { body: { ...body, sections: ['top_committers'] } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    it('rejects an invalid timezone', async () => {
      await call('/definitions', 'post', { body: { ...body, timezone: 'Mars/Olympus' } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    it('rejects a bare UTC offset as a timezone', async () => {
      await call('/definitions', 'post', { body: { ...body, timezone: '+05:00' } });
      expect(mockSendBadRequest).toHaveBeenCalled();
    });

    it('rejects a projects scope with no projects', async () => {
      await call('/definitions', 'post', { body: { ...body, scope: { kind: 'projects' } } });
      expect(mockSendBadRequest).toHaveBeenCalled();
    });

    /**
     * Rolling a report up over descendant teams is downward visibility across the
     * org tree — a separate grant. Refused at SAVE time, not at run time: a
     * definition that quietly stopped including the teams it says it covers is a
     * wrong report, not a degraded one.
     */
    it('refuses a rollup scope without reports:rollup', async () => {
      await call('/definitions', 'post', { body: { ...body, scope: { kind: 'rollup' } }, user: { permissions: ['reports:write'] } });
      // A permission refusal answers 403 like every other one, not a 400.
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      expect(lastRes.json.mock.calls[0][0]).toEqual(expect.objectContaining({ code: 'INSUFFICIENT_PERMISSIONS' }));
      expect(JSON.stringify(lastRes.json.mock.calls[0][0])).toContain('Roll up team reports');
      // Named structurally (api-core DENIALS), so a caller acting for the user can say which permission is missing.
      expect(lastRes.json.mock.calls[0][0].details).toEqual({ permission: 'reports:rollup', permissions: ['reports:rollup'] });
      // ...and in the message's standard sentence, so a copy the user pastes still names it.
      expect(lastRes.json.mock.calls[0][0].message).toContain('Missing required permission: reports:rollup.');
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    /**
     * Auto-send publishes every period with nobody clicking Publish — so arming it
     * on `reports:write` alone was a way around the publish permission.
     */
    it('refuses auto-send without reports:publish (403), and allows it with', async () => {
      await call('/definitions', 'post', { body: { ...body, autoSend: true }, user: { permissions: ['reports:write'] } });
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(lastRes.json.mock.calls[0][0].details).toEqual({ permission: 'reports:publish', permissions: ['reports:publish'] });
      expect(store.createDefinition).not.toHaveBeenCalled();

      store.createDefinition.mockResolvedValue(definition({ autoSend: true }));
      await call('/definitions', 'post', { body: { ...body, autoSend: true }, user: { permissions: ['reports:write', 'reports:publish'] } });
      expect(store.createDefinition).toHaveBeenCalledWith(expect.objectContaining({ autoSend: true }));
    });

    it('allows a rollup scope for a holder of reports:rollup', async () => {
      store.createDefinition.mockResolvedValue(definition({ scope: { kind: 'rollup' } }));
      await call('/definitions', 'post', {
        body: { ...body, scope: { kind: 'rollup' } },
        user: { permissions: ['reports:write', 'reports:rollup'] },
      });
      expect(store.createDefinition).toHaveBeenCalled();
    });

    it('refuses a recipient id that is not a row in this org', async () => {
      store.getRecipients.mockResolvedValue([]);
      await call('/definitions', 'post', { body: { ...body, recipients: ['rec-missing'] } });
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('Unknown recipient');
      expect(store.createDefinition).not.toHaveBeenCalled();
    });

    it('reads one definition', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'get', { params: { id: 'def-1' } });
      expect(payload().definition.id).toBe('def-1');
    });

    /** A "monthly health" report carrying the weekly sections would be a lie. */
    it('changing the template resets the section list', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition({ template: 'weekly_delivery' }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { template: 'weekly_delivery' } });
      expect(store.updateDefinition.mock.calls[0][2]).toMatchObject({ sections: [...REPORT_TEMPLATES.weekly_delivery.sections] });
    });

    /**
     * A repeated id would compose, query and render the same panel twice in every run,
     * and the list is stored forever. A section is in a definition or it is not.
     */
    it('stores each section once, on create and on update', async () => {
      store.createDefinition.mockResolvedValue(definition());
      await call('/definitions', 'post', { body: { ...body, sections: ['dora', 'success_rate', 'dora'] } });
      expect(store.createDefinition.mock.calls[0][0].sections).toEqual(['dora', 'success_rate']);

      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { sections: ['success_rate', 'success_rate'] } });
      expect(store.updateDefinition.mock.calls[0][2]).toMatchObject({ sections: ['success_rate'] });
    });

    it('an explicit section list survives a template change', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', {
        params: { id: 'def-1' },
        body: { template: 'weekly_delivery', sections: ['dora'] },
      });
      expect(store.updateDefinition.mock.calls[0][2]).toMatchObject({ sections: ['dora'] });
    });

    // A new owner goes through `/transfer`, which checks they could run it; an update
    // must not be a way round that check.
    it('refuses an ownerId, or any unknown field, in an update', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      for (const extra of [{ ownerId: 'someone-else' }, { createdBy: 'someone-else' }]) {
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed', ...extra } });
      }
      expect(mockSendBadRequest).toHaveBeenCalledTimes(2);
      expect(store.updateDefinition).not.toHaveBeenCalled();
    });

    it('resuming a definition clears its pause reason', async () => {
      store.requireDefinition.mockResolvedValue(definition({ isActive: false, pausedReason: 'entitlement' }));
      store.updateDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { isActive: true } });
      expect(store.updateDefinition.mock.calls[0][2]).toMatchObject({ isActive: true, pausedReason: null });
    });

    it('pausing a definition leaves the reason alone', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition({ isActive: false }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { isActive: false } });
      expect('pausedReason' in store.updateDefinition.mock.calls[0][2]).toBe(false);
    });

    /**
     * Every editable field, through the ONE route. Each carries its own guard —
     * the rollup grant, the recipient check, the timezone and week-start
     * validation — and an update that let a caller past any of them would be a way
     * around the checks the create route makes.
     */
    it('applies every editable field, each through its own guard', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition());
      store.getRecipients.mockResolvedValue([recipient()]);
      await call('/definitions/:id', 'put', {
        params: { id: 'def-1' },
        body: {
          name: 'Renamed',
          cadence: 'monthly',
          autoSend: true,
          scope: { kind: 'projects', projects: ['atlas'] },
          recipients: ['rec-1'],
          timezone: 'Europe/Berlin',
          weekStart: 'sunday',
          sections: ['dora'],
        },
        user: { permissions: ['reports:write', 'reports:publish'] },
      });
      expect(store.updateDefinition.mock.calls[0][2]).toMatchObject({
        name: 'Renamed',
        cadence: 'monthly',
        autoSend: true,
        scope: { kind: 'projects', projects: ['atlas'] },
        recipients: ['rec-1'],
        timezone: 'Europe/Berlin',
        weekStart: 'sunday',
        sections: ['dora'],
      });
    });

    it('refuses an update that ARMS auto-send, or re-targets an auto-sending report, without reports:publish', async () => {
      store.requireDefinition.mockResolvedValue(definition({ autoSend: false }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { autoSend: true }, user: { permissions: ['reports:write'] } });
      expect(lastRes.status).toHaveBeenCalledWith(403);

      store.requireDefinition.mockResolvedValue(definition({ autoSend: true }));
      store.getRecipients.mockResolvedValue([recipient()]);
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { recipients: ['rec-1'] }, user: { permissions: ['reports:write'] } });
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(store.updateDefinition).not.toHaveBeenCalled();

      // Turning it OFF, or editing a review-mode report's recipients, needs no publish grant.
      store.updateDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { autoSend: false }, user: { permissions: ['reports:write'] } });
      store.requireDefinition.mockResolvedValue(definition({ autoSend: false }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { recipients: ['rec-1'] }, user: { permissions: ['reports:write'] } });
      expect(store.updateDefinition).toHaveBeenCalledTimes(2);
    });

    it('refuses an update that switches the scope to a rollup without the grant', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', {
        params: { id: 'def-1' },
        body: { scope: { kind: 'rollup' } },
        user: { permissions: ['reports:write'] },
      });
      expect(store.updateDefinition).not.toHaveBeenCalled();
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      expect(JSON.stringify(lastRes.json.mock.calls[0][0])).toContain('Roll up team reports');
    });

    it('refuses an update naming a recipient that is not a row in this org', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.getRecipients.mockResolvedValue([]);
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { recipients: ['rec-gone'] } });
      expect(store.updateDefinition).not.toHaveBeenCalled();
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('Unknown recipient');
    });

    it.each([
      ['an invalid timezone', { timezone: 'Mars/Olympus' }],
      ['a bare UTC offset', { timezone: '-07:00' }],
    ])('refuses an update with %s', async (_case, patch) => {
      store.requireDefinition.mockResolvedValue(definition());
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: patch });
      expect(store.updateDefinition).not.toHaveBeenCalled();
    });

    /**
     * One write per edit. The schedule is derived before the UPDATE and saved in it, so
     * the response's `updatedAt` is the stored one — a client that reuses it as its next
     * concurrency token must not be one write behind.
     */
    describe('one write per update', () => {
      it('a cadence change saves the re-derived schedule in the same UPDATE, and answers with the stored row', async () => {
        const stored = definition({ cadence: 'monthly', updatedAt: new Date('2026-09-21T12:00:01.234Z') });
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(stored);
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { cadence: 'monthly' } });

        expect(store.updateDefinition).toHaveBeenCalledTimes(1);
        const patch = store.updateDefinition.mock.calls[0][2] as Record<string, unknown>;
        expect(patch.nextRunAt).toBeInstanceOf(Date);
        // Derived from the definition AS EDITED: the monthly boundary.
        expect((patch.nextRunAt as Date).getTime()).toBe(nextRunFor(definition({ cadence: 'monthly' }) as never, new Date()).getTime());
        expect(payload().definition.updatedAt).toBe(stored.updatedAt.toISOString());
      });

      it('resuming schedules the definition in the same write', async () => {
        store.requireDefinition.mockResolvedValue(definition({ isActive: false, pausedReason: 'entitlement' }));
        store.updateDefinition.mockResolvedValue(definition());
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { isActive: true } });
        expect(store.updateDefinition).toHaveBeenCalledTimes(1);
        expect((store.updateDefinition.mock.calls[0][2] as Record<string, unknown>).nextRunAt).toBeInstanceOf(Date);
      });

      it('leaves the schedule alone for an edit that does not move it, or for a paused definition', async () => {
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' } });
        store.requireDefinition.mockResolvedValue(definition({ isActive: false, pausedReason: 'owner_inactive' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { cadence: 'monthly' } });
        for (const [, , patch] of store.updateDefinition.mock.calls) {
          expect('nextRunAt' in (patch as Record<string, unknown>)).toBe(false);
        }
      });

      it('a create is scheduled in its INSERT, keyed on the id it is created with', async () => {
        store.createDefinition.mockImplementation(async (input: any) => definition({ id: input.id, nextRunAt: input.nextRunAt }));
        await call('/definitions', 'post', { body });
        const input = store.createDefinition.mock.calls[0][0] as { id: string; nextRunAt: Date };
        expect(typeof input.id).toBe('string');
        expect(input.nextRunAt.getTime()).toBe(nextRunFor(definition({ id: input.id }) as never, new Date()).getTime());
        expect(payload().definition.nextRunAt).toBe(input.nextRunAt.toISOString());
      });
    });

    /**
     * The optimistic-concurrency token. The editor (the Reports form, or an Ask draft
     * the user applies) sends the `updatedAt` it read; the store checks it IN the
     * UPDATE (its own PGlite suite proves the race), and a stale one is a 412 that
     * writes and audits nothing.
     */
    describe('expectedUpdatedAt', () => {
      const TOKEN = '2026-09-21T12:00:00.000Z';

      it('hands the token to the store\'s single write', async () => {
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed', expectedUpdatedAt: TOKEN } });
        expect(store.updateDefinition).toHaveBeenCalledTimes(1);
        expect(store.updateDefinition.mock.calls[0]![4]).toEqual({ expectedUpdatedAt: TOKEN });
        // The token is transport, not a field: it is neither written nor audited as one.
        expect(store.updateDefinition.mock.calls[0]![2]).not.toHaveProperty('expectedUpdatedAt');
        expect(audit().details.fields).toEqual(['name']);
      });

      it('without a token, the write is pinned to the definition the permission checks read', async () => {
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' } });
        expect(store.updateDefinition.mock.calls[0]![4]).toEqual({ expectedUpdatedAt: NOW });
      });

      it('without a token, a change between the read and the write is a 412 that writes nothing', async () => {
        // A member without reports:publish changes recipients while autoSend is off; an
        // admin turns autoSend on in between. The recipients must not land on a report that
        // now sends itself, so the store refuses any write not pinned to the row it read.
        const { ConcurrencyConflictError } = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
        const written: unknown[] = [];
        store.requireDefinition.mockResolvedValue(definition({ autoSend: false }));
        store.getRecipients.mockResolvedValue([recipient()]);
        store.updateDefinition.mockImplementation(async (_org: unknown, _id: unknown, patch: unknown, _by: unknown, options: any) => {
          if (options?.expectedUpdatedAt !== undefined) {
            throw new ConcurrencyConflictError(undefined, { currentUpdatedAt: '2026-09-21T12:00:05.000Z' });
          }
          written.push(patch);
          return definition({ autoSend: true });
        });
        const err = await call('/definitions/:id', 'put', {
          params: { id: 'def-1' }, body: { recipients: ['rec-1'] },
        }).catch((e: unknown) => e);
        expect(err).toMatchObject({ statusCode: 412, code: 'PRECONDITION_FAILED' });
        expect(written).toEqual([]);
        expect(mockRecordAudit).not.toHaveBeenCalled();
      });

      it('a stale token is the store\'s 412 PRECONDITION_FAILED, and nothing is audited', async () => {
        const { ConcurrencyConflictError } = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockRejectedValue(new ConcurrencyConflictError(undefined, { expectedUpdatedAt: TOKEN, currentUpdatedAt: '2026-09-21T12:00:05.000Z' }));
        const err = await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed', expectedUpdatedAt: TOKEN } }).catch((e: unknown) => e);
        expect(err).toMatchObject({ statusCode: 412, code: 'PRECONDITION_FAILED' });
        expect(mockRecordAudit).not.toHaveBeenCalled();
      });

      it('a token the definition already moved past is a 412 before the body is checked against it', async () => {
        // The draft names a recipient removed since it was made. The definition changed,
        // so the answer is "reload", not a 400 about a recipient the reload would not offer.
        store.requireDefinition.mockResolvedValue(definition({ updatedAt: new Date('2026-09-21T12:00:05.000Z') }));
        store.getRecipients.mockResolvedValue([]);
        const err = await call('/definitions/:id', 'put', {
          params: { id: 'def-1' }, body: { recipients: ['rcp-gone'], expectedUpdatedAt: TOKEN },
        }).catch((e: unknown) => e);
        expect(err).toMatchObject({
          statusCode: 412,
          code: 'PRECONDITION_FAILED',
          details: { expectedUpdatedAt: TOKEN, currentUpdatedAt: '2026-09-21T12:00:05.000Z' },
        });
        expect(mockSendBadRequest).not.toHaveBeenCalled();
        expect(store.getRecipients).not.toHaveBeenCalled();
        expect(store.updateDefinition).not.toHaveBeenCalled();
        expect(mockRecordAudit).not.toHaveBeenCalled();
      });

      it('refuses a token that is not a timestamp, before reading or writing', async () => {
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed', expectedUpdatedAt: 'yesterday' } });
        expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.any(String), 'VALIDATION_ERROR');
        expect(store.requireDefinition).not.toHaveBeenCalled();
        expect(store.updateDefinition).not.toHaveBeenCalled();
      });
    });

    /**
     * Ask's `propose_report_edit` card commits through this route in the user's own
     * session; the audit event must say an AI drafted it, and only the exact marker counts.
     */
    describe('ask-agent provenance on update', () => {
      const updated = () => mockRecordAudit.mock.calls.find((c) => c[0].action === 'reporting.report.definition.update')?.[0].details;

      it('gates the update route with `proposable`, after `audited` and ahead of the handler', () => {
        const names = layers('/definitions/:id', 'put').map((l: any) => l.handle.name);
        expect(names.indexOf('auditedRoute')).toBeGreaterThanOrEqual(0);
        expect(names.indexOf('auditedRoute')).toBeLessThan(names.indexOf('proposable'));
        expect(names.indexOf('proposable')).toBe(names.length - 2);
      });

      it('refuses a forged or unverified proposer with a 400 before the handler runs, and admits a verified draft', () => {
        const gate = layers('/definitions/:id', 'put').find((l: any) => l.handle.name === 'proposable').handle;
        const next = jest.fn();
        const at = (bag: Record<string, string>) => ({
          method: 'PUT',
          headers: bag,
          baseUrl: '/reports/stakeholder',
          route: { path: '/definitions/:id' },
          params: { id: 'def-1' },
          user: { sub: 'u-1', organizationId: 'Org-1', principalType: 'user' },
        });
        const token = (grant: Record<string, unknown> = {}) => signAskProposalToken({
          kind: 'report-edit', org: 'org-1', uid: 'u-1', routes: ['PUT /reports/stakeholder/definitions/:id'], entityId: 'def-1', draftId: 'd-1', ...grant,
        } as AskProposalGrant);
        for (const refused of [
          { [ASK_PROPOSED_BY_HEADER]: 'the-lead' },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ uid: 'u-2' }) },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ org: 'org-2' }) },
          { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token({ kind: 'pipeline', routes: ['POST /pipelines'] }) },
        ] as Array<Record<string, string>>) {
          const response = res();
          gate(at(refused), response, next);
          expect(next).not.toHaveBeenCalled();
          expect(response.status).toHaveBeenCalledWith(400);
        }
        gate(at({ [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER, [ASK_PROPOSAL_TOKEN_HEADER]: token() }), res(), next);
        expect(next).toHaveBeenCalledTimes(1);
      });

      it('records proposedBy and the proposal id next to what changed when the gate verified the draft', async () => {
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' }, headers: verifiedProposalHeaders('d-3') });
        expect(updated()).toMatchObject({
          fields: ['name'], name: 'Renamed', before: { name: 'Weekly delivery' }, after: { name: 'Renamed' }, proposedBy: ASK_AGENT_PROPOSER, proposalId: 'd-3',
        });
      });

      it('records no proposer for an ordinary update, nor for a forged one', async () => {
        store.requireDefinition.mockResolvedValue(definition());
        store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' } });
        expect(updated()).not.toHaveProperty('proposedBy');
        mockRecordAudit.mockClear();
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' }, headers: { [ASK_PROPOSED_BY_HEADER]: 'the-lead' } });
        expect(updated()).not.toHaveProperty('proposedBy');
      });
    });

    /**
     * What applying an edit needs is decided once, in api-core's
     * `reportEditPermissions` (Ask's appliability and the Apply button read it). This
     * holds it to the ROUTE: for each edit, the patch it commits is refused for want of
     * exactly the permissions it names beyond reports:write, and only those.
     */
    describe('reportEditPermissions agrees with the route', () => {
      const current = (over: Record<string, unknown> = {}) => definition({ sections: ['success_rate'], recipients: ['rec-1'], ...over });
      const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
        ['a rename', {}, { name: 'Renamed' }],
        ['moving to a rollup scope', {}, { scope: { kind: 'rollup' } }],
        ['moving off a rollup scope', { scope: { kind: 'rollup' } }, { scope: { kind: 'org' } }],
        ['renaming a rollup report', { scope: { kind: 'rollup' } }, { name: 'Renamed' }],
        ['recipients on a review-mode report', {}, { recipients: ['rec-1', 'rec-2'] }],
        ['recipients on an auto-sending report', { autoSend: true }, { recipients: ['rec-1', 'rec-2'] }],
        ['pausing an auto-sending report', { autoSend: true }, { isActive: false }],
        ['recipients and rollup on an auto-sending report', { autoSend: true }, { recipients: ['rec-2'], scope: { kind: 'rollup' } }],
        ['a template change', {}, { template: 'monthly_health', sections: [...REPORT_TEMPLATES.monthly_health.sections] }],
      ];

      it.each(cases)('%s', async (_label, before, after) => {
        const { buildReportDefinitionPatch, readReportEditState, reportEditPermissions } = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
        const from = readReportEditState(JSON.parse(JSON.stringify(current(before))))!;
        const to = { ...from, ...after } as typeof from;
        const patch = buildReportDefinitionPatch(from, to);
        const needed = reportEditPermissions(from, to, Object.keys(patch)).filter((p) => p !== 'reports:write');
        store.getRecipients.mockResolvedValue([recipient(), recipient({ id: 'rec-2' })]);
        store.requireDefinition.mockResolvedValue(current(before));
        store.updateDefinition.mockResolvedValue(current(before));

        // Holding reports:write and what it names, nothing more: applied.
        await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: patch, user: { permissions: ['reports:write', ...needed] } });
        expect(store.updateDefinition).toHaveBeenCalledTimes(1);
        // Without any one of them: refused 403, nothing written.
        for (const missing of needed) {
          store.updateDefinition.mockClear();
          await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: patch, user: { permissions: ['reports:write', ...needed.filter((p) => p !== missing)] } });
          expect([missing, store.updateDefinition.mock.calls.length]).toEqual([missing, 0]);
          expect(lastRes.status).toHaveBeenCalledWith(403);
        }
      });
    });

    it('records which fields an update touched', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.updateDefinition.mockResolvedValue(definition({ name: 'Renamed' }));
      await call('/definitions/:id', 'put', { params: { id: 'def-1' }, body: { name: 'Renamed' } });
      expect(audit().action).toBe('reporting.report.definition.update');
      expect(audit().details.fields).toEqual(['name']);
    });

    /**
     * The list view is what a lead reads to answer "is this running, and when
     * next" — so the scheduled timestamps and the pause reason have to survive the
     * shaping, not just the ids.
     */
    it('carries the schedule timestamps and the pause reason into the view', async () => {
      store.listDefinitions.mockResolvedValue([definition({
        isActive: false,
        pausedReason: 'entitlement',
        nextRunAt: NOW,
        lastRunAt: NOW,
      })]);
      await call('/definitions', 'get');
      expect(payload().definitions[0]).toMatchObject({
        isActive: false,
        pausedReason: 'entitlement',
        nextRunAt: NOW.toISOString(),
        lastRunAt: NOW.toISOString(),
      });
    });

    it('deleting says in the audit trail that the share links went too', async () => {
      store.requireDefinition.mockResolvedValue(definition());
      store.deleteDefinition.mockResolvedValue(undefined);
      await call('/definitions/:id', 'delete', { params: { id: 'def-1' } });
      expect(audit().action).toBe('reporting.report.definition.delete');
      expect(audit().details.shareLinksRevoked).toBe(true);
    });
  });

  // ── Ownership transfer ────────────────────────────────────────────────────

  describe('ownership transfer', () => {
    beforeEach(() => {
      store.requireDefinition.mockResolvedValue(definition({ ownerId: 'user-lead' }));
      store.transferOwner.mockResolvedValue(definition({ ownerId: 'user-new' }));
    });

    it('moves a definition to a member who can author reports', async () => {
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:write'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).toHaveBeenCalledWith('acme', 'def-1', 'user-new', 'user-lead');
      expect(audit()).toMatchObject({
        action: 'reporting.report.ownership.transfer',
        details: { previousOwnerId: 'user-lead', newOwnerId: 'user-new' },
      });
    });

    it('refuses a target who cannot author reports', async () => {
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:read'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).not.toHaveBeenCalled();
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('active member');
    });

    it('refuses a ROLLUP definition to a target without reports:rollup — the scheduler would pause it', async () => {
      store.requireDefinition.mockResolvedValue(definition({ ownerId: 'user-lead', scope: { kind: 'rollup' } }));
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:write'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).not.toHaveBeenCalled();
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('rollup');
    });

    it('moves a ROLLUP definition to a target who holds reports:rollup', async () => {
      store.requireDefinition.mockResolvedValue(definition({ ownerId: 'user-lead', scope: { kind: 'rollup' } }));
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:write', 'reports:rollup'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).toHaveBeenCalled();
    });

    it('refuses an AUTO-SEND definition to a target without reports:publish — the scheduler would pause it', async () => {
      store.requireDefinition.mockResolvedValue(definition({ ownerId: 'user-lead', autoSend: true }));
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:write'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).not.toHaveBeenCalled();
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('auto-send');
    });

    it('moves an AUTO-SEND definition to a target who holds reports:publish', async () => {
      store.requireDefinition.mockResolvedValue(definition({ ownerId: 'user-lead', autoSend: true }));
      mockAuthority.mockResolvedValue({ active: true, permissions: ['reports:write', 'reports:publish'], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).toHaveBeenCalled();
    });

    it('refuses a target who is no longer active', async () => {
      mockAuthority.mockResolvedValue({ active: false, permissions: [], features: [] });
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'gone' } });
      expect(store.transferOwner).not.toHaveBeenCalled();
    });

    /**
     * FAILS CLOSED. An unreachable platform must not become a way to park a
     * definition on an owner nobody verified — the scheduler would then re-check,
     * refuse, and pause it, so the transfer would have achieved nothing but
     * confusion.
     */
    it('refuses the transfer when platform cannot answer', async () => {
      mockAuthority.mockResolvedValue(null);
      await call('/definitions/:id/transfer', 'post', { params: { id: 'def-1' }, body: { ownerId: 'user-new' } });
      expect(store.transferOwner).not.toHaveBeenCalled();
    });
  });

  // ── Runs ──────────────────────────────────────────────────────────────────

  describe('runs', () => {
    beforeEach(() => {
      store.requireDefinition.mockResolvedValue(definition());
      // No run for the period yet: the next version is v1.
      store.nextVersion.mockResolvedValue(1);
      store.createRun.mockResolvedValue({ run: run({ snapshot: null, status: 'drafting' }), created: true });
      store.completeRun.mockResolvedValue(run());
      mockComposeSnapshot.mockResolvedValue({ sections: [{ id: 'success_rate' }] });
    });

    it('lists a definition’s runs', async () => {
      store.listRuns.mockResolvedValue([run()]);
      await call('/definitions/:id/runs', 'get', { params: { id: 'def-1' } });
      expect(payload().runs).toHaveLength(1);
    });

    it('composes the last complete period by default', async () => {
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' } });
      expect(store.createRun.mock.calls[0][0]).toMatchObject({ periodLabel: '2026-W37', version: 1 });
      expect(mockComposeSnapshot.mock.calls[0][0]).toEqual(['success_rate']);
      // The COMPOSED snapshot is what gets frozen onto the run.
      expect(store.completeRun).toHaveBeenCalledWith('acme', 'run-1', { sections: [{ id: 'success_rate' }] });
      expect(payload().run.snapshot).toBeDefined();
    });

    it('passes the definition’s timezone and week start to the composer', async () => {
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' } });
      expect(mockComposeSnapshot.mock.calls[0][1]).toMatchObject({
        timezone: 'America/Chicago',
        weekStart: 'monday',
        orgId: 'acme',
      });
    });

    it('passes the org’s entitlements through, so a gated section renders locked', async () => {
      await call('/definitions/:id/runs', 'post', {
        params: { id: 'def-1' },
        user: { permissions: [], features: ['advanced_reporting'] },
      });
      expect(mockComposeSnapshot.mock.calls[0][1].features).toEqual(['advanced_reporting']);
    });

    it('rejects a label that is not a period of this cadence, and names the formats', async () => {
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' }, body: { period: '2026-08' } });
      expect(mockSendBadRequest.mock.calls[0][1]).toContain('2026-W38');
      expect(store.createRun).not.toHaveBeenCalled();
    });

    /**
     * The route consults the ORG'S retention horizon before composing, and
     * `rejectUnreportablePeriod` refuses a window the data cannot support. That
     * refusal matters because the alternative is silent truncation: a report
     * labelled 2026-Q1 that quietly covers its last 30 days is worse than no
     * report, since a manager cannot tell.
     */
    /**
     * The grant could have been withdrawn since the definition was saved. A
     * narrowed report is the WRONG answer here — it would still be labelled as
     * covering the descendant teams — so the run is refused with the reason.
     */
    /**
     * Platform unreachable while reading the team list: the run FAILS rather than
     * composing a "rollup" of the parent org alone — the same wrong-report-labelled-
     * right failure the grant re-check above exists to prevent.
     */
    it('refuses a rollup run whose team list cannot be read, rather than narrowing it', async () => {
      store.requireDefinition.mockResolvedValue(definition({ scope: { kind: 'rollup' } }));
      mockDescendants.mockRejectedValue(new Error('connect ECONNREFUSED platform'));
      await expect(call('/definitions/:id/runs', 'post', {
        params: { id: 'def-1' },
        user: { permissions: ['reports:write', 'reports:rollup'] },
      })).rejects.toThrow('ECONNREFUSED');
      expect(mockComposeSnapshot).not.toHaveBeenCalled();
      expect(store.createRun).not.toHaveBeenCalled();
    });

    it('composes a rollup over the subtree platform returned', async () => {
      store.requireDefinition.mockResolvedValue(definition({ scope: { kind: 'rollup' } }));
      mockDescendants.mockResolvedValue(['acme', 'acme-team']);
      await call('/definitions/:id/runs', 'post', {
        params: { id: 'def-1' },
        user: { permissions: ['reports:write', 'reports:rollup'] },
      });
      expect(mockComposeSnapshot.mock.calls[0][1].orgIds).toEqual(['acme', 'acme-team']);
    });

    it('refuses to compose a rollup definition when the caller lost reports:rollup', async () => {
      store.requireDefinition.mockResolvedValue(definition({ scope: { kind: 'rollup' } }));
      await call('/definitions/:id/runs', 'post', {
        params: { id: 'def-1' },
        user: { permissions: ['reports:write'] },
      });
      expect(mockComposeSnapshot).not.toHaveBeenCalled();
      expect(store.createRun).not.toHaveBeenCalled();
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      expect(JSON.stringify(lastRes.json.mock.calls[0][0])).toContain('Roll up team reports');
    });

    it('measures the period against the org’s retention horizon', async () => {
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' } });
      expect(mockRetentionWindow).toHaveBeenCalledWith('acme', 'event', 'acme');
    });

    it('reuses an existing run for a period rather than recomputing it', async () => {
      store.createRun.mockResolvedValue({ run: run(), created: false });
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' } });
      expect(payload().reused).toBe(true);
      expect(mockComposeSnapshot).not.toHaveBeenCalled();
    });

    it('regenerating asks for the next version and supersedes the previous one', async () => {
      store.nextVersion.mockResolvedValue(2);
      store.createRun.mockResolvedValue({ run: run({ id: 'run-2', version: 2, snapshot: null }), created: true });
      store.completeRun.mockResolvedValue(run({ id: 'run-2', version: 2 }));
      store.listRuns.mockResolvedValue([run({ id: 'run-2', version: 2 }), run({ id: 'run-1', version: 1 })]);
      await call('/definitions/:id/runs', 'post', { params: { id: 'def-1' }, body: { regenerate: true } });
      expect(store.createRun.mock.calls[0][0].version).toBe(2);
      expect(store.supersedeEarlierVersions).toHaveBeenCalledWith('acme', 'def-1', expect.any(Date), 2, 'run-2');
    });

    /** The run row STAYS, marked failed, so the lead sees why a report is missing. */
    it('marks the run failed when the composer throws, and answers 500 not 400', async () => {
      mockComposeSnapshot.mockRejectedValue(new Error('db down'));
      // A compose failure is OURS: the database was unreachable or a query broke, and
      // nothing the caller changes will help. So it is rethrown for the shared handler
      // (500 with the request id) rather than returned as a 400, which would tell the
      // caller and the dashboards that the request was at fault. The upstream message is
      // deliberately NOT passed through — it is logged with the cause by the executor.
      await expect(call('/definitions/:id/runs', 'post', { params: { id: 'def-1' } }))
        .rejects.toThrow('could not be computed');
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      // The row stays, marked failed, so the lead sees WHY a report is missing.
      expect(store.failRun).toHaveBeenCalledWith('acme', 'run-1', expect.stringContaining('could not be computed'));
    });

    it('rate-limits composing per org', () => {
      const limiter = layers('/definitions/:id/runs', 'post')
        .map((l: any) => (l.handle as any).limiterOpts)
        .find(Boolean);
      expect(limiter).toMatchObject({ name: 'report-compose', max: 20, windowMs: 60_000 });
    });

    /** The list shape omits the snapshot — a history page must not ship N of them. */
    it('lists runs without their snapshots, and carries the publish state', async () => {
      store.listRuns.mockResolvedValue([run({
        status: 'published',
        publishedAt: NOW,
        publishedBy: 'lead',
        supersededBy: 'run-2',
        version: 2,
        leadNotes: 'context',
      })]);
      await call('/definitions/:id/runs', 'get', { params: { id: 'def-1' } });
      expect(payload().runs[0]).toMatchObject({
        status: 'published',
        publishedAt: NOW.toISOString(),
        publishedBy: 'lead',
        supersededBy: 'run-2',
        version: 2,
      });
      expect(payload().runs[0]).not.toHaveProperty('snapshot');
    });

    it('returns a run with its snapshot', async () => {
      store.requireRun.mockResolvedValue(run());
      await call('/runs/:id', 'get', { params: { id: 'run-1' } });
      expect(payload().run.snapshot).toEqual({ sections: [] });
    });

    it('saves the lead’s notes on a draft', async () => {
      store.setRunNotes.mockResolvedValue(run({ leadNotes: 'We paused deploys Tuesday.' }));
      await call('/runs/:id/notes', 'put', { params: { id: 'run-1' }, body: { leadNotes: 'We paused deploys Tuesday.' } });
      expect(store.setRunNotes).toHaveBeenCalledWith('acme', 'run-1', { leadNotes: 'We paused deploys Tuesday.' });
    });

    it('lets the lead DISMISS the stored AI draft (null only — a draft is never written here)', async () => {
      store.setRunNotes.mockResolvedValue(run());
      await call('/runs/:id/notes', 'put', { params: { id: 'run-1' }, body: { aiDraft: null } });
      expect(store.setRunNotes).toHaveBeenCalledWith('acme', 'run-1', { aiDraft: null });
      store.setRunNotes.mockClear();
      await call('/runs/:id/notes', 'put', { params: { id: 'run-1' }, body: { aiDraft: 'model text' } });
      expect(store.setRunNotes).not.toHaveBeenCalled();
    });

    it('returns the stored AI draft and the reason for a missing one', async () => {
      store.requireRun.mockResolvedValue(run({ aiDraft: null, aiDraftRefusal: { reason: 'over_quota', message: 'Over quota.' } }));
      await call('/runs/:id', 'get', { params: { id: 'run-1' } });
      expect(payload().run).toMatchObject({ aiDraft: null, aiDraftRefusal: { reason: 'over_quota', message: 'Over quota.' } });
    });

    it('rejects a notes body with anything else in it', async () => {
      await call('/runs/:id/notes', 'put', { params: { id: 'run-1' }, body: { leadNotes: 'x', status: 'published' } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.setRunNotes).not.toHaveBeenCalled();
    });
  });

  // ── Publishing ────────────────────────────────────────────────────────────

  describe('publishing', () => {
    it('audits a first publish and reports the deliverable count', async () => {
      store.publishRun.mockResolvedValue({ run: run({ status: 'published', publishedAt: NOW }), alreadyPublished: false });
      store.getDefinition.mockResolvedValue(definition({ recipients: ['rec-1', 'rec-2'] }));
      store.getRecipients.mockResolvedValue([recipient(), recipient({ id: 'rec-2', verifiedAt: null })]);
      store.deliverability.mockImplementation((r: any) => ({ deliverable: r.verifiedAt !== null }));
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(audit()).toMatchObject({
        action: 'reporting.report.published',
        details: { period: '2026-W37', version: 1, recipients: 1, pendingRecipients: 1 },
      });
      expect(payload().recipients).toEqual({ deliverable: 1, blocked: 1 });
    });

    it('refuses to publish a version a regenerate has already superseded', async () => {
      // v2 replaced v1; publishing v1 now would mail the numbers the lead corrected.
      // (Redeliver already refused a superseded run; publish did not.)
      store.requireRun.mockResolvedValue(run({ supersededBy: 'run-2' }));
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(store.publishRun).not.toHaveBeenCalled();
      expect(mockDeliver).not.toHaveBeenCalled();
      expect(lastRes.status).toHaveBeenCalledWith(409);
    });

    it('still answers a retried click on a superseded version that WAS published', async () => {
      store.requireRun.mockResolvedValue(run({ status: 'published', publishedAt: NOW, supersededBy: 'run-2' }));
      store.publishRun.mockResolvedValue({ run: run({ status: 'published', publishedAt: NOW, supersededBy: 'run-2' }), alreadyPublished: true });
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(payload().alreadyPublished).toBe(true);
      expect(mockDeliver).not.toHaveBeenCalled();
    });

    /**
     * The review-then-publish path is the default (autoSend off), and the scheduler
     * delivers only runs it auto-publishes itself — so a publish that did not hand the
     * run to delivery told the lead "N recipients will receive it" and sent nothing.
     */
    it('a real publish hands the run to deliver-and-record (which records + notifies)', async () => {
      const published = run({ status: 'published', publishedAt: NOW });
      const def = definition({ recipients: ['rec-1'] });
      store.publishRun.mockResolvedValue({ run: published, alreadyPublished: false });
      store.getDefinition.mockResolvedValue(def);
      store.getRecipients.mockResolvedValue([recipient()]);
      store.deliverability.mockReturnValue({ deliverable: true });
      mockDeliver.mockResolvedValue({ state: 'delivered' });
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      // Detached from the request: let the delivery promise settle.
      await new Promise((r) => setImmediate(r));
      expect(mockDeliver).toHaveBeenCalledWith(def, published);
    });

    it('a failed delivery never fails the publish that already landed', async () => {
      store.publishRun.mockResolvedValue({ run: run({ status: 'published' }), alreadyPublished: false });
      store.getDefinition.mockResolvedValue(definition());
      mockDeliver.mockResolvedValue({ state: 'failed' });
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      await new Promise((r) => setImmediate(r));
      expect(payload().alreadyPublished).toBe(false);
    });

    it('the run view returns the recorded DELIVERY outcome', async () => {
      const delivery = {
        state: 'failed',
        attempts: 1,
        attemptedAt: NOW.toISOString(),
        inApp: 1,
        email: { sent: 2, failed: 1, skipped: 0 },
        destinations: { delivered: 0, failed: 0 },
        emailAvailable: true,
        relayFailed: false,
        delivered: { recipientIds: ['rec-1', 'rec-2'], destinationIds: [] },
        notes: ['One recipient address has now bounced 3 times and will be skipped.'],
      };
      store.requireRun.mockResolvedValue(run({ status: 'published', publishedAt: NOW, delivery }));
      store.getRun.mockResolvedValue(run({ status: 'published', publishedAt: NOW, delivery }));
      await call('/runs/:id', 'get', { params: { id: 'run-1' } });
      expect(payload().run.delivery).toEqual(delivery);
    });

    describe('redeliver', () => {
      const failedDelivery = (over: Record<string, unknown> = {}) => ({
        state: 'failed',
        attempts: 1,
        attemptedAt: '2026-09-01T00:00:00.000Z',
        inApp: 1,
        email: { sent: 1, failed: 2, skipped: 0 },
        destinations: { delivered: 0, failed: 0 },
        emailAvailable: true,
        relayFailed: true,
        delivered: { recipientIds: ['rec-1'], destinationIds: [] },
        notes: [],
        ...over,
      });
      const published = (delivery: unknown) => run({ status: 'published', publishedAt: NOW, delivery });

      it('re-sends the SAME run to whoever the last attempt missed, audited as a redelivery (not a correction)', async () => {
        const prev = failedDelivery();
        const r = published(prev);
        const def = definition();
        store.requireRun.mockResolvedValue(r);
        store.getDefinition.mockResolvedValue(def);
        mockStartDelivery.mockResolvedValue({ finished: Promise.resolve({ state: 'delivered' }) });
        await call('/runs/:id/redeliver', 'post', { params: { id: 'run-1' }, userId: 'user-lead' });
        await new Promise((res2) => setImmediate(res2));
        expect(mockStartDelivery).toHaveBeenCalledWith(def, r, prev);
        expect(audit()).toMatchObject({
          action: 'reporting.report.redelivered',
          targetId: 'run-1',
          details: { version: 1, attempt: 2, alreadyDelivered: 1 },
        });
        expect(mockSendSuccess.mock.calls[0]?.[1]).toBe(202);
      });

      it('redelivers a run whose delivery never recorded (pod died before the first write)', async () => {
        store.requireRun.mockResolvedValue(published(null));
        store.getDefinition.mockResolvedValue(definition());
        await call('/runs/:id/redeliver', 'post', { params: { id: 'run-1' } });
        expect(mockStartDelivery).toHaveBeenCalledWith(expect.anything(), expect.anything(), null);
      });

      it.each([
        ['an unpublished run', run({ status: 'ready_for_review' })],
        ['a superseded run', run({ status: 'published', publishedAt: NOW, supersededBy: 'run-2' })],
        ['a delivery that reached everyone', published(failedDelivery({ state: 'delivered', email: { sent: 3, failed: 0, skipped: 0 }, relayFailed: false }))],
        ['a delivery still in flight', published(failedDelivery({ state: 'delivering', attemptedAt: new Date().toISOString() }))],
      ])('409s on %s', async (_label, r) => {
        store.requireRun.mockResolvedValue(r);
        store.getDefinition.mockResolvedValue(definition());
        await call('/runs/:id/redeliver', 'post', { params: { id: 'run-1' } });
        expect(lastRes.status).toHaveBeenCalledWith(409);
        expect(mockStartDelivery).not.toHaveBeenCalled();
        expect(mockRecordAudit).not.toHaveBeenCalled();
      });

      /**
       * Two redeliver clicks (or a redeliver racing the publish's own attempt) both
       * read "not delivering"; only the attempt that wins the claim may send. The
       * loser is told it is already in flight, and audits nothing.
       */
      it('409s when another attempt claimed the delivery first', async () => {
        store.requireRun.mockResolvedValue(published(failedDelivery()));
        store.getDefinition.mockResolvedValue(definition());
        mockStartDelivery.mockResolvedValue(null);
        await call('/runs/:id/redeliver', 'post', { params: { id: 'run-1' } });
        expect(lastRes.status).toHaveBeenCalledWith(409);
        expect(mockRecordAudit).not.toHaveBeenCalled();
      });

      it('a STALE delivering record (the attempt is presumed dead) may be redelivered', async () => {
        store.requireRun.mockResolvedValue(published(failedDelivery({ state: 'delivering', attemptedAt: '2026-01-01T00:00:00.000Z' })));
        store.getDefinition.mockResolvedValue(definition());
        await call('/runs/:id/redeliver', 'post', { params: { id: 'run-1' } });
        expect(mockStartDelivery).toHaveBeenCalledTimes(1);
      });
    });

    /**
     * A second version of an already-published period is a CORRECTION, and reads
     * differently in an audit trail: someone reviewing the history needs to see
     * that the numbers a manager acted on were superseded.
     */
    it('audits a later version as a REPUBLISH', async () => {
      store.publishRun.mockResolvedValue({ run: run({ version: 2, status: 'published' }), alreadyPublished: false });
      store.getDefinition.mockResolvedValue(definition());
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(audit().action).toBe('reporting.report.republished');
    });

    /** Two clicks, one audit event — and one set of deliveries. */
    it('audits nothing when the run was already published', async () => {
      store.publishRun.mockResolvedValue({ run: run({ status: 'published', publishedAt: NOW }), alreadyPublished: true });
      store.getDefinition.mockResolvedValue(definition());
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(mockRecordAudit).not.toHaveBeenCalled();
      expect(payload().alreadyPublished).toBe(true);
      await new Promise((r) => setImmediate(r));
      expect(mockDeliver).not.toHaveBeenCalled();
    });

    /** A lead who learns this after publishing learns it too late. */
    it('says plainly that a delivered copy cannot be recalled', async () => {
      store.publishRun.mockResolvedValue({ run: run({ status: 'published' }), alreadyPublished: false });
      store.getDefinition.mockResolvedValue(definition());
      await call('/runs/:id/publish', 'post', { params: { id: 'run-1' } });
      expect(payload().notice).toMatch(/cannot be recalled/);
      expect(payload().notice).toMatch(/does not pull back an email/);
    });
  });

  // ── AI summary ────────────────────────────────────────────────────────────

  describe('summary', () => {
    const draft = (body: Record<string, unknown>) =>
      call('/runs/:id/summary', 'post', { params: { id: 'run-1' }, body, user: { permissions: [], features: ['ai_generation'] } });

    beforeEach(() => {
      store.requireDefinition.mockResolvedValue(definition());
    });

    it('409s on a SUPERSEDED run without drafting: it can never be published', async () => {
      store.requireRun.mockResolvedValue(run({ supersededBy: 'run-2' }));
      await draft({ provider: 'openai' });
      expect(lastRes.status).toHaveBeenCalledWith(409);
      expect(mockAttachSummary).not.toHaveBeenCalled();
    });

    it('403s a rollup run for a caller whose reports:rollup was withdrawn, without drafting', async () => {
      store.requireRun.mockResolvedValue(run());
      store.requireDefinition.mockResolvedValue(definition({ scope: { kind: 'rollup' } }));
      await draft({ provider: 'openai' });
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(mockAttachSummary).not.toHaveBeenCalled();
    });

    it('drafts on the provider the body names', async () => {
      store.requireRun.mockResolvedValue(run());
      await draft({ provider: 'openai' });
      expect(mockAttachSummary).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'openai' }), expect.anything());
    });

    it('400s without a provider, with nothing drafted', async () => {
      store.requireRun.mockResolvedValue(run());
      await draft({});
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(mockAttachSummary).not.toHaveBeenCalled();
    });

    it('400s on a Platform model id: a report drafts on an org key only', async () => {
      store.requireRun.mockResolvedValue(run());
      await draft({ provider: 'platform-bedrock' });
      expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/saved key/), 'VALIDATION_ERROR');
      expect(mockAttachSummary).not.toHaveBeenCalled();
    });

    it('400s on a provider the org has no saved key for, naming it', async () => {
      store.requireRun.mockResolvedValue(run());
      await draft({ provider: 'google' });
      expect(mockSendBadRequest).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/no saved Google/), 'VALIDATION_ERROR');
      expect(mockAttachSummary).not.toHaveBeenCalled();
    });

    it('with no saved key at all, or AI switched off, the draft answers its own refusal (no_org_key / ai_disabled), not a 400', async () => {
      store.requireRun.mockResolvedValue(run());
      mockAccess.mockResolvedValueOnce({ aiEnabled: true, providers: [] });
      await draft({ provider: 'openai' });
      mockAccess.mockResolvedValueOnce({ aiEnabled: false, providers: ['anthropic'] });
      await draft({ provider: 'openai' });
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      expect(mockAttachSummary).toHaveBeenCalledTimes(2);
    });

    it('with the org\'s AI settings unreadable, the draft answers its own `unavailable` refusal (a 200), not an error', async () => {
      store.requireRun.mockResolvedValue(run());
      mockAccess.mockRejectedValueOnce(Object.assign(new Error('The organization\'s AI settings could not be read'), { name: 'AIConfigurationError', statusCode: 503 }));
      await expect(draft({ provider: 'openai' })).resolves.not.toThrow();
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      expect(mockAttachSummary).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'openai' }), expect.anything());
    });

    /** The store refuses the write after publish, but only AFTER the provider call. */
    it('409s on a published run WITHOUT drafting (no AI call, no aiCalls unit spent)', async () => {
      store.requireRun.mockResolvedValue(run({ status: 'published', publishedAt: NOW }));
      await call('/runs/:id/summary', 'post', { params: { id: 'run-1' }, body: { provider: 'openai' }, user: { permissions: [], features: ['ai_generation'] } });
      expect(lastRes.status).toHaveBeenCalledWith(409);
      expect(store.setRunNotes).not.toHaveBeenCalled();
      expect(mockRecordAudit).not.toHaveBeenCalled();
    });
  });

  // ── Share links ───────────────────────────────────────────────────────────

  describe('share links', () => {
    beforeEach(() => {
      store.requireRun.mockResolvedValue(run({ status: 'published' }));
      store.createShareLink.mockResolvedValue({ link: shareLink(), token: 'the-secret-token' });
    });

    it('lists a run’s links without any token', async () => {
      store.listShareLinks.mockResolvedValue([shareLink()]);
      await call('/runs/:id/links', 'get', { params: { id: 'run-1' } });
      expect(JSON.stringify(payload())).not.toContain('token');
    });

    /** A revoked or expiring link still has to read correctly in the manager list. */
    it('shapes a revoked link with its view history', async () => {
      store.listShareLinks.mockResolvedValue([shareLink({
        revokedAt: NOW,
        redactNames: true,
        viewCount: 4,
        lastViewedAt: NOW,
      })]);
      await call('/runs/:id/links', 'get', { params: { id: 'run-1' } });
      expect(payload().links[0]).toMatchObject({
        revokedAt: NOW.toISOString(),
        redactNames: true,
        viewCount: 4,
        lastViewedAt: NOW.toISOString(),
      });
    });

    it('mints a link, returning the token exactly once', async () => {
      await call('/runs/:id/links', 'post', { params: { id: 'run-1' }, body: {} });
      expect(payload().token).toBe('the-secret-token');
      expect(payload().notice).toMatch(/shown once/);
    });

    /**
     * BOTH gates are load-bearing: the lead's `reports:publish`, and the ADMIN's
     * decision that public links are allowed in this org at all. The policy
     * defaults off, so an org that never considered them cannot have one minted by
     * someone who assumed their permission was the whole answer.
     */
    it('refuses to mint a link when the org has sharing turned off', async () => {
      store.getReportPolicy.mockResolvedValue({ externalSharing: false, recipientDomains: null, requireApproval: true });
      await call('/runs/:id/links', 'post', { params: { id: 'run-1' }, body: {} });
      expect(store.createShareLink).not.toHaveBeenCalled();
      // An org-policy refusal: 403, like the rollup one, not a 400.
      expect(lastRes.status).toHaveBeenCalledWith(403);
      expect(mockSendBadRequest).not.toHaveBeenCalled();
      // Its own code: the org's policy, which no permission overrides.
      expect(lastRes.json.mock.calls[0][0]).toEqual(expect.objectContaining({ code: 'REPORT_SHARING_DISABLED' }));
      expect(JSON.stringify(lastRes.json.mock.calls[0][0])).toContain('turned off');
    });

    it('keeps the token out of the audit event', async () => {
      await call('/runs/:id/links', 'post', { params: { id: 'run-1' }, body: {} });
      expect(audit().action).toBe('reporting.report.link.created');
      expect(JSON.stringify(audit())).not.toContain('the-secret-token');
      expect(audit().details.expiresAt).toBeDefined();
    });

    it('rejects a window longer than the maximum', async () => {
      await call('/runs/:id/links', 'post', { params: { id: 'run-1' }, body: { ttlDays: 3650 } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.createShareLink).not.toHaveBeenCalled();
    });

    it('passes redactNames through when asked', async () => {
      await call('/runs/:id/links', 'post', { params: { id: 'run-1' }, body: { redactNames: true } });
      expect(store.createShareLink.mock.calls[0][0].redactNames).toBe(true);
    });

    it('revokes a link and records the views it had served', async () => {
      store.revokeShareLink.mockResolvedValue(shareLink({ revokedAt: NOW, viewCount: 7 }));
      await call('/links/:id', 'delete', { params: { id: 'link-1' } });
      expect(audit()).toMatchObject({ action: 'reporting.report.link.revoked', details: { viewCount: 7 } });
    });
  });

  // ── Recipients ────────────────────────────────────────────────────────────

  describe('recipients', () => {
    beforeEach(() => {
      store.upsertRecipient.mockResolvedValue({ recipient: recipient(), verificationToken: 'verify-me' });
      store.admitRecipient.mockReturnValue({ admitted: true, member: false, needsApproval: false });
      mockRecipientCheck.mockResolvedValue({ member: false });
    });

    it('lists recipients with their delivery state', async () => {
      store.listRecipients.mockResolvedValue([recipient({ verifiedAt: null })]);
      store.deliverability.mockReturnValue({ deliverable: false, reason: 'pending_verification' });
      await call('/recipients', 'get');
      expect(payload().recipients[0]).toMatchObject({ verified: false, deliverable: false, blockedReason: 'pending_verification' });
    });

    it('shapes a recipient with a display name and an approver', async () => {
      store.listRecipients.mockResolvedValue([recipient({ displayName: 'Dana Ng', approvedBy: 'admin-1' })]);
      await call('/recipients', 'get');
      expect(payload().recipients[0]).toMatchObject({
        displayName: 'Dana Ng',
        approvedBy: 'admin-1',
        verified: true,
        unsubscribed: false,
        deliverable: true,
      });
      expect(payload().recipients[0]).not.toHaveProperty('blockedReason');
    });

    it('refuses an address the org policy does not admit', async () => {
      store.admitRecipient.mockReturnValue({ admitted: false, reason: 'members only' });
      await call('/recipients', 'post', { body: { email: 'outsider@other.test' } });
      expect(store.upsertRecipient).not.toHaveBeenCalled();
      expect(mockSendBadRequest.mock.calls[0][1]).toBe('members only');
    });

    it('pre-verifies a member and asks for no confirmation', async () => {
      mockRecipientCheck.mockResolvedValue({ member: true });
      store.admitRecipient.mockReturnValue({ admitted: true, member: true, needsApproval: false });
      store.upsertRecipient.mockResolvedValue({ recipient: recipient() });
      await call('/recipients', 'post', { body: { email: 'member@acme.test' } });
      expect(store.upsertRecipient.mock.calls[0][0].preVerified).toBe(true);
      expect(payload().verificationToken).toBeUndefined();
    });

    /**
     * Platform unreachable ⇒ treated as NOT a member, so the address falls through
     * to the domain policy and still has to confirm by email. The other way round
     * would let an outage skip verification.
     */
    it('treats an unanswerable member check as not-a-member', async () => {
      mockRecipientCheck.mockResolvedValue(null);
      await call('/recipients', 'post', { body: { email: 'manager@acme.test' } });
      const members = store.admitRecipient.mock.calls[0][2] as Set<string>;
      expect(members.size).toBe(0);
    });

    it('holds an external address for approval when the org requires it', async () => {
      store.admitRecipient.mockReturnValue({ admitted: true, member: false, needsApproval: true });
      await call('/recipients', 'post', { body: { email: 'vp@partner.test' }, user: { permissions: ['reports:write'] } });
      expect(store.upsertRecipient.mock.calls[0][0].approvedBy).toBeNull();
      expect(payload().pendingApproval).toBe(true);
      expect(audit().details.pendingApproval).toBe(true);
    });

    /** Requiring an admin to approve the address they just typed is ceremony. */
    it('an admin adding the address approves it in the same step', async () => {
      store.admitRecipient.mockReturnValue({ admitted: true, member: false, needsApproval: true });
      await call('/recipients', 'post', {
        body: { email: 'vp@partner.test' },
        user: { permissions: ['reports:write', 'org_settings:write'] },
      });
      expect(store.upsertRecipient.mock.calls[0][0].approvedBy).toBe('user-lead');
      expect(payload().pendingApproval).toBe(false);
    });

    /**
     * The token in the RESPONSE let the lead who typed an address confirm it
     * themselves through the public verify route — double opt-in reduced to one
     * person. It goes to the address, and only there.
     */
    it('mails the confirmation to the address and never returns the token', async () => {
      mockSendConfirmation.mockResolvedValue(true);
      await call('/recipients', 'post', { body: { email: 'manager@acme.test' } });
      expect(mockSendConfirmation).toHaveBeenCalledWith('acme', 'manager@acme.test', 'verify-me');
      expect(JSON.stringify(payload())).not.toContain('verify-me');
      expect(payload().confirmationSent).toBe(true);
    });

    it('sends no confirmation for a pre-verified member', async () => {
      mockRecipientCheck.mockResolvedValue({ member: true });
      store.admitRecipient.mockReturnValue({ admitted: true, member: true, needsApproval: false });
      store.upsertRecipient.mockResolvedValue({ recipient: recipient() });
      await call('/recipients', 'post', { body: { email: 'member@acme.test' } });
      expect(mockSendConfirmation).not.toHaveBeenCalled();
      expect(payload().confirmationSent).toBe(false);
    });

    it('records the address in the audit event but never the token', async () => {
      await call('/recipients', 'post', { body: { email: 'manager@acme.test' } });
      expect(audit()).toMatchObject({ action: 'reporting.report.recipient.added', details: { email: 'manager@acme.test' } });
      expect(JSON.stringify(audit())).not.toContain('verify-me');
    });

    it('rejects a malformed address before any policy work', async () => {
      await call('/recipients', 'post', { body: { email: 'not-an-email' } });
      expect(store.getReportPolicy).not.toHaveBeenCalled();
      expect(store.upsertRecipient).not.toHaveBeenCalled();
    });

    it('resends a pending confirmation TO THE ADDRESS, not to the caller', async () => {
      mockSendConfirmation.mockResolvedValue(true);
      store.resendVerification.mockResolvedValue({ recipient: recipient({ verifiedAt: null }), token: 'fresh' });
      await call('/recipients/:id/resend', 'post', { params: { id: 'rec-1' } });
      expect(mockSendConfirmation).toHaveBeenCalledWith('acme', 'manager@acme.test', 'fresh');
      expect(JSON.stringify(payload())).not.toContain('fresh');
      expect(payload().confirmationSent).toBe(true);
    });

    it('rate-limits recipient additions and resends per org', () => {
      const add = layers('/recipients', 'post').map((l: any) => (l.handle as any).limiterOpts).find(Boolean);
      const resend = layers('/recipients/:id/resend', 'post').map((l: any) => (l.handle as any).limiterOpts).find(Boolean);
      expect(add).toMatchObject({ name: 'report-recipient-add', max: 30 });
      expect(resend).toMatchObject({ name: 'report-recipient-resend', max: 10 });
    });

    it('removes a recipient and records which address it was', async () => {
      store.getRecipients.mockResolvedValue([recipient()]);
      store.deleteRecipient.mockResolvedValue(undefined);
      await call('/recipients/:id', 'delete', { params: { id: 'rec-1' } });
      expect(audit()).toMatchObject({
        action: 'reporting.report.recipient.removed',
        details: { email: 'manager@acme.test' },
      });
    });
  });

  // ── Policy ────────────────────────────────────────────────────────────────

  describe('policy', () => {
    it('reads the org policy', async () => {
      await call('/policy', 'get');
      expect(payload().policy.externalSharing).toBe(true);
    });

    it('normalizes the configured domains', async () => {
      await call('/policy', 'put', { body: { recipientDomains: [' @Partner.TEST ', 'partner.test'] } });
      expect(store.setReportPolicy.mock.calls[0][1].recipientDomains).toEqual(['partner.test']);
    });

    it('can close the list back to members only', async () => {
      await call('/policy', 'put', { body: { recipientDomains: null } });
      expect(store.setReportPolicy.mock.calls[0][1].recipientDomains).toBeNull();
    });

    it('rejects an unknown policy field', async () => {
      await call('/policy', 'put', { body: { allowEverything: true } });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(store.setReportPolicy).not.toHaveBeenCalled();
    });

    it('audits the resulting policy', async () => {
      await call('/policy', 'put', { body: { externalSharing: true } });
      expect(audit()).toMatchObject({ action: 'reporting.report.policy.update', targetType: 'report-policy' });
    });

    /**
     * TURNING SHARING OFF MEANS THE LINKS ALREADY OUT THERE TOO. The read-time check
     * already stops them resolving; the revoke makes it permanent, so switching sharing
     * back on later cannot quietly re-open every link handed out before.
     */
    describe('turning external sharing off', () => {
      const audits = () => mockRecordAudit.mock.calls.map((c) => c[0] as any);

      it('revokes every live link in the org in the same request, and audits the count once', async () => {
        store.getReportPolicy
          .mockResolvedValueOnce({ externalSharing: true, recipientDomains: null, requireApproval: true })
          .mockResolvedValue({ externalSharing: false, recipientDomains: null, requireApproval: true });
        store.revokeAllShareLinks.mockResolvedValue(3);
        await call('/policy', 'put', { body: { externalSharing: false } });
        expect(store.revokeAllShareLinks).toHaveBeenCalledTimes(1);
        expect(store.revokeAllShareLinks).toHaveBeenCalledWith('acme', 'user-lead');
        const revoked = audits().filter((a) => a.action === 'reporting.report.link.revoked');
        expect(revoked).toHaveLength(1);
        expect(revoked[0]).toMatchObject({
          orgId: 'acme',
          targetType: 'report-policy',
          targetId: 'acme',
          details: { reason: 'external_sharing_disabled', count: 3 },
        });
        expect(payload().revokedLinks).toBe(3);
      });

      it('does not revoke (or revive) anything when sharing is turned back ON', async () => {
        store.getReportPolicy
          .mockResolvedValueOnce({ externalSharing: false, recipientDomains: null, requireApproval: true })
          .mockResolvedValue({ externalSharing: true, recipientDomains: null, requireApproval: true });
        await call('/policy', 'put', { body: { externalSharing: true } });
        expect(store.revokeAllShareLinks).not.toHaveBeenCalled();
        // No un-revoke exists to call: re-enabling only allows NEW links.
        expect(audits().map((a) => a.action)).toEqual(['reporting.report.policy.update']);
      });

      it('does nothing to links when sharing was already off, or another field changed', async () => {
        store.getReportPolicy.mockResolvedValue({ externalSharing: false, recipientDomains: null, requireApproval: true });
        await call('/policy', 'put', { body: { externalSharing: false } });
        await call('/policy', 'put', { body: { requireApproval: false } });
        expect(store.revokeAllShareLinks).not.toHaveBeenCalled();
      });
    });

  });

  // ── The permission split, asserted on the MOUNTED chain ───────────────────

  /**
   * A permission gate that is merely documented is not a gate. This reads the
   * mounted middleware of every route and pins which permission it carries — the
   * three-way split is the feature's authorization model, so a route silently
   * mounted on the wrong one (or on none) has to fail here.
   *
   * `/policy` is `org_settings:write` on purpose: a lead must not be able to widen their
   * own audience.
   */
  describe('permission wiring', () => {
    const mounted = (path: string, method: string): string[] =>
      layers(path, method)
        .map((l: any) => (l.handle as any).__permission)
        .filter((p: unknown): p is string => typeof p === 'string');

    it.each([
      ['/definitions', 'get', 'reports:read'],
      ['/definitions', 'post', 'reports:write'],
      ['/definitions/:id', 'get', 'reports:read'],
      ['/definitions/:id', 'put', 'reports:write'],
      ['/definitions/:id', 'delete', 'reports:write'],
      ['/definitions/:id/transfer', 'post', 'reports:write'],
      ['/definitions/:id/runs', 'get', 'reports:read'],
      ['/definitions/:id/runs', 'post', 'reports:write'],
      ['/runs/:id', 'get', 'reports:read'],
      ['/runs/:id/digest', 'get', 'reports:read'],
      ['/runs/:id/notes', 'put', 'reports:write'],
      ['/runs/:id/publish', 'post', 'reports:publish'],
      ['/runs/:id/redeliver', 'post', 'reports:publish'],
      ['/runs/:id/links', 'get', 'reports:read'],
      ['/runs/:id/links', 'post', 'reports:publish'],
      ['/links/:id', 'delete', 'reports:publish'],
      ['/recipients', 'get', 'reports:read'],
      ['/recipients', 'post', 'reports:write'],
      ['/recipients/:id/resend', 'post', 'reports:write'],
      ['/recipients/:id', 'delete', 'reports:write'],
      ['/policy', 'get', 'reports:read'],
      ['/policy', 'put', 'org_settings:write'],
      ['/usage', 'get', 'reports:read'],
    ])('%s %s is gated on %s', (path, method, permission) => {
      expect(mounted(path, method)).toEqual([permission]);
    });

    /**
     * Publishing and link-minting are the only routes that put numbers OUTSIDE the
     * platform (redeliver re-sends a published run), and they are the only ones on
     * `reports:publish`. A lead can be allowed to build reports without being
     * allowed to send them out, which is only true while this list stays exactly
     * these four.
     */
    it('only the outward-facing routes carry reports:publish', () => {
      const shareRoutes = router.stack
        .filter((l: any) => l.route)
        .flatMap((l: any) => Object.keys(l.route.methods).map((m) => [l.route.path, m] as const))
        .filter(([path, method]: readonly [string, string]) => mounted(path, method).includes('reports:publish'))
        .map(([path, method]: readonly [string, string]) => `${method.toUpperCase()} ${path}`)
        .sort();
      expect(shareRoutes).toEqual([
        'DELETE /links/:id',
        'POST /runs/:id/links',
        'POST /runs/:id/publish',
        'POST /runs/:id/redeliver',
      ]);
    });

    it('every route carries exactly one permission gate', () => {
      const ungated = router.stack
        .filter((l: any) => l.route)
        .flatMap((l: any) => Object.keys(l.route.methods).map((m) => [l.route.path, m] as const))
        .filter(([path, method]: readonly [string, string]) => mounted(path, method).length !== 1)
        .map(([path, method]: readonly [string, string]) => `${method.toUpperCase()} ${path}`);
      expect(ungated).toEqual([]);
    });
  });

  // ── Storage usage ────────────────────────────────────────────────────────

  describe('GET /usage', () => {
    /** Drive the whole route stack — the permission gate included — like express. */
    const drive = async (req: any) => {
      const r = res();
      const stack = layers('/usage', 'get');
      if (stack.length === 0) throw new Error('No GET /usage');
      let i = 0;
      const next = async (): Promise<void> => { if (i < stack.length) await stack[i++].handle(req, r, next); };
      await next();
      return r;
    };
    const usage = { definitions: 2, runs: 5, snapshotBytes: 12_345, activeShareLinks: 1, oldestRunAt: '2026-01-15T00:00:00.000Z' };

    it('403s a caller without reports:read and never queries', async () => {
      const r = await drive({ params: {}, query: {}, headers: {}, user: { permissions: ['reports:publish'] } });
      expect(r.status).toHaveBeenCalledWith(403);
      expect(store.storageUsage).not.toHaveBeenCalled();
    });

    it('returns the caller org\'s totals, uncached', async () => {
      store.storageUsage.mockResolvedValue(usage);
      await drive({ params: {}, query: {}, headers: {}, user: { permissions: ['reports:read'] } });
      expect(store.storageUsage).toHaveBeenCalledWith('acme');
      expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, usage);
      expect(headers.get('Cache-Control')).toBe('private, no-store');
    });
  });

  // ── The member's PDF ──────────────────────────────────────────────────────

  describe('GET /runs/:id/digest', () => {
    const digest = (req: any = {}) => call('/runs/:id/digest', 'get', { params: { id: 'run-1' }, ...req });

    it('reads the run in the caller\'s org and answers with its digest, writing nothing', async () => {
      store.requireRun.mockResolvedValue(run({
        status: 'published',
        leadNotes: 'Ping the lead',
        aiDraft: 'A draft',
        snapshot: {
          sections: [{ id: 'success_rate', title: 'Success rate', state: 'ok', headline: { label: 'Success rate', value: 91, unit: '%' }, current: [{ pipelineName: 'payments-api' }] }],
          notes: [{ code: 'low_sample', sectionId: 'success_rate', message: 'payments-api has 3 runs' }],
        },
      }));
      await digest();
      expect(store.requireRun).toHaveBeenCalledWith('acme', 'run-1');
      expect(mockSendSuccess.mock.calls[0]?.[1]).toBe(200);
      expect(payload().digest).toMatchObject({
        runId: 'run-1',
        definitionId: 'def-1',
        status: 'published',
        sections: [{ id: 'success_rate', state: 'ok', headline: { value: 91 }, sample: 'low', notes: ['low_sample'] }],
      });
      expect(JSON.stringify(payload())).not.toMatch(/payments-api|Ping the lead|A draft/);
      expect(mockRecordAudit).not.toHaveBeenCalled();
      for (const write of ['createRun', 'completeRun', 'failRun', 'setRunNotes', 'publishRun', 'recordDelivery', 'supersedeEarlierVersions']) {
        expect(store[write as keyof typeof store]).not.toHaveBeenCalled();
      }
    });

    it('a failed run answers 200 with its status and no sections, never the failure text', async () => {
      store.requireRun.mockResolvedValue(run({ status: 'failed', snapshot: null, failureReason: 'stack trace here' }));
      await digest();
      expect(mockSendSuccess.mock.calls[0]?.[1]).toBe(200);
      expect(payload().digest).toMatchObject({ status: 'failed', sections: [] });
      expect(JSON.stringify(payload())).not.toContain('stack trace here');
    });

    it('a run of another org is not found (the store pins the org)', async () => {
      store.requireRun.mockRejectedValue(Object.assign(new Error('Report run not found'), { statusCode: 404 }));
      await expect(digest()).rejects.toThrow('Report run not found');
      expect(mockSendSuccess).not.toHaveBeenCalled();
    });
  });

  describe('GET /runs/:id/pdf', () => {
    const pdf = (req: any = {}) => call('/runs/:id/pdf', 'get', { params: { id: 'run-1' }, ...req });

    beforeEach(() => {
      store.requireRun.mockResolvedValue(run({ snapshot: { sections: [], notes: [], methodology: 'm', generatedAt: NOW.toISOString() } }));
      store.getDefinition.mockResolvedValue(definition());
    });

    // A render is a Chromium launch out of a process-wide pool of a few slots, so
    // one org's member must not be able to hold every slot (the public link has
    // its own, tighter bucket for the same reason).
    it('rate-limits member PDF renders per org', () => {
      const limiter = layers('/runs/:id/pdf', 'get')
        .map((l: any) => (l.handle as any).limiterOpts)
        .find(Boolean);
      expect(limiter).toMatchObject({ name: 'report-pdf', max: 10, windowMs: 60_000 });
    });

    it('serves the file, named after the report and its period', async () => {
      await pdf();
      expect(headers.get('Content-Type')).toBe('application/pdf');
      // Filed next to last month's, so the name has to be readable rather than a uuid.
      expect(headers.get('Content-Disposition')).toContain('Weekly_delivery_2026-W37.pdf');
      expect(lastRes.status).toHaveBeenCalledWith(200);
      expect(lastRes.end).toHaveBeenCalled();
    });

    it('sanitizes a report name that would otherwise break the header', async () => {
      store.getDefinition.mockResolvedValue(definition({ name: 'Q3 "review"\r\nSet-Cookie: x=1' }));
      await pdf();
      const disposition = headers.get('Content-Disposition') ?? '';
      // What matters is that nothing can ESCAPE the quoted file name: a CRLF would split
      // the response into a second header, and a bare quote would end the parameter early.
      // The words that remain are inert text inside the quotes — `Set-Cookie` surviving as
      // part of a file name is not a header.
      expect(disposition).not.toMatch(/[\r\n]/);
      expect(disposition).toBe('attachment; filename="Q3__review___Set-Cookie__x_1_2026-W37.pdf"');
      // One opening and one closing quote, and none in between.
      expect((disposition.match(/"/g) ?? [])).toHaveLength(2);
    });

    it('NEVER prints the unreviewed AI draft — the lead\'s saved notes are the approved narrative', async () => {
      store.requireRun.mockResolvedValue(run({
        aiDraft: 'Success rate held at 91% across the period.',
        leadNotes: 'We paused deploys for the migration.',
        snapshot: { sections: [], notes: [], methodology: 'm', generatedAt: NOW.toISOString() },
      }));
      await pdf();
      expect(renderedWith[0]?.executiveSummary).toBeUndefined();
      expect(mockRenderPdf.mock.calls[0]?.[0] as string).not.toContain('Success rate held at 91%');
      expect(mockRenderPdf.mock.calls[0]?.[0] as string).toContain('We paused deploys for the migration.');
    });

    it('does not mark an internal copy as redacted, because nothing was', async () => {
      await pdf();
      expect(renderedWith[0]?.namesRedacted).toBeUndefined();
      expect(mockRenderPdf.mock.calls[0]?.[0] as string).not.toMatch(/names have been replaced/i);
    });

    it('states no link expiry, because an internal download came from no link', async () => {
      await pdf();
      expect(renderedWith[0]?.expiresAt).toBeUndefined();
    });

    it('renders an UNPUBLISHED run too — a lead previews before publishing', async () => {
      store.requireRun.mockResolvedValue(run({ status: 'ready_for_review', publishedAt: null }));
      await pdf();
      expect(lastRes.status).toHaveBeenCalledWith(200);
    });

    it('refuses a run with no snapshot (failed, or still composing) instead of serving an empty report', async () => {
      // renderReportHtml reads a null snapshot as "no sections", so this used to
      // download a 200 PDF titled as the report with nothing in it — a failed
      // compose passed off as a report with no numbers.
      store.requireRun.mockResolvedValue(run({ status: 'failed', snapshot: null, failureReason: 'The report could not be computed for this period.' }));
      await pdf();
      expect(mockRenderPdf).not.toHaveBeenCalled();
      expect(lastRes.status).toHaveBeenCalledWith(409);
    });

    it('answers 503 when the instance has no renderer, without asking it to render', async () => {
      mockPdfAvailable.mockResolvedValue(false);
      await pdf();
      expect(mockRenderPdf).not.toHaveBeenCalled();
    });

    it('answers 429 when the renderer is busy', async () => {
      mockRenderPdf.mockResolvedValue({ ok: false, reason: 'busy', message: 'busy' });
      await pdf();
      expect(lastRes.end).not.toHaveBeenCalled();
    });

    it('falls back to a generic title when the definition is gone', async () => {
      // A run outlives a deleted definition, and a download of it must not 500.
      store.getDefinition.mockResolvedValue(null);
      await pdf();
      expect(lastRes.status).toHaveBeenCalledWith(200);
      expect(renderedWith[0]?.title).toBe('Delivery report');
    });

    it('reads the run through the tenant-scoped store, so another org cannot fetch it', async () => {
      await pdf();
      expect(store.requireRun).toHaveBeenCalledWith('acme', 'run-1');
    });
  });
});
