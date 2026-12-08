// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org side of a pipeline's plugin security fixes election fails CLOSED: a
 * `plugin_remediation_settings` read that fails must not stand in the defaults
 * (which allow pipeline apply) for an org that disallows it.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

const actualData = jest.requireActual('@pipeline-builder/pipeline-data') as Record<string, unknown>;
const mockTx = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...actualData,
  runWithTenantContext: (_ctx: unknown, fn: () => unknown) => fn(),
  withTenantTx: (...a: unknown[]) => mockTx(...a),
}));

const { electionRefusal, readOrgRolloutSettings } = await import('../src/helpers/remediation-settings.js');

const ORG = 'a'.repeat(24);

beforeEach(() => { mockTx.mockReset(); });

describe('remediation settings read', () => {
  it('an unreadable settings table fails the read (no defaults stand in)', async () => {
    mockTx.mockRejectedValue(new Error('connection terminated'));
    await expect(readOrgRolloutSettings(ORG)).rejects.toThrow(/connection terminated/);
  });

  it('an unreadable settings table never lets a pipeline elect apply', async () => {
    mockTx.mockRejectedValue(new Error('connection terminated'));
    await expect(electionRefusal('apply', ORG)).rejects.toThrow(/connection terminated/);
  });

  it('no row: the defaults (propose, apply allowed)', async () => {
    mockTx.mockResolvedValue([]);
    await expect(readOrgRolloutSettings(ORG)).resolves.toMatchObject({ root: 'propose', team: null, allowPipelineApply: true, orgDefault: 'propose' });
    await expect(electionRefusal('apply', ORG)).resolves.toBeNull();
  });
});
