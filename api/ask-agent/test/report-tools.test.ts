// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * propose_report and list_reports (tools/reports.ts): what the draft fixes, how
 * named recipients, pipelines and projects resolve, the duplicate check, each read
 * failure, when each tool is offered and what a draft needs to be applied — and
 * that no address, note, draft text or token ever reaches a result.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { buildReportDefinitionRequest, reportDefinitionBody, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

import { aiCoreWithIdentityTool, FULL_PROFILE, harnessDeps, type ToolEntry } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools, hiddenTools } = await import('../src/services/agent-tools.js');
const { DownstreamError, PeerTransportError } = await import('../src/services/downstream-error.js');
const { LINK } = await import('../src/services/tools/shapes.js');
const { reportTools } = await import('../src/services/tools/reports.js');

const OWN_USER = 'user-own';
const DEF_ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';
const RUN_ID = '1c7a9f3b-5d2e-4f8b-8c4a-3e6d9b2f7a51';
/** Values that must never appear in a result. */
const EMAIL = 'lead.person@example.com';
const NOTE = 'lead-note-canary-x1';
const DRAFT_TEXT = 'ai-draft-canary-x2';
const TOKEN = `tok_${'x'.repeat(24)}`;

type Routes = Array<[RegExp, unknown]>;

function recipient(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'rcp-1', email: EMAIL, displayName: 'Dana Lead', verified: true, unsubscribed: false, bounceCount: 0, approvedBy: 'u', deliverable: true, createdAt: 'T', ...over };
}

function definition(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: DEF_ID,
    name: 'Weekly Delivery',
    template: 'weekly_delivery',
    sections: ['dora'],
    cadence: 'weekly',
    timezone: 'UTC',
    weekStart: 'monday',
    scope: { kind: 'projects', projects: ['checkout', 'payments'] },
    recipients: ['rcp-1', 'rcp-2'],
    autoSend: false,
    aiProvider: 'anthropic',
    isActive: true,
    pausedReason: null,
    ownerId: OWN_USER,
    nextRunAt: '2026-12-21T09:00:00.000Z',
    lastRunAt: '2026-12-14T09:00:00.000Z',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: 'T',
    ...over,
  };
}

function reportRun(i: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: i === 0 ? RUN_ID : `run-${i}`,
    definitionId: DEF_ID,
    periodStart: 'T',
    periodEnd: 'T',
    periodLabel: `2026-W${50 - i}`,
    version: 1,
    status: 'published',
    leadNotes: NOTE,
    aiDraft: { text: DRAFT_TEXT },
    aiDraftRefusal: null,
    failureReason: `build error ${TOKEN}`,
    publishedAt: '2026-12-15T00:00:00.000Z',
    publishedBy: 'u',
    supersededBy: null,
    delivery: { state: 'delivered', delivered: { recipientIds: ['rcp-1'] }, notes: [EMAIL] },
    createdAt: 'T',
    shareToken: TOKEN,
    ...over,
  };
}

interface Setup {
  reporting?: Routes;
  pipeline?: Routes;
  profile?: Record<string, unknown>;
  holds?: (p: string) => boolean;
}

/** A client answering by path; a value that is an Error is thrown. */
function client(routes: Routes = []) {
  const get = jest.fn<AnyFn>(async (path: string) => {
    const hit = routes.find(([re]) => re.test(path));
    if (!hit) throw new DownstreamError(`GET ${path} -> 404`, 404);
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  });
  return { get, post: jest.fn<AnyFn>() };
}

function setup(s: Setup = {}) {
  const clients = {
    pipeline: client(s.pipeline),
    plugin: client(),
    platform: client(),
    opsCenter: client(),
    compliance: client(),
    reporting: client(s.reporting),
    quota: client(),
    billing: client(),
  };
  const deps = { ...harnessDeps(clients, s.profile ?? FULL_PROFILE), userId: OWN_USER, ...(s.holds ? { holdsPermission: s.holds } : {}) };
  const tools = buildAgentTools(deps as never) as unknown as Record<string, ToolEntry>;
  const run = async (name: string, input: Record<string, unknown>) => {
    const entry = tools[name]!;
    const parsed = entry.inputSchema.parse(input);
    return (await entry.execute(parsed, {})) as Record<string, unknown>;
  };
  return { clients, tools, run };
}

