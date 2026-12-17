// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The compliance tools' declarations and shaping:
 *  - compliance has no instance switch: the compliance service always runs and
 *    pipeline/plugin saves are always checked, so no Ask tool may be hidden on a
 *    "compliance off" flag. Every compliance tool is gated by permission alone;
 *  - a dry-run's findings carry a rule author's text, masked and capped (R4/R6).
 */

import { jest, describe, it, expect } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

import type { ToolMeta } from '../src/services/tool-deps.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { checkDraft, complianceToolMeta } = await import('../src/services/tools/compliance.js');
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

describe('a dry-run\'s findings', () => {
  it('mask AND cap a rule author\'s name and message (rule R4/R6)', async () => {
    const secret = 'x'.repeat(24);
    const post = jest.fn<AnyFn>().mockResolvedValue({
      data: { blocked: true, violations: [{ ruleId: 'r1', ruleName: 'n'.repeat(1000), severity: 'critical', message: `token=${secret} ` + 'm'.repeat(5000) }], warnings: [] },
    });
    const note = await checkDraft({ compliance: { get: jest.fn<AnyFn>(), post } } as never, 'plugin', { name: 'x' });
    const [v] = note.violations;
    expect(v!.ruleName).toMatch(/\[CUT: \d+ more characters\]$/);
    expect(v!.message).toMatch(/\[CUT: \d+ more characters\]$/);
    expect(v!.message.length).toBeLessThan(400);
    expect(JSON.stringify(note)).not.toContain(secret);
  });
});
