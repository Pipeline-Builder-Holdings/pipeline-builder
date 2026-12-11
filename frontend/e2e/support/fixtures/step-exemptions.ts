// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A deployed pipeline with two security scan steps and a lint step, and the
 * scan-step exemption endpoints its Plugin security tab and the Compliance
 * queue drive, served from one in-memory store the way the pipeline service
 * answers them:
 *  - `GET /api/pipelines/:id/step-exemptions` and the org-wide
 *    `GET /api/pipelines/step-exemptions?status=pending|active`;
 *  - `POST` (a request: a security step, a reason, 1–14 days);
 *  - `PUT …/review` — refused with STEP_UP_REQUIRED unless it carries the
 *    step-up token `POST /api/auth/step-up` mints;
 *  - `DELETE` (withdraw / revoke).
 * The step's plugin categories come from `POST /api/plugins/lookup`.
 */

import type { Backend, StubReply } from '../backend';

export const PIPELINE_ID = '44444444-4444-4444-8444-444444444444';
const P = `/api/pipelines/${PIPELINE_ID}`;
/** The token the stubbed password step-up mints. */
export const STEP_UP_TOKEN = 'su-exemption';
/** Another member of the org: the requester of the seeded requests (two-person rule). */
const OTHER_MEMBER = 'u-2';
const DAY_MS = 24 * 60 * 60 * 1000;

const ok = (data: unknown): StubReply => ({ json: { success: true, data } });

const PIPELINE = {
  id: PIPELINE_ID, orgId: 'org-1', project: 'web', organization: 'acme', pipelineName: 'acme-web-pipeline',
  description: '', keywords: [], props: {}, visibility: 'org', isActive: true, isDefault: false,
  ownerId: 'u-1', ownerType: 'user', createdBy: 'u-1', createdAt: '2026-11-01T00:00:00Z', updatedBy: 'u-1', updatedAt: '2026-11-01T00:00:00Z',
};

const step = (stepKey: string, plugin: string, version: string) => ({
  stepKey, plugin, declaredVersion: version, version, digest: null, withinPolicy: true, resolutionComputedAt: null,
  lastLookupAt: '2026-12-01T00:00:00Z', warnings: [], refusal: null, catalogState: 'live', scan: null, severity: 'ok',
  currentWarnings: [], exposures: [],
});

const SECURITY = {
  pipeline: { id: PIPELINE_ID, name: 'acme-web-pipeline' },
  severity: 'ok',
  steps: [step('build/trivy', 'acme/trivy', '1.4.0'), step('build/grype', 'grype', '0.80.0'), step('build/lint', 'eslint', '9.0.0')],
  buildImage: null,
  exposures: [],
};

const CATEGORY: Record<string, string> = { trivy: 'security', grype: 'security', eslint: 'quality' };

export type Exemption = Record<string, unknown> & { id: string; stepKey: string; status: string; active: boolean };

export function exemption(over: Partial<Exemption> & { id: string; stepKey: string }): Exemption {
  const now = Date.now();
  return {
    pipelineId: PIPELINE_ID, plugin: 'acme/trivy', pluginName: 'trivy', pluginVersion: '1.4.0', pluginDigest: null,
    reason: 'CVE-2026-1234 has no fixed version yet; the vendor ships one next week',
    status: 'pending', active: false, expiresAt: new Date(now + 7 * DAY_MS).toISOString(),
    requestedBy: OTHER_MEMBER, requestedAt: new Date(now - DAY_MS).toISOString(),
    decidedBy: null, decidedAt: null, approval: null, rejectionReason: null, revokedBy: null, revokedAt: null,
    ...over,
  };
}