const DEFINITIONS = /^\/reports\/stakeholder\/definitions$/;
const RECIPIENTS = /^\/reports\/stakeholder\/recipients$/;
const RUNS = /^\/reports\/stakeholder\/definitions\/[^/]+\/runs$/;
const PIPELINES = /^\/pipelines\?/;

const defsReply = (rows: unknown[]) => ({ data: { definitions: rows } });
const BASE: Routes = [[DEFINITIONS, defsReply([definition()])], [RECIPIENTS, { data: { recipients: [recipient()] } }]];

const PIPELINE_ROWS = {
  data: {
    pipelines: [
      { id: 'p1', orgId: 'org-1', pipelineName: 'checkout-api', project: 'checkout' },
      { id: 'p2', orgId: 'org-1', pipelineName: 'checkout-web', project: 'checkout' },
      { id: 'p3', orgId: 'org-1', pipelineName: 'payments-svc', project: 'payments' },
      { id: 'p4', orgId: 'org-parent', pipelineName: 'parent-pipe', project: 'parent-project' },
      { id: 'p5', orgId: SYSTEM_ORG_ID, pipelineName: 'sample-pipe', project: 'sample-project' },
    ],
    pagination: { hasMore: false },
  },
};

const NO_STAKEHOLDER = { ...FULL_PROFILE, isSuperAdmin: false, features: [], permissions: ['reports:read', 'reports:write'] };
const STAKEHOLDER_ONLY = { ...FULL_PROFILE, isSuperAdmin: false, features: ['stakeholder_reports'], permissions: ['reports:read'] };

