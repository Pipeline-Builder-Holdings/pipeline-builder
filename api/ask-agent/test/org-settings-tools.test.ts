// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * propose_org_settings when a surface's CURRENT values cannot be read: the
 * decline (or the proposal) names each unreadable key with why its surface
 * could not be read — a refused read is not "already has the value".
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { orgSettingsTools } = await import('../src/services/tools/org-settings.js');
const { DownstreamError } = await import('../src/services/downstream-error.js');

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let reporting: Client;
let compliance: Client;
let plugin: Client;

beforeEach(() => {
  reporting = client();
  compliance = client();
  plugin = client();
  reporting.get.mockResolvedValue({ data: { settings: { incidentWindowHours: 24 } } });
  compliance.get.mockRejectedValue(new DownstreamError('GET /compliance/notification-preferences -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'compliance:read' }));
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(changes: Record<string, unknown>): Promise<Record<string, unknown>> {
  const deps = { orgId: 'org-own', reporting, compliance, plugin, onRefusedFields: () => undefined } as never;
  const tools = orgSettingsTools(deps) as unknown as Record<string, { execute: Exec }>;
  return tools.propose_org_settings!.execute({ changes });
}

describe('propose_org_settings — unreadable surfaces', () => {
  it('one key unchanged + one unreadable: the decline names the unreadable key and why, not "already have the values"', async () => {
    const out = await run({ 'reporting.incidentWindowHours': 24, 'complianceNotifications.notifyOnBlock': true });
    const error = String(out.error);
    expect(error).not.toContain('already have the requested values');
    expect(error).toContain('complianceNotifications.notifyOnBlock');
    expect(error).toContain('needs compliance:read');
    // The read's own text (method + path) never reaches the model.
    expect(error).not.toContain('/compliance/notification-preferences');
  });

  it('every key unreadable: the decline says why each surface could not be read', async () => {
    const out = await run({ 'complianceNotifications.notifyOnBlock': true });
    expect(String(out.error)).toContain('verifiable baseline');
    expect(String(out.error)).toContain('needs compliance:read');
  });

  it('a proposal that drops an unreadable key carries the reason beside it', async () => {
    const out = await run({ 'reporting.incidentWindowHours': 48, 'complianceNotifications.notifyOnBlock': true });
    expect(out.changedFields).toEqual(['reporting.incidentWindowHours']);
    expect(out.unreadableFields).toEqual(['complianceNotifications.notifyOnBlock']);
    expect(out.unreadableReasons).toEqual({ 'complianceNotifications.notifyOnBlock': expect.stringContaining('needs compliance:read') });
  });

  it('a no-op with every surface read is still declined as one', async () => {
    const out = await run({ 'reporting.incidentWindowHours': 24 });
    expect(String(out.error)).toContain('already have the requested values');
  });
});