/** The pipeline page (Overview + Plugin security tab) and the exemption routes, over `store`. */
export function stubStepExemptions(api: Backend, seed: Exemption[] = []) {
  const store: Exemption[] = [...seed];
  api.on(`GET ${P}`, ok({ pipeline: PIPELINE, registration: { registered: true, hasEvents: true, lastDeployed: '2026-12-01T00:00:00Z', stackName: 'acme-web', region: 'us-east-1' } }));
  api.on(`GET /api/plugins/pipelines/${PIPELINE_ID}/security`, ok(SECURITY));
  api.on('POST /api/plugins/lookup', (call) => {
    const name = (call.json as { filter: { name: string } }).filter.name;
    return ok({ plugin: { id: `pl-${name}`, name, version: '1.0.0', category: CATEGORY[name] ?? 'unknown' }, warnings: [], severity: null });
  });
  api.on('POST /api/auth/step-up', ok({ ok: true, stepUpToken: STEP_UP_TOKEN, expiresAt: Date.now() + 300_000, method: 'password' }));

  api.on(`GET ${P}/step-exemptions`, () => ok({ exemptions: [...store].reverse() }));
  api.on('GET /api/pipelines/step-exemptions', (call) => {
    const status = call.query.get('status') ?? 'all';
    const rows = store.filter((e) => (status === 'pending' ? e.status === 'pending' : status === 'active' ? e.active : true));
    return ok({ exemptions: [...rows].reverse().map((e) => ({ ...e, pipelineName: PIPELINE.pipelineName, project: PIPELINE.project })) });
  });
  api.on(`POST ${P}/step-exemptions`, (call) => {
    const body = call.json as { stepKey: string; reason: string; days: number };
    const s = SECURITY.steps.find((x) => x.stepKey === body.stepKey);
    const name = s?.plugin.split('/').pop() ?? '';
    if (!s || CATEGORY[name] !== 'security') {
      return { status: 400, json: { success: false, code: 'STEP_EXEMPTION_NOT_ALLOWED', message: `Step "${body.stepKey}" is not a security scan step.` } };
    }
    if (store.some((e) => e.stepKey === body.stepKey && (e.status === 'pending' || e.active))) {
      return { status: 409, json: { success: false, code: 'STEP_EXEMPTION_EXISTS', message: 'An exemption for this step is already pending or approved.' } };
    }
    const row = exemption({
      id: `se-${store.length + 1}`, stepKey: body.stepKey, plugin: s.plugin, pluginName: name, pluginVersion: s.version,
      reason: body.reason, requestedBy: 'u-1', requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + body.days * DAY_MS).toISOString(),
    });
    store.push(row);
    return { status: 201, json: { success: true, statusCode: 201, data: { exemption: row } } };
  });

  const find = (path: string) => store.find((e) => path.includes(`/step-exemptions/${e.id}`));
  return {
    store,
    /** Register the review + revoke routes for exemption `id` (paths are exact in the stub). */
    routes(id: string) {
      api.on(`PUT ${P}/step-exemptions/${id}/review`, (call) => {
        if (call.headers['x-step-up-token'] !== STEP_UP_TOKEN) {
          return { status: 401, json: { success: false, code: 'STEP_UP_REQUIRED', message: 'Confirm it is you.' } };
        }
        const row = find(call.path);
        if (!row || row.status !== 'pending') return { status: 409, json: { success: false, code: 'STEP_EXEMPTION_NOT_PENDING', message: 'Not pending.' } };
        if (row.requestedBy === 'u-1') {
          return { status: 403, json: { success: false, code: 'STEP_EXEMPTION_SELF_APPROVE', message: 'A second person must approve: this account has room for more than one member.' } };
        }
        const { decision, rejectionReason } = call.json as { decision: string; rejectionReason?: string };
        Object.assign(row, {
          status: decision, active: decision === 'approved', decidedBy: 'u-1', decidedAt: new Date().toISOString(),
          approval: decision === 'approved' ? 'two_person' : null, rejectionReason: rejectionReason ?? null,
        });
        return ok({ exemption: row });
      });
      api.on(`DELETE ${P}/step-exemptions/${id}`, (call) => {
        const row = find(call.path);
        if (!row || !(row.status === 'pending' || row.active)) return { status: 404, json: { success: false, code: 'NOT_FOUND', message: 'Step exemption not found' } };
        Object.assign(row, { status: 'revoked', active: false, revokedBy: 'u-1', revokedAt: new Date().toISOString() });
        return ok({ exemption: row });
      });
    },
    path: P,
  };
}