describe('propose_report — the draft', () => {
  it('drafts the definition: template cadence, template sections, auto-send off, AI summary off, the commit route', async () => {
    const { run } = setup({ reporting: BASE });
    const out = await run('propose_report', { name: '  Monthly health  ', template: 'monthly_health', scope: { kind: 'org' } });
    expect(out.error).toBeUndefined();
    expect(out).toMatchObject({
      kind: 'report',
      draft: { name: 'Monthly health', template: 'monthly_health', cadence: 'monthly', sections: [], scope: { kind: 'org' }, recipientIds: [] },
      recipients: [],
      commit: { service: 'reporting', method: 'POST', path: '/reports/stakeholder/definitions', permission: 'reports:write' },
      refusedFields: [],
      provenance: { proposedBy: 'ask-agent' },
    });
    const draft = out.draft as Record<string, unknown>;
    expect(draft).not.toHaveProperty('timezone');
    expect(draft).not.toHaveProperty('weekStart');
    expect(draft).not.toHaveProperty('autoSend');
    expect(draft).not.toHaveProperty('aiProvider');
    const body = buildReportDefinitionRequest(draft as never);
    expect(body).toMatchObject({ autoSend: false, aiProvider: null });
    expect(reportDefinitionBody.safeParse(body).success).toBe(true);
    expect(String(out.description)).toMatch(/reviews each run before it is sent/);
    expect(String(out.description)).toMatch(/AI summary is off/);
    expect(String(out.description)).toMatch(/Slack\/Teams/);
    expect((out.notices as string[]).join(' ')).toMatch(/organization's default/);
  });

  it('keeps a cadence override, the named sections, timezone and week start', async () => {
    const { run } = setup({ reporting: BASE });
    const out = await run('propose_report', {
      name: 'Exec',
      template: 'weekly_delivery',
      cadence: 'quarterly',
      sections: ['dora', 'dora'],
      scope: { kind: 'org' },
      timezone: 'Europe/Berlin',
      weekStart: 'sunday',
    });
    expect(out.draft).toMatchObject({ cadence: 'quarterly', sections: ['dora'], timezone: 'Europe/Berlin', weekStart: 'sunday' });
    expect(reportDefinitionBody.safeParse(buildReportDefinitionRequest(out.draft as never)).success).toBe(true);
  });

  it('refuses a timezone the server would refuse, before reading anything', async () => {
    const { run, clients } = setup({ reporting: BASE });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, timezone: 'Mars/Olympus' });
    expect(out).toMatchObject({ kind: 'report', error: expect.stringContaining('timezone') });
    expect(clients.reporting.get).not.toHaveBeenCalled();
  });

  it('refuses a blank report name, scope name or recipient in the schema, as the create route does', () => {
    const schema = setup().tools.propose_report!.inputSchema;
    const base = { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' } };
    expect(schema.safeParse({ ...base, name: '   ' }).success).toBe(false);
    expect(schema.safeParse({ ...base, scope: { kind: 'projects', names: ['  '] } }).success).toBe(false);
    expect(schema.safeParse({ ...base, recipients: ['\t'] }).success).toBe(false);
  });

  it('refuses an unknown section in the schema', () => {
    const { tools } = setup();
    expect(tools.propose_report!.inputSchema.safeParse({ name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, sections: ['nope'] }).success).toBe(false);
  });

  it('marks a section locked when the org holds neither its feature nor the add-on that covers it, and keeps it in the draft', async () => {
    // Called on the module itself: the tool is only OFFERED with stakeholder_reports,
    // which covers every gated section, so a locked section needs both features absent.
    const profile = { ...FULL_PROFILE, isSuperAdmin: false, features: [], permissions: ['reports:write'] };
    const deps = { ...setup().clients, ...harnessDeps({ ...setup().clients, reporting: client(BASE) }, profile), userId: OWN_USER };
    const tools = reportTools(deps as never) as unknown as Record<string, ToolEntry>;
    const out = (await tools.propose_report!.execute({ name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, sections: ['dora'] }, {})) as Record<string, unknown>;
    expect(out.lockedSections).toEqual(['dora']);
    expect(out.draft).toMatchObject({ sections: ['dora'] });
    expect((out.notices as string[]).join(' ')).toMatch(/locked/);
  });

  it('a superadmin\'s draft is locked by the ORG\'s features, as the report renders it, not by the caller\'s bypass', async () => {
    const profile = { ...FULL_PROFILE, isSuperAdmin: true, features: [] };
    const out = await setup({ reporting: BASE, profile }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, sections: ['dora'] });
    expect(out.lockedSections).toEqual(['dora']);
  });

  it('an org with the add-on (as every caller offered the tool has) sees no section locked, and no locked notice', async () => {
    const profile = { ...FULL_PROFILE, isSuperAdmin: false, features: ['stakeholder_reports'], permissions: ['reports:write'] };
    const out = await setup({ reporting: BASE, profile }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, sections: ['dora'] });
    expect(out.lockedSections).toEqual([]);
    expect((out.notices as string[]).join(' ')).not.toMatch(/locked/);
  });
});

