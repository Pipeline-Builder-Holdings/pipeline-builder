// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance has no instance switch: the compliance service always runs and
 * pipeline/plugin saves are always checked, so no Ask tool may be hidden on a
 * "compliance off" flag. Every compliance tool is gated by permission alone.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

import type { ToolMeta } from '../src/services/tool-deps.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { complianceToolMeta } = await import('../src/services/tools/compliance.js');
const { remediationToolMeta } = await import('../src/services/tools/remediation.js');
const { platformReadToolMeta } = await import('../src/services/tools/platform-reads.js');

describe('compliance tools declare no service switch', () => {
  it('check_compliance, list_compliance_rules and propose_compliance_exemption need no service', () => {
    const metas: Record<string, ToolMeta> = {
      check_compliance: complianceToolMeta.check_compliance,
      list_compliance_rules: platformReadToolMeta.list_compliance_rules,
      propose_compliance_exemption: remediationToolMeta.propose_compliance_exemption,
    };
    for (const [name, meta] of Object.entries(metas)) expect([name, meta.requires?.service]).toEqual([name, undefined]);
    expect(complianceToolMeta.check_compliance.requires).toEqual({ permission: 'compliance:read' });
  });
});
