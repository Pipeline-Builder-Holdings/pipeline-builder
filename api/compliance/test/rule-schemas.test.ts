// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Rule bodies are bounded: every evaluation walks the conditions and tags fan out into other outputs. */

import { describe, it, expect } from '@jest/globals';

const { ComplianceRuleCreateSchema, ComplianceRuleUpdateSchema } = await import('../src/routes/rule-schemas.js');

const base = { name: 'r', target: 'plugin', field: 'name', operator: 'eq', value: 'x' };
const condition = { field: 'name', operator: 'eq', value: 'x' };

describe.each([
  ['create', ComplianceRuleCreateSchema, base],
  ['update', ComplianceRuleUpdateSchema, {}],
] as const)('%s schema bounds', (_name, schema, body) => {
  it('accepts a body at the bounds', () => {
    expect(schema.safeParse({ ...body, description: 'd'.repeat(2000), tags: Array(50).fill('t'.repeat(100)), conditions: Array(50).fill(condition) }).success).toBe(true);
  });

  it.each([
    ['a 2001-char description', { description: 'd'.repeat(2001) }],
    ['51 tags', { tags: Array(51).fill('t') }],
    ['a 101-char tag', { tags: ['t'.repeat(101)] }],
    ['an empty tag', { tags: [''] }],
    ['51 conditions', { conditions: Array(51).fill(condition) }],
  ])('refuses %s', (_label, extra) => {
    expect(schema.safeParse({ ...body, ...extra }).success).toBe(false);
  });
});