describe('propose_report — recipients', () => {
  it('resolves names to recipient ids and shows display names, never an address', async () => {
    const { run, clients } = setup({ reporting: [[DEFINITIONS, defsReply([])], [RECIPIENTS, { data: { recipients: [recipient(), recipient({ id: 'rcp-2', displayName: 'Sam', email: 'sam@example.com' })] } }]] });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['dana lead', 'SAM@example.com'] });
    expect(out.error).toBeUndefined();
    expect(out.draft).toMatchObject({ recipientIds: ['rcp-1', 'rcp-2'] });
    expect(out.recipients).toEqual([{ id: 'rcp-1', name: 'Dana Lead' }, { id: 'rcp-2', name: 'Sam' }]);
    expect(JSON.stringify(out)).not.toMatch(/@example\.com/);
    expect(clients.reporting.get.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['/reports/stakeholder/recipients', '/reports/stakeholder/definitions']));
  });

  it('declines an unknown recipient, naming it in the error only (the whole draft is declined, so nothing is "left out"), with no address', async () => {
    const { run } = setup({ reporting: BASE });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['nobody@example.com'] });
    expect(out).toMatchObject({ kind: 'report', error: expect.stringContaining('recipient') });
    expect(out.error).toContain('not one of your organization');
    expect(out.refusedFields).toEqual([]);
    expect(JSON.stringify(out)).not.toMatch(/@example\.com/);
  });

  it('refuses a recipient who has not confirmed yet: "awaiting confirmation"', async () => {
    const { run } = setup({ reporting: [[DEFINITIONS, defsReply([])], [RECIPIENTS, { data: { recipients: [recipient({ verified: false, deliverable: false, blockedReason: 'pending_verification' })] } }]] });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['Dana Lead'] });
    expect(out.error).toBeDefined();
    expect(out.error).toContain('awaiting confirmation');
    expect(out.refusedFields).toEqual([]);
    expect(JSON.stringify(out)).not.toContain(EMAIL);
  });

  it('refuses a recipient awaiting admin approval, or one the route does not call deliverable (fails closed)', async () => {
    const recipients = [
      recipient({ id: 'rcp-a', displayName: 'Ann', deliverable: false, blockedReason: 'pending_approval', approvedBy: null }),
      recipient({ id: 'rcp-b', displayName: 'Bo', deliverable: undefined }),
    ];
    const out = await setup({ reporting: [[DEFINITIONS, defsReply([])], [RECIPIENTS, { data: { recipients } }]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['Ann', 'Bo'] });
    expect(out.error).toMatch(/"Ann" \(awaiting admin approval\); recipients: "Bo" \(not deliverable\)/);
    expect(out.refusedFields).toEqual([]);
  });

  it('an unsubscribed recipient who never confirmed reads as unsubscribed: the route\'s verdict, not a re-derivation', async () => {
    const r = recipient({ verified: false, unsubscribed: true, deliverable: false, blockedReason: 'unsubscribed' });
    const out = await setup({ reporting: [[DEFINITIONS, defsReply([])], [RECIPIENTS, { data: { recipients: [r] } }]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['Dana Lead'] });
    expect(out.error).toContain('"Dana Lead" (unsubscribed)');
    expect(out.error).not.toContain('awaiting confirmation');
  });

  it('never names a recipient whose display name is an address', async () => {
    const { run } = setup({ reporting: [[DEFINITIONS, defsReply([])], [RECIPIENTS, { data: { recipients: [recipient({ displayName: EMAIL })] } }]] });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['rcp-1'] });
    expect(out.error).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain(EMAIL);
  });
});

