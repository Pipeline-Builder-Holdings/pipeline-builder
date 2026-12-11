// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The sole-member approval rule and the scan-step exemption request bodies. */

import { describe, it, expect } from '@jest/globals';
import { STEP_EXEMPTION_MAX_DAYS, soleMemberApprovalProblem, stepExemptionPluginMismatch } from '../src/types/step-exemptions.js';
import { StepExemptionRequestSchema, StepExemptionReviewSchema } from '../src/validation/step-exemption-schemas.js';

const solo = { seatLimit: 1, seatsUsed: 1, teams: 0 };

describe('soleMemberApprovalProblem', () => {
  it('lets an admin who is the sole member of a single-seat account approve their own request', () => {
    expect(soleMemberApprovalProblem(solo, true)).toBeNull();
  });

  it.each([
    ['not an admin', solo, false, /Only an organization admin/],
    ['a multi-seat account, even with one member', { ...solo, seatLimit: 3 }, true, /room for more than one member/],
    ['an unlimited account', { ...solo, seatLimit: -1 }, true, /room for more than one member/],
    ['an account with teams', { ...solo, teams: 1 }, true, /has teams/],
    ['a pending invitation (two seats used)', { ...solo, seatsUsed: 2 }, true, /another member or a pending invitation/],
  ])('refuses: %s', (_label, ctx, admin, message) => {
    expect(soleMemberApprovalProblem(ctx, admin)).toMatch(message);
  });
});

describe('StepExemptionRequestSchema', () => {
  const ok = { stepKey: 'Security/npm-audit', reason: 'Upstream fix lands next sprint; ticket SEC-42.', days: 7 };

  it('accepts a step, a reason and up to the maximum days', () => {
    expect(StepExemptionRequestSchema.safeParse(ok).success).toBe(true);
    expect(StepExemptionRequestSchema.safeParse({ ...ok, days: STEP_EXEMPTION_MAX_DAYS }).success).toBe(true);
  });

  it.each([
    ['too many days', { ...ok, days: STEP_EXEMPTION_MAX_DAYS + 1 }],
    ['zero days', { ...ok, days: 0 }],
    ['a short reason', { ...ok, reason: 'because' }],
    ['no step', { ...ok, stepKey: '' }],
    ['an unknown key', { ...ok, approve: true }],
  ])('refuses %s', (_label, body) => {
    expect(StepExemptionRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('StepExemptionReviewSchema', () => {
  it('takes approved or rejected only', () => {
    expect(StepExemptionReviewSchema.safeParse({ decision: 'approved' }).success).toBe(true);
    expect(StepExemptionReviewSchema.safeParse({ decision: 'rejected', rejectionReason: 'fix it' }).success).toBe(true);
    expect(StepExemptionReviewSchema.safeParse({ decision: 'pending' }).success).toBe(false);
  });
});

describe('stepExemptionPluginMismatch (what synth and approval compare)', () => {
  const granted = { pluginName: 'npm-audit', pluginVersion: '1.0.5', pluginDigest: `sha256:${'a'.repeat(64)}` };

  it('matches the same name, version and image', () => {
    expect(stepExemptionPluginMismatch(granted, { name: 'npm-audit', version: '1.0.5', imageDigest: granted.pluginDigest })).toBeNull();
    expect(stepExemptionPluginMismatch({ ...granted, pluginDigest: null }, { name: 'npm-audit', version: '1.0.5' })).toBeNull();
  });

  it.each([
    ['another plugin', { name: 'snyk', version: '1.0.5', imageDigest: `sha256:${'a'.repeat(64)}` }, /now runs snyk, not npm-audit/],
    ['another version', { name: 'npm-audit', version: '1.0.6', imageDigest: `sha256:${'a'.repeat(64)}` }, /npm-audit@1\.0\.6, not 1\.0\.5/],
    ['another image', { name: 'npm-audit', version: '1.0.5', imageDigest: `sha256:${'b'.repeat(64)}` }, /image is now/],
    ['no image any more', { name: 'npm-audit', version: '1.0.5', imageDigest: null }, /image is now none/],
  ])('refuses %s', (_label, plugin, why) => {
    expect(stepExemptionPluginMismatch(granted, plugin)).toMatch(why);
  });
});
