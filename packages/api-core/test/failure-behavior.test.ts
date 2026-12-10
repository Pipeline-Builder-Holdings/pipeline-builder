// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one failure-behavior rule every entry point applies: a security plugin's
 * step always fails the pipeline, so `warn` / `ignore` on one is refused
 * (FAILURE_BEHAVIOR_NOT_ALLOWED) rather than overridden at synth.
 */

import { describe, it, expect } from '@jest/globals';
import {
  FAIL_ONLY_PLUGIN_CATEGORIES, PLUGIN_CATEGORIES, failureBehaviorProblem, isFailOnlyCategory,
} from '../src/types/plugin-catalog.js';
import { ErrorCode, getStatusForErrorCode } from '../src/types/error-codes.js';
import { checkPluginSpec } from '../src/validation/plugin-spec-schema.js';

describe('FAIL_ONLY_PLUGIN_CATEGORIES', () => {
  it('is an explicit subset of the canonical categories', () => {
    expect(FAIL_ONLY_PLUGIN_CATEGORIES).toEqual(['security']);
    for (const c of FAIL_ONLY_PLUGIN_CATEGORIES) expect(PLUGIN_CATEGORIES).toContain(c);
  });

  it.each(['security', 'Security', ' security '])('%p is fail-only', (c) => {
    expect(isFailOnlyCategory(c)).toBe(true);
  });

  // The old name match pinned anything containing scan/sast/secret…; a stored
  // category is always canonical or `unknown`, so only the list counts.
  it.each(['quality', 'testing', 'unknown', 'sast', 'secret-store', '', null, undefined])('%p is not', (c) => {
    expect(isFailOnlyCategory(c)).toBe(false);
  });
});

describe('failureBehaviorProblem', () => {
  it.each(['warn', 'ignore'])('refuses %s on a security plugin, naming the fix', (b) => {
    const problem = failureBehaviorProblem('security', b);
    expect(problem).toContain(`"${b}"`);
    expect(problem).toContain('security plugin');
    expect(problem).toContain('Remove failureBehavior');
  });

  it.each([undefined, null, 'fail'])('accepts %p on a security plugin', (b) => {
    expect(failureBehaviorProblem('security', b)).toBeNull();
  });

  it.each(['warn', 'ignore'])('accepts %s on any other category', (b) => {
    expect(failureBehaviorProblem('quality', b)).toBeNull();
    expect(failureBehaviorProblem(undefined, b)).toBeNull();
  });
});

describe('error codes', () => {
  it('maps the two new codes', () => {
    expect(getStatusForErrorCode(ErrorCode.FAILURE_BEHAVIOR_NOT_ALLOWED)).toBe(400);
    expect(getStatusForErrorCode(ErrorCode.PLUGIN_CATEGORY_LOCKED)).toBe(409);
  });
});

describe('checkPluginSpec: a security plugin must fail', () => {
  const spec = { name: 'my-scan', version: '1.0.0', category: 'security', commands: ['scan'] };

  it.each(['warn', 'ignore'])('refuses failureBehavior %s', (b) => {
    const r = checkPluginSpec({ ...spec, failureBehavior: b });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/failureBehavior: failureBehavior "(warn|ignore)" is not allowed on a security plugin/);
  });

  it('accepts fail, and warn on a non-security plugin', () => {
    expect(checkPluginSpec({ ...spec, failureBehavior: 'fail' }).ok).toBe(true);
    expect(checkPluginSpec({ ...spec, category: 'quality', failureBehavior: 'warn' }).ok).toBe(true);
  });
});