describe('propose_report — scope', () => {
  it('maps pipeline names to their projects and de-duplicates; reads only own-org pipelines', async () => {
    const { run, clients } = setup({ reporting: BASE, pipeline: [[PIPELINES, PIPELINE_ROWS]] });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['checkout-api', 'checkout-web', 'payments'] } });
    expect(out.error).toBeUndefined();
    expect(out.draft).toMatchObject({ scope: { kind: 'projects', projects: ['checkout', 'payments'] } });
    expect(clients.pipeline.get.mock.calls[0]![0]).toMatch(/^\/pipelines\?limit=\d+&fields=orgId,pipelineName,project$/);
  });

  it('refuses a name that matches no pipeline or project (a parent org\'s included)', async () => {
    const { run } = setup({ reporting: BASE, pipeline: [[PIPELINES, PIPELINE_ROWS]] });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['checkout', 'parent-pipe'] } });
    expect(out.error).toBeDefined();
    expect(out.error).toContain('"parent-pipe" (no pipeline or project');
    expect(out.error).not.toContain('"checkout" (');
    expect(out.refusedFields).toEqual([]);
  });

  it('drops the platform\'s sample pipelines too', async () => {
    const out = await setup({ reporting: BASE, pipeline: [[PIPELINES, PIPELINE_ROWS]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['sample-pipe', 'sample-project'] } });
    expect(out.error).toContain('"sample-pipe" (no pipeline or project');
    expect(out.error).toContain('"sample-project" (no pipeline or project');
  });

  it('refuses a name that resolves to more than one project rather than picking one', async () => {
    const pipelines = [
      { orgId: 'org-1', pipelineName: 'api', project: 'checkout' },
      { orgId: 'org-1', pipelineName: 'api', project: 'payments' },
      { orgId: 'org-1', pipelineName: 'checkout', project: 'storefront' },
    ];
    const rows = { data: { pipelines, pagination: { hasMore: false } } };
    const out = await setup({ reporting: BASE, pipeline: [[PIPELINES, rows]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['api', 'checkout'] } });
    expect(out.error).toContain('"api" (matches pipelines in more than one project');
    expect(out.error).toContain('"checkout" (matches pipelines in more than one project');
  });

  it('says the pipeline list was cut when a name is missing from a partial read', async () => {
    const rows = { data: { pipelines: PIPELINE_ROWS.data.pipelines, pagination: { hasMore: true } } };
    const out = await setup({ reporting: BASE, pipeline: [[PIPELINES, rows]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['elsewhere'] } });
    expect(out.error).toMatch(/"elsewhere" \(no pipeline or project of your organization by that name in the first \d+ pipelines read\)/);
  });

  it('a refusal of both recipients and scope names says why for each', async () => {
    const out = await setup({ reporting: BASE, pipeline: [[PIPELINES, PIPELINE_ROWS]] })
      .run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['nowhere'] }, recipients: ['Nobody'] });
    expect(out.error).toMatch(/recipients cannot receive/);
    expect(out.error).toMatch(/scope names/);
  });

  it('declines scope names for an org or rollup report, before reading anything', async () => {
    for (const kind of ['org', 'rollup']) {
      const { run, clients } = setup({ reporting: BASE });
      const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind, names: ['checkout'] } });
      expect(out.error).toMatch(/only used for a projects scope/);
      expect(clients.reporting.get).not.toHaveBeenCalled();
    }
  });

  it('a projects scope needs names', async () => {
    const out = await setup({ reporting: BASE }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects' } });
    expect(out.error).toMatch(/pipelines or projects/);
  });

  it('a rollup draft commits under reports:rollup, and appliable lists reports:write AND reports:rollup when both are missing', async () => {
    const { run } = setup({ reporting: BASE, holds: () => false });
    const out = await run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'rollup' } });
    expect(out.commit).toMatchObject({ permission: 'reports:rollup' });
    expect(out.appliable).toEqual({ ok: false, requires: ['reports:write', 'reports:rollup'], missing: ['reports:write', 'reports:rollup'] });
    const holder = await setup({ reporting: BASE, holds: (p) => p === 'reports:write' }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'rollup' } });
    expect(holder.appliable).toMatchObject({ ok: false, missing: ['reports:rollup'] });
  });

  it('an org draft needs only reports:write', async () => {
    const out = await setup({ reporting: BASE, holds: () => false }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(out.appliable).toEqual({ ok: false, requires: ['reports:write'], missing: ['reports:write'] });
  });
});

