// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The rules around a security plugin's category beyond failureBehavior: the
 * per-plugin category lock, the scan threshold floors (`policyEnv`), and the
 * upload hint for a scanner that isn't categorised as security.
 */

import { describe, it, expect } from '@jest/globals';
import { ErrorCode, getStatusForErrorCode } from '../src/types/error-codes.js';
import {
  categoryLockProblem, policyEnvProblem, scannerCategoryHint, type PluginPolicyEnvRule,
} from '../src/types/plugin-catalog.js';
import { checkPluginSpec } from '../src/validation/plugin-spec-schema.js';

describe('categoryLockProblem', () => {
  it('refuses a version that flips fail-only status either way, pointing at a new name', () => {
    expect(categoryLockProblem('my-scan', 'security', 'quality')).toMatch(/my-scan is a security plugin.*new name/);
    expect(categoryLockProblem('my-lint', 'quality', 'security')).toMatch(/my-lint is not a security plugin/);
    expect(categoryLockProblem('my-lint', null, 'security')).not.toBeNull();
  });

  it('accepts a change that keeps fail-only status', () => {
    expect(categoryLockProblem('x', 'security', 'Security')).toBeNull();
    expect(categoryLockProblem('x', 'quality', 'testing')).toBeNull();
    expect(categoryLockProblem('x', undefined, 'unknown')).toBeNull();
  });
});

describe('policyEnvProblem', () => {
  const level: PluginPolicyEnvRule = { levels: ['info', 'low', 'moderate', 'high', 'critical'], floor: 'high' };
  const includes: PluginPolicyEnvRule = { includes: ['HIGH', 'CRITICAL'] };
  const atMost: PluginPolicyEnvRule = { atMost: 7 };

  it.each(['info', 'moderate', 'high', ' HIGH '])('levels: accepts %p (at or stricter than the floor)', (v) => {
    expect(policyEnvProblem('AUDIT_LEVEL', level, v)).toBeNull();
  });
  it.each(['critical', 'none', '', undefined])('levels: refuses %p', (v) => {
    expect(policyEnvProblem('AUDIT_LEVEL', level, v)).toMatch(/AUDIT_LEVEL=".*" is weaker than this plugin's scan threshold floor: it must be one of info, low, moderate, high/);
  });

  it.each(['HIGH,CRITICAL', 'low,medium,high,critical', 'critical, high'])('includes: accepts %p', (v) => {
    expect(policyEnvProblem('TRIVY_FAIL_ON', includes, v)).toBeNull();
  });
  it.each(['CRITICAL', '', 'MEDIUM'])('includes: refuses %p', (v) => {
    expect(policyEnvProblem('TRIVY_FAIL_ON', includes, v)).toMatch(/includes HIGH,CRITICAL/);
  });

  it.each(['7', '4.5', 0])('atMost: accepts %p', (v) => {
    expect(policyEnvProblem('DC_FAIL_ON_CVSS', atMost, v)).toBeNull();
  });
  it.each(['11', '7.1', 'abc', ''])('atMost: refuses %p', (v) => {
    expect(policyEnvProblem('DC_FAIL_ON_CVSS', atMost, v)).toMatch(/no greater than 7/);
  });

  it('refuses a template, which cannot be checked at save', () => {
    expect(policyEnvProblem('AUDIT_LEVEL', level, '{{ vars.level }}')).toMatch(/must be a literal value/);
  });

  it('has its own 400 code', () => {
    expect(getStatusForErrorCode(ErrorCode.SCAN_THRESHOLD_BELOW_FLOOR)).toBe(400);
  });
});

describe('checkPluginSpec: policyEnv', () => {
  const spec = {
    name: 'my-audit',
    version: '1.0.0',
    category: 'security',
    commands: ['audit'],
    env: { AUDIT_LEVEL: 'high' },
    policyEnv: { AUDIT_LEVEL: { levels: ['low', 'high', 'critical'], floor: 'high' } },
  };

  it('accepts floors whose keys ship a default that meets them', () => {
    expect(checkPluginSpec(spec).ok).toBe(true);
    expect(checkPluginSpec({ ...spec, env: { DC: '7' }, policyEnv: { DC: { atMost: 7 } } }).ok).toBe(true);
  });

  it('refuses a shipped default weaker than its own floor', () => {
    const r = checkPluginSpec({ ...spec, env: { AUDIT_LEVEL: 'critical' } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/env\.AUDIT_LEVEL: AUDIT_LEVEL="critical" is weaker/);
  });

  it('refuses a floor for a key not in env, and a floor outside its levels', () => {
    const missing = checkPluginSpec({ ...spec, env: {} });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toMatch(/AUDIT_LEVEL, which is not in env/);
    expect(checkPluginSpec({ ...spec, policyEnv: { AUDIT_LEVEL: { levels: ['low'], floor: 'high' } } }).ok).toBe(false);
    expect(checkPluginSpec({ ...spec, policyEnv: { AUDIT_LEVEL: { bogus: 1 } } }).ok).toBe(false);
  });
});

describe('scannerCategoryHint', () => {
  it.each([
    ['my-sast', [], 'quality'],
    ['checker', ['vuln'], 'testing'],
    ['thing', ['cve-feed'], undefined],
    ['secret-scan', [], 'unknown'],
  ] as const)('warns for %p %p in %p', (name, keywords, category) => {
    expect(scannerCategoryHint(name, keywords, category)).toMatch(/looks like a scanner.*category security/);
  });

  it('is silent for a security plugin or a non-scanner name', () => {
    expect(scannerCategoryHint('my-sast', ['vuln'], 'security')).toBeNull();
    expect(scannerCategoryHint('nodejs-build', ['nodejs', 'build'], 'language')).toBeNull();
    // Whole words only: "scandium" is not "scan".
    expect(scannerCategoryHint('scandium', [], 'quality')).toBeNull();
  });
});
