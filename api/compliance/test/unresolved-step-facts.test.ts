// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline's `stepFacts` are resolved by compliance itself. When that
 * resolution fails, the rules reading them are SKIPPED — and the live validate
 * route answers 503, because nobody re-evaluates those rules later.
 *
 * The two background paths did not: a scan counted the pipeline as PASSED and
 * wrote a `pass` check row, and an entity event logged a `pass` and answered
 * 200 (so the producer never retried). A step-facts outage turned every
 * `stepFacts.*` rule into a silent pass on exactly the paths meant to catch
 * drift.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const STEP_RULE = {
  id: 'r-scan',
  name: 'needs-scan',
  priority: 0,
  target: 'pipeline',
  severity: 'error',
  scope: 'org',
  suppressNotification: false,
  field: 'stepFacts.securityScanSteps',
  operator: 'gt',
  value: 0,
};

// Step-fact resolution is down: every `stepFacts.*` rule is deferred.
jest.unstable_mockModule('../src/helpers/pipeline-step-facts.js', () => ({
  STEP_FACTS_KEY: 'stepFacts',
  rulesReadStepFacts: () => true,
  asNonBlockingVulnRules: <R>(rules: readonly R[]) => [...rules],
  withPipelineStepFacts: async (attributes: Record<string, unknown>) => ({ attributes, deferredFields: ['stepFacts'] }),
}));

const updateSets: Record<string, unknown>[] = [];
let updateReturning: unknown[][] = [];
let selectResults: unknown[][] = [];
function chain(terminal: () => Promise<unknown[]>): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  for (const n of ['from', 'where', 'orderBy', 'limit', 'returning']) c[n] = () => c;
  c.set = (payload: Record<string, unknown>) => { updateSets.push(payload); return c; };
  (c as { then: unknown }).then = (res: (v: unknown[]) => unknown, rej?: (e: unknown) => unknown) => terminal().then(res, rej);
  return c;
}

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit: jest.fn() }));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter: () => undefined, observe: () => undefined }));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  schema: {
    complianceScan: { id: 'c_id', status: 'c_status' },
    plugin: { id: 'p_id', isActive: 'p_a', orgId: 'p_o' },
    pipeline: { id: 'pl_id', pipelineName: 'pl_n', isActive: 'pl_a', orgId: 'pl_o' },
  },
  runWithTenantContext: (_ctx: unknown, fn: () => unknown) => fn(),
  withTenantTx: (fn: (tx: unknown) => unknown) => fn({
    select: () => chain(async () => selectResults.shift() ?? []),
    update: () => chain(async () => updateReturning.shift() ?? []),
  }),
}));

jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: { findActiveByOrgAndTarget: async () => [STEP_RULE] },
}));
jest.unstable_mockModule('../src/services/compliance-exemption-service.js', () => ({
  complianceExemptionService: {
    getActiveExemptionsForEntity: async () => [],
    getActiveExemptionsForEntities: async () => new Map(),
  },
}));
jest.unstable_mockModule('../src/helpers/org-hierarchy-client.js', () => ({ resolveParentOrgId: async () => undefined }));
const logComplianceCheck = jest.fn<(...a: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
jest.unstable_mockModule('../src/helpers/compliance-check-log.js', () => ({ logComplianceCheck }));
jest.unstable_mockModule('../src/helpers/compliance-notifier.js', () => ({
  notifyComplianceBlock: async () => undefined,
  notifyComplianceWarnings: async () => undefined,
}));

const { evaluateEntityEvent } = await import('../src/helpers/entity-event-handler.js');
const { executeScan } = await import('../src/helpers/scan-executor.js');

beforeEach(() => {
  logComplianceCheck.mockClear();
  updateSets.length = 0;
  updateReturning = [];
  selectResults = [];
});

describe('unresolved step facts never read as a pass', () => {
  it('an entity event reports an evaluation error (the producer retries) and logs no verdict', async () => {
    const result = await evaluateEntityEvent({
      entityId: 'e-1', orgId: 'org-1', target: 'pipeline', eventType: 'updated', actorId: 'service:pipeline', attributes: { props: {} },
    });
    expect(result.error).toBe(true);
    expect(logComplianceCheck).not.toHaveBeenCalled();
  });

  it('a scan counts the pipeline as blocked (not passed) and logs no pass row', async () => {
    updateReturning = [
      [{ id: 'scan-1', orgId: 'org-1', target: 'pipeline', status: 'running', triggeredBy: 'manual', userId: 'u-1' }],
      [{ id: 'scan-1' }], // totalEntities
      [{ id: 'scan-1' }], // progress
      [{ id: 'scan-1' }], // completed
    ];
    selectResults = [[{ n: 1 }], [{ id: 'pl-1', pipelineName: 'web', props: {} }]];

    await executeScan('scan-1');

    expect(updateSets).toContainEqual(expect.objectContaining({ status: 'completed', passCount: 0, blockCount: 1 }));
    expect(logComplianceCheck).not.toHaveBeenCalled();
  });
});