describe('propose_report — duplicates', () => {
  it('declines a name an existing report has, trimmed and case-insensitively, without echoing any stored name', async () => {
    const { run } = setup({ reporting: [[DEFINITIONS, defsReply([definition({ name: '  weekly DELIVERY ' }), definition({ id: 'other', name: 'Secret Board Pack' })])]] });
    const out = await run('propose_report', { name: 'Weekly delivery', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(out).toMatchObject({ kind: 'report', error: expect.stringContaining('already') });
    expect(JSON.stringify(out)).not.toContain('Secret Board Pack');
  });

  it('folds Unicode width, case (ß as ss) and runs of spaces before comparing', async () => {
    const stored = [definition({ name: 'Ｗｅｅｋｌｙ  Delivery' }), definition({ id: 'd2', name: 'Strasse report' })];
    const { run } = setup({ reporting: [[DEFINITIONS, defsReply(stored)]] });
    for (const name of ['weekly delivery', 'STRAßE Report']) {
      const out = await run('propose_report', { name, template: 'weekly_delivery', scope: { kind: 'org' } });
      expect([name, out.error]).toEqual([name, expect.stringContaining('already')]);
    }
  });

  it('a deleted definition does not count', async () => {
    const out = await setup({ reporting: [[DEFINITIONS, defsReply([definition({ deletedAt: 'T' })])]] })
      .run('propose_report', { name: 'Weekly Delivery', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(out.error).toBeUndefined();
  });
});

describe('propose_report — read failures', () => {
  const forbidden = new DownstreamError('GET /x -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'reports:read' });

  it('recipients unreadable: declines only when recipients were named', async () => {
    const routes: Routes = [[DEFINITIONS, defsReply([])], [RECIPIENTS, forbidden]];
    const named = await setup({ reporting: routes }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' }, recipients: ['Dana Lead'] });
    expect(named.error).toMatch(/needs reports:read/);
    expect(String(named.error)).not.toContain('/reports/');
    const unnamed = await setup({ reporting: routes }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(unnamed.error).toBeUndefined();
  });

  it('pipelines unreadable: declines only when a project scope was named', async () => {
    const pipeline: Routes = [[PIPELINES, new PeerTransportError('GET /pipelines -> unreachable', 'unreachable')]];
    const projects = await setup({ reporting: BASE, pipeline }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'projects', names: ['checkout'] } });
    expect(projects.error).toMatch(/could not be reached/);
    const org = await setup({ reporting: BASE, pipeline }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(org.error).toBeUndefined();
  });

  it('definitions unreadable: drafts anyway, with the notice and a structured unavailable', async () => {
    const out = await setup({ reporting: [[DEFINITIONS, forbidden]] }).run('propose_report', { name: 'X', template: 'weekly_delivery', scope: { kind: 'org' } });
    expect(out.error).toBeUndefined();
    expect((out.notices as string[]).join(' ')).toMatch(/couldn't check for an existing report with this name/i);
    expect(out.duplicateCheck).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'reports:read' }) });
  });
});

describe('when the report tools are offered', () => {
  it('propose_report: not without stakeholder_reports (and the hidden-tools line names it); offered without reports:write', () => {
    expect(Object.keys(setup({ profile: NO_STAKEHOLDER }).tools)).not.toContain('propose_report');
    expect(hiddenTools({ profile: NO_STAKEHOLDER } as never)).toEqual(expect.arrayContaining([{ name: 'propose_report', needs: 'plan feature stakeholder_reports' }]));
    expect(Object.keys(setup({ profile: STAKEHOLDER_ONLY }).tools)).toContain('propose_report');
  });

  it('list_reports: not without reports:read, not without stakeholder_reports', () => {
    expect(Object.keys(setup({ profile: { ...STAKEHOLDER_ONLY, permissions: [] } }).tools)).not.toContain('list_reports');
    expect(Object.keys(setup({ profile: { ...NO_STAKEHOLDER, permissions: ['reports:read'] } }).tools)).not.toContain('list_reports');
    expect(Object.keys(setup({ profile: STAKEHOLDER_ONLY }).tools)).toContain('list_reports');
  });
});

describe('list_reports', () => {
  it('lists each report\'s facts with labels, counts, owner as you / another member, and a link', async () => {
    const { run } = setup({ reporting: [[DEFINITIONS, defsReply([definition(), definition({ id: 'd2', name: 'Paused one', isActive: false, pausedReason: 'owner_inactive', ownerId: 'someone', autoSend: true, aiProvider: null, scope: { kind: 'org' }, createdAt: '2026-11-01T00:00:00.000Z' })])]] });
    const out = await run('list_reports', {});
    expect(out.hasMore).toBe(false);
    const reports = out.reports as Array<Record<string, unknown>>;
    // Newest first.
    expect(reports.map((r) => r.id)).toEqual(['d2', DEF_ID]);
    expect(reports[1]).toEqual({
      id: DEF_ID,
      name: 'Weekly Delivery',
      template: 'Weekly delivery',
      cadence: 'Weekly',
      scope: 'Selected projects',
      projects: 2,
      active: true,
      pausedReason: null,
      nextRunAt: '2026-12-21T09:00:00.000Z',
      lastRunAt: '2026-12-14T09:00:00.000Z',
      autoSend: false,
      aiSummary: true,
      recipients: 2,
      owner: 'you',
      link: LINK.report(DEF_ID),
    });
    expect(reports[0]).toMatchObject({ active: false, pausedReason: expect.any(String), owner: 'another member', autoSend: true, aiSummary: false, projects: 0 });
    expect(String(out.pdf)).toMatch(/open the run .* choose PDF/i);
    expect(JSON.stringify(out)).not.toContain('anthropic');
  });

  it('holds back reports past 50 with a "more" marker', async () => {
    const rows = Array.from({ length: 55 }, (_, i) => definition({ id: `d${i}`, name: `R${i}` }));
    const out = await setup({ reporting: [[DEFINITIONS, defsReply(rows)]] }).run('list_reports', {});
    expect((out.reports as unknown[]).length).toBe(50);
    expect(out.hasMore).toBe(true);
  });

  it('with a report: resolves the name case-insensitively and lists its last 12 runs with run links', async () => {
    const runs = Array.from({ length: 15 }, (_, i) => reportRun(i));
    const { run, clients } = setup({ reporting: [[DEFINITIONS, defsReply([definition()])], [RUNS, { data: { runs } }]] });
    const out = await run('list_reports', { report: '  weekly delivery ' });
    expect(clients.reporting.get.mock.calls.map((c) => c[0])).toEqual(['/reports/stakeholder/definitions', `/reports/stakeholder/definitions/${DEF_ID}/runs`]);
    expect(out.report).toMatchObject({ id: DEF_ID, link: LINK.report(DEF_ID) });
    const shaped = (out.runs as Record<string, unknown>).rows as Array<Record<string, unknown>>;
    expect(shaped).toHaveLength(12);
    expect((out.runs as Record<string, unknown>).hasMore).toBe(true);
    expect(shaped[0]).toEqual({
      id: RUN_ID,
      period: '2026-W50',
      version: 1,
      status: 'Published',
      published: true,
      publishedAt: '2026-12-15T00:00:00.000Z',
      aiDraft: true,
      delivery: 'delivered',
      link: LINK.reportRun(DEF_ID, RUN_ID),
    });
  });

  it('resolves an id too', async () => {
    const out = await setup({ reporting: [[DEFINITIONS, defsReply([definition()])], [RUNS, { data: { runs: [] } }]] }).run('list_reports', { report: DEF_ID });
    expect(out.report).toMatchObject({ id: DEF_ID });
  });

  it('an ambiguous name lists the matches and asks which; an unknown name is not_found', async () => {
    const { run, clients } = setup({ reporting: [[DEFINITIONS, defsReply([definition(), definition({ id: 'd2', name: 'weekly delivery' })])]] });
    const out = await run('list_reports', { report: 'Weekly Delivery' });
    expect(out.ambiguous).toBe(true);
    expect((out.matches as Array<Record<string, unknown>>).map((m) => m.id).sort()).toEqual(['d2', DEF_ID].sort());
    expect(clients.reporting.get).toHaveBeenCalledTimes(1);
    const missing = await run('list_reports', { report: 'Nope' });
    expect(missing.unavailable).toMatchObject({ kind: 'not_found' });
  });

  it('never returns an address, a note, AI draft text, a token, section values or build error text', async () => {
    const out = await setup({ reporting: [[DEFINITIONS, defsReply([definition({ recipients: [EMAIL], leadNotes: NOTE })])], [RUNS, { data: { runs: [reportRun(0)] } }]] })
      .run('list_reports', { report: DEF_ID });
    const text = JSON.stringify(out);
    for (const canary of [EMAIL, NOTE, DRAFT_TEXT, TOKEN, 'build error', 'dora']) expect([canary, text.includes(canary)]).toEqual([canary, false]);
  });

  it('a failed read is a structured unavailable, never a throw', async () => {
    const forbidden = new DownstreamError('GET /x -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'reports:read' });
    const list = await setup({ reporting: [[DEFINITIONS, forbidden]] }).run('list_reports', {});
    expect(list.unavailable).toMatchObject({ kind: 'forbidden', permission: 'reports:read' });
    const runs = await setup({ reporting: [[DEFINITIONS, defsReply([definition()])], [RUNS, new DownstreamError('GET /x -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 9 })]] })
      .run('list_reports', { report: DEF_ID });
    expect(runs.runs).toEqual({ unavailable: expect.objectContaining({ kind: 'rate_limited', retryAfterSec: 9 }) });
    expect(runs.report).toMatchObject({ id: DEF_ID });
  });
});
